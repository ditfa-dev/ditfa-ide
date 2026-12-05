// Runs inside the VS Code extension host, started by scripts/vscode-smoke.mjs.
// It opens the chat, asks about a selection through the real command, then keeps the
// window open until the launcher drops a `stop` file, so a person (or a screenshot) can
// look at the panel while the real engine works.
const { existsSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

const root = process.env.DITFA_SMOKE_ROOT;
const holdMs = Number(process.env.DITFA_SMOKE_HOLD_MS || 600000);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  const log = (line) => writeFileSync(join(root, "driver.log"), `${new Date().toISOString()} ${line}\n`, { flag: "a" });
  try {
    const extension = vscode.extensions.all.find((candidate) => candidate.packageJSON.name === "ditfa-code");
    if (!extension) throw new Error("Ditfa Code is not loaded");
    await extension.activate();
    log(`activated ${extension.packageJSON.version}`);

    await vscode.commands.executeCommand("ditfa.openChat");
    await sleep(4000);

    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) throw new Error("no workspace folder");
    const file = (process.env.DITFA_SMOKE_FILE || "src/keep.ts").split("/");
    const document = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(folder.uri, ...file));
    const editor = await vscode.window.showTextDocument(document, vscode.ViewColumn.One);
    const action = process.env.DITFA_SMOKE_ACTION;
    if (!action) editor.selection = new vscode.Selection(0, 0, document.lineCount, 0);
    // A pause before the action, for a recording to start.
    await sleep(Number(process.env.DITFA_SMOKE_DELAY_MS || 0));
    if (process.env.DITFA_SMOKE_SEND !== "0") {
      await vscode.commands.executeCommand("ditfa.explainSelection");
      log("sent");
    }
    if (process.env.DITFA_SMOKE_ACTION === "quickFix") {
      // Wait for the language server to report the problem, then take the lightbulb's "Fix with Ditfa".
      let problems = [];
      for (let tries = 0; tries < 30 && problems.length === 0; tries += 1) {
        await sleep(500);
        problems = vscode.languages.getDiagnostics(document.uri);
      }
      log(`problems ${problems.length}`);
      if (problems[0]) editor.selection = new vscode.Selection(problems[0].range.start, problems[0].range.start);
      await vscode.commands.executeCommand("ditfa.quickFix", document.uri, problems);
      log(`quickFix done: ${JSON.stringify(document.getText())}`);
      await sleep(6000);
      log(`problems after ${vscode.languages.getDiagnostics(document.uri).length}`);
    }

    if (process.env.DITFA_SMOKE_ACTION === "fixProblems") {
      // The lightbulb's "Fix with Ditfa Agent…": the problems go to the agent in the chat.
      let problems = [];
      for (let tries = 0; tries < 30 && problems.length === 0; tries += 1) {
        await sleep(500);
        problems = vscode.languages.getDiagnostics(document.uri);
      }
      log(`problems ${problems.length}`);
      await vscode.commands.executeCommand("ditfa.fixProblems", document.uri, undefined, problems);
      log("sent to the agent");
    }

    const started = Date.now();
    while (Date.now() - started < holdMs && !existsSync(join(root, "stop"))) {
      await sleep(1000);
    }
    log("stopping");
  } catch (error) {
    log(`error ${error && error.stack ? error.stack : error}`);
    throw error;
  }
}

module.exports = { run };
