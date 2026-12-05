#!/usr/bin/env node
/**
 * Opens Ditfa Code in a real VS Code window, with the real engine and a scripted local model,
 * so the panel can be seen and used the way a person would: a task list, commands, an edit,
 * approvals and the end-of-turn card. Nothing leaves the machine and no key is needed.
 *
 *   pnpm --filter ditfa-code run build
 *   node apps/vscode/scripts/vscode-smoke.mjs [work|error|slow|fix|fixwrong|fixslow|fixerror|fixnokey] [root]
 *
 * It uses `code` from PATH (or DITFA_SMOKE_CODE) and `ditfa` from PATH (or DITFA_E2E_BINARY),
 * with a fresh profile, so it never touches the user's own VS Code or Ditfa settings.
 * Touch `<root>/stop` to close the window.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const extension = resolve(here, "..");
const scenario = process.argv[2] ?? "work";
const fixing = scenario.startsWith("fix");
// A model the engine knows, so it offers its own edit tool and the real context window.
const engineModel = process.env.DITFA_SMOKE_MODEL || "gpt-5.5";
const root = process.argv[3] ? resolve(process.argv[3]) : mkdtempSync(join(tmpdir(), "ditfa-smoke-"));
mkdirSync(root, { recursive: true });

const which = (name) => spawnSync("which", [name], { encoding: "utf8" }).stdout.trim();
const code = process.env.DITFA_SMOKE_CODE || which("code");
const binary = process.env.DITFA_E2E_BINARY || which("ditfa");
if (!code || !binary) {
  console.error("needs `code` and `ditfa` on PATH (or DITFA_SMOKE_CODE / DITFA_E2E_BINARY)");
  process.exit(1);
}

const call = (name, args) => [
  { type: "response.output_item.done", item: { type: "function_call", name, call_id: `${name}-${Math.random()}`, arguments: JSON.stringify(args) } },
];
const plan = (...statuses) =>
  call("update_plan", {
    plan: ["Read the module", "Add a helper", "Check it runs"].map((step, index) => ({ step, status: statuses[index] })),
  });
const patch = (input) => [
  { type: "response.output_item.done", item: { type: "custom_tool_call", name: "apply_patch", call_id: `patch-${Math.random()}`, input } },
];
const say = (text) => [
  { type: "response.output_item.done", item: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } },
];

const SCRIPTS = {
  work: [
    plan("in_progress", "pending", "pending"),
    call("exec_command", { cmd: "ls -la src && cat src/keep.ts" }),
    plan("completed", "in_progress", "pending"),
    patch(
      "*** Begin Patch\n*** Add File: src/greet.ts\n+export function greet(name: string): string {\n+  return `Hello, ${name}!`;\n+}\n*** Update File: src/keep.ts\n@@\n-export const answer = 41;\n+export const answer = 42;\n*** End Patch\n",
    ),
    plan("completed", "completed", "in_progress"),
    call("exec_command", { cmd: "node -e \"console.log('checks pass')\"" }),
    plan("completed", "completed", "completed"),
    say(
      "This module exports one constant. I fixed `answer` and added a helper:\n\n```ts\nexport function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n```\n\nThe check prints `checks pass`.",
    ),
  ],
  // The model answers with a server error: the turn ends with the error card.
  error: [],
  // Long enough to press Stop halfway.
  slow: [plan("in_progress", "pending", "pending"), call("exec_command", { cmd: "sleep 30" })],
};
const script = [...(SCRIPTS[scenario] ?? SCRIPTS.work)];
let requests = 0;

const server = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    requests += 1;
    writeFileSync(join(root, `request-${requests}.json`), body);
    if (request.url?.endsWith("/chat/completions")) {
      // Fix with Ditfa calls the model directly: answer with the excerpt fixed, slowly enough to see it work.
      // `fixwrong` answers with a change that does not fix it, to show what the editor says then.
      if (scenario === "fixerror") {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "The scripted model is down." } }));
        return;
      }
      const fixed = scenario === "fixwrong" ? "```ts\nexport const answ_er: = 41;\n```" : "```ts\nexport const answer = 41;\n```";
      response.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (content) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`;
      setTimeout(() => {
        response.write(chunk(fixed));
        response.end("data: [DONE]\n\n");
      }, scenario === "fixslow" ? 15000 : 3000);
      return;
    }
    if (scenario === "error") {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "The scripted model is down." } }));
      return;
    }
    const id = `resp_${requests}`;
    const usage = {
      input_tokens: 12000 + requests * 900,
      input_tokens_details: { cached_tokens: requests > 1 ? 10000 : 0 },
      output_tokens: 180,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 12180 + requests * 900,
    };
    const events = [
      { type: "response.created", response: { id } },
      ...(script.shift() ?? say("Done.")),
      { type: "response.completed", response: { id, usage } },
    ];
    // A pause per step, so the panel shows work in progress and real durations.
    setTimeout(() => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      response.end();
    }, 1500);
  });
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const { port } = server.address();

const home = join(root, "home");
const workspace = join(root, "workspace");
const profile = join(root, "profile");
for (const dir of [home, join(workspace, "src"), join(workspace, ".vscode"), join(profile, "User")]) {
  mkdirSync(dir, { recursive: true });
}
writeFileSync(
  join(home, "config.toml"),
  `model_provider = "mock"\nmodel = "${engineModel}"\n[model_providers.mock]\nname = "Scripted model"\nbase_url = "http://127.0.0.1:${port}/v1"\nwire_api = "responses"\n`,
);
writeFileSync(join(workspace, "src", "keep.ts"), fixing ? "export const answ er = 41;\n" : "export const answer = 41;\n");
spawnSync("git", ["init", "-q", "."], { cwd: workspace });
writeFileSync(
  join(workspace, ".vscode", "settings.json"),
  JSON.stringify(
    {
      "ditfa.executablePath": binary,
      "ditfa.ditfaHome": home,
      "ditfa.provider": "mock",
      "ditfa.model": engineModel,
      "ditfa.env": { NO_PROXY: "*", no_proxy: "*" },
      "ditfa.activity.showTokens": true,
      "ditfa.activity.showCost": true,
      // One price of the user's own, so the Settings table has a row to look at and remove.
      "ditfa.activity.prices": { [engineModel]: { input: 1.25, output: 10, cachedInput: 0.125 } },
    },
    null,
    2,
  ),
);
writeFileSync(
  join(profile, "User", "settings.json"),
  JSON.stringify({
    "security.workspace.trust.enabled": false,
    "workbench.startupEditor": "none",
    "workbench.tips.enabled": false,
    "telemetry.telemetryLevel": "off",
    "update.mode": "none",
    "extensions.autoCheckUpdates": false,
    "chat.disableAIFeatures": true,
    "window.restoreWindows": "none",
  }),
);

console.log(`root ${root}\nmodel http://127.0.0.1:${port}/v1 (${scenario})`);
const child = spawn(
  code,
  [
    "--wait",
    "--new-window",
    `--user-data-dir=${profile}`,
    `--extensions-dir=${join(root, "extensions")}`,
    `--extensionDevelopmentPath=${extension}`,
    `--extensionTestsPath=${join(extension, "tests", "vscode", "driver.cjs")}`,
    workspace,
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      DITFA_SMOKE_ROOT: root,
      DITFA_SMOKE_SEND: fixing ? "0" : (process.env.DITFA_SMOKE_SEND ?? "1"),
      DITFA_SMOKE_ACTION: fixing ? "quickFix" : "",
      // Fix with Ditfa calls the provider directly and wants a key; the scripted model takes any. `fixnokey` leaves
      // it out, as for someone signed in from the browser with no API key.
      ...(scenario === "fixnokey" ? {} : { MOCK_API_KEY: "smoke" }),
    },
  },
);
child.on("exit", (status) => {
  console.log(`VS Code closed (${status}); the model got ${requests} requests`);
  server.close();
  process.exit(status ?? 0);
});
