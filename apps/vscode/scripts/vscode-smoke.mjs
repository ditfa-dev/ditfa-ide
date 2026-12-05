#!/usr/bin/env node
/**
 * Opens Ditfa Code in a real VS Code window, with the real engine and a scripted local model,
 * so the panel can be seen and used the way a person would: a task list, commands, an edit,
 * approvals and the end-of-turn card. Nothing leaves the machine and no key is needed.
 *
 *   pnpm --filter ditfa-code run build
 *   node apps/vscode/scripts/vscode-smoke.mjs [work|error|slow|fix|fixwrong|fixslow|fixerror|fixnokey|demo-agent|demo-fix|demo-chat] [root]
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
// `demo-agent`, `demo-fix` and `demo-chat` are the scripted runs the README's recordings come from: a small shop
// project, a sized window and slower, streamed answers.
const demo = scenario.startsWith("demo-");
const fixing = scenario.startsWith("fix") || scenario === "demo-fix";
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
const DEMO = {
  "src/cart.ts": `import { applyDiscount } from "./discount";

export interface Item {
  name: string;
  price: number;
  quantity: number;
}

export function subtotal(items: Item[]): number {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

/** What the customer pays: the items, less a discount code when there is one. */
export function total(items: Item[], code?: string): number {
  return applyDiscount(subtotal(items), code);
}
`,
  "test/cart.test.mjs": `console.log("✔ subtotal adds every line");
