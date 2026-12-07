/**
 * Fails the build when a bundle outgrows its budget.
 *
 * Panels that take seconds to boot or run out of memory get there one
 * dependency at a time, so the budget is enforced rather than remembered.
 */
import { statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");

const BUDGETS = {
  // +60 KB in 0.7.0 for the device bridge: `ws` (~48 KB) and the terminal tools.
  // +7 KB in 1.0.0: Fix with Ditfa reviews its change in the editor (Keep, Undo, Diff, checked result).
  // +7 KB in 1.1.0: plan-aware Ditfa models, account connectors, skill management and Ditfa Voice.
  // +3 KB in 1.2.0: dropped images, connector icons and the remembered model names.
  // +1.2 KB in 1.3.0 for connected apps, Auto mode and going back (already over before this change), +12 KB for custom
  // providers (their store, per-thread engine config, the checks the panel shares and the same-id config guard).
  "extension.js": 392_000,
  // +10 KB JS and +6 KB CSS for the round table's team run card, start sheet and code review findings.
  // +45 KB in 1.0.0 in both panels for 37 makers' marks (brandData.ts), +15 KB for the folding
  // work rows, task list, turn card and cost estimate, +6 KB CSS for them.
  // +2.3 KB JS and +1 KB CSS in 1.3.0 for Auto mode, message details and going back from the Done card (over before this change).
  "webview.js": 199_000,
  "webview.css": 74_000,
  // +3 KB in 1.1.0 for the Plugins section (connectors, MCP presets and editing, skill controls).
  // +3 KB in 1.2.0 for the Plugins tabs (connectors from the account, skills, MCP, project rules).
  // +11.5 KB in 1.3.0 for custom providers: their rows, the add/edit form and its checks.
  "settings.js": 137_000,
  "settings.css": 28_000,
};

let failed = false;
for (const [file, limit] of Object.entries(BUDGETS)) {
  const size = statSync(resolve(DIST, file)).size;
  const over = size > limit;
  failed ||= over;
  console.log(`${over ? "FAIL" : "ok  "} ${file} ${size} / ${limit} bytes`);
}
process.exit(failed ? 1 : 0);