console.log("✔ SAVE10 takes ten percent off");
console.log("✔ an unknown code changes nothing");
console.log("3 tests passed");
`,
  "package.json": `${JSON.stringify({ name: "shop-api", private: true, scripts: { test: "node test/cart.test.mjs" } }, null, 2)}\n`,
  "tsconfig.json": `${JSON.stringify({ compilerOptions: { strict: true, module: "esnext", target: "es2022", moduleResolution: "bundler" } }, null, 2)}\n`,
};
// The quick-fix recording starts from a typo the language server underlines.
const DEMO_FIX_FILE = DEMO["src/cart.ts"].replace('import { applyDiscount } from "./discount";\n\n', "").replace(
  "return applyDiscount(subtotal(items), code);",
  "return code === \"SAVE10\" ? subtotal(items) * 0.9 : subtotal(items);",
);
const DEMO_FIX_BROKEN = DEMO_FIX_FILE.replace("item.price * item.quantity", "item.price * item.quantit");

const DEMO_PLAN = ["Read the cart module", "Add applyDiscount", "Run the tests"];
const demoPlan = (...statuses) => call("update_plan", { plan: DEMO_PLAN.map((step, index) => ({ step, status: statuses[index] })) });
SCRIPTS["demo-agent"] = [
  demoPlan("in_progress", "pending", "pending"),
  call("exec_command", { cmd: "cat src/cart.ts" }),
  demoPlan("completed", "in_progress", "pending"),
  patch(
    "*** Begin Patch\n*** Add File: src/discount.ts\n+const CODES: Record<string, number> = { SAVE10: 0.1, WELCOME: 0.15 };\n+\n+/** The amount after a discount code; an unknown code changes nothing. */\n+export function applyDiscount(amount: number, code?: string): number {\n+  const rate = code ? (CODES[code.toUpperCase()] ?? 0) : 0;\n+  return Math.round(amount * (1 - rate) * 100) / 100;\n+}\n*** End Patch\n",
  ),
  demoPlan("completed", "completed", "in_progress"),
  call("exec_command", { cmd: "npm test --silent" }),
  demoPlan("completed", "completed", "completed"),
  say(
    "The import pointed at a module that did not exist. I added `src/discount.ts` with `applyDiscount`: it knows `SAVE10` and `WELCOME`, ignores unknown codes and rounds to cents.\n\nAll 3 tests pass.",
  ),
];
SCRIPTS["demo-chat"] = [
  say(
    "This module prices a shopping cart.\n\n- **`Item`** is one line of the cart: a name, a unit price and a quantity.\n- **`subtotal`** multiplies price by quantity for every line and adds them up.\n- **`total`** is what the customer pays: the subtotal, less a discount code when one is given.\n\n```ts\ntotal([{ name: \"Mug\", price: 12, quantity: 2 }], \"SAVE10\"); // 21.6\n```\n\nOne thing to watch: prices are plain numbers, so keep them in cents if you need exact money math.",
  ),
];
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
      const fixed = demo
        ? `\`\`\`ts\n${DEMO_FIX_FILE}\`\`\``
        : scenario === "fixwrong"
          ? "```ts\nexport const answ_er: = 41;\n```"
          : "```ts\nexport const answer = 41;\n```";
      response.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (content) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`;
      setTimeout(() => {
        response.write(chunk(fixed));
        response.end("data: [DONE]\n\n");
      }, scenario === "fixslow" ? 15000 : demo ? 4000 : 3000);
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
    setTimeout(async () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (event) => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      for (const event of events) {
        const text = demo && event.item?.type === "message" ? event.item.content[0].text : null;
        if (text) {
          // The recordings show the answer arriving, a few words at a time.
          const item_id = `msg_${requests}`;
          send({ type: "response.output_item.added", output_index: 0, item: { ...event.item, id: item_id, content: [] } });
          for (const piece of text.match(/\s*\S+\s*/g) ?? []) {
            send({ type: "response.output_text.delta", item_id, output_index: 0, content_index: 0, delta: piece });
            await new Promise((next) => setTimeout(next, 45));
          }
          send({ ...event, item: { ...event.item, id: item_id } });
        } else {
          send(event);
        }
      }
      response.end();
    }, 1500);
  });
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const { port } = server.address();

const home = join(root, "home");
const workspace = join(root, demo ? "shop-api" : "workspace");
const profile = join(root, "profile");
for (const dir of [home, join(workspace, "src"), join(workspace, "test"), join(workspace, ".vscode"), join(profile, "User", "globalStorage")]) {
  mkdirSync(dir, { recursive: true });
}
writeFileSync(
  join(home, "config.toml"),
  `model_provider = "mock"\nmodel = "${engineModel}"\n[model_providers.mock]\nname = "Scripted model"\nbase_url = "http://127.0.0.1:${port}/v1"\nwire_api = "responses"\n`,
);
if (demo) {
  for (const [path, text] of Object.entries(DEMO)) writeFileSync(join(workspace, path), text);
  if (scenario === "demo-fix") writeFileSync(join(workspace, "src", "cart.ts"), DEMO_FIX_BROKEN);
  if (scenario === "demo-chat") {
    writeFileSync(join(workspace, "src", "cart.ts"), DEMO_FIX_FILE);
  }
} else {
  writeFileSync(join(workspace, "src", "keep.ts"), fixing ? "export const answ er = 41;\n" : "export const answer = 41;\n");
}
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
    ...(demo
      ? {
          "window.commandCenter": false,
          "window.newWindowDimensions": "maximized",
          "window.zoomLevel": 1.5,
          "workbench.layoutControl.enabled": false,
          "editor.minimap.enabled": false,
          "editor.fontSize": 14,
          "breadcrumbs.enabled": false,
          "git.enabled": false,
          "workbench.secondarySideBar.defaultVisibility": "hidden",
          "editor.codeLens": true,
        }
      : {}),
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
      DITFA_SMOKE_SEND: fixing || scenario === "demo-agent" ? "0" : (process.env.DITFA_SMOKE_SEND ?? "1"),
      DITFA_SMOKE_ACTION: fixing ? "quickFix" : scenario === "demo-agent" ? "fixProblems" : "",
      DITFA_SMOKE_FILE: demo ? "src/cart.ts" : "src/keep.ts",
      // Time to start a recording before anything happens.
      DITFA_SMOKE_DELAY_MS: demo ? (process.env.DITFA_SMOKE_DELAY_MS ?? "14000") : "0",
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
