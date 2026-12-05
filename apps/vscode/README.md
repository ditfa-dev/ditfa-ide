<p align="center">
  <a href="https://ditfa.com/downloads"><img src="https://raw.githubusercontent.com/ditfa-dev/ditfa-ide/main/apps/vscode/media/readme/hero.png" alt="Ditfa Code, the AI coding agent for VS Code that shows its work" width="100%"></a>
</p>

<h1 align="center">Ditfa Code: AI coding agent for VS Code</h1>

<p align="center">
  An AI coding agent, chat, in-place fixes and Tab autocomplete for VS Code, Cursor, Windsurf and VSCodium.<br>
  It reads, writes and runs code in your workspace, and shows every step before it lands.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.0.1-4f94c5" alt="Version 1.0.1">
  <img src="https://img.shields.io/badge/VS%20Code-1.90%2B-2d62a0" alt="VS Code 1.90 or newer">
  <img src="https://img.shields.io/badge/license-Apache--2.0-2f9e6b" alt="Apache-2.0 license">
</p>

<p align="center">
  <a href="https://ditfa.com/downloads">Website</a> ·
  <a href="#get-started">Get started</a> ·
  <a href="#faq-and-troubleshooting">FAQ</a> ·
  <a href="https://github.com/ditfa-dev/ditfa-ide/blob/main/apps/vscode/CHANGELOG.md">What's new in 1.0</a> ·
  <a href="https://github.com/ditfa-dev/ditfa-ide/issues">Report an issue</a>
</p>

---

## Agent

Give Ditfa a task and watch it work. A live task list ticks off each step, commands and edits fold into one line you can open, and every turn ends with a card that says what changed, with **Review** and **Undo** one click away.

<p align="center"><img src="https://raw.githubusercontent.com/ditfa-dev/ditfa-ide/main/apps/vscode/media/readme/agent.gif" alt="Ditfa Code agent fixing a TypeScript error: it reads the file, creates a module, runs the tests and reports what changed" width="100%"></p>

- **You stay in control.** Choose what the agent may touch: read only, ask first, auto inside the workspace, or full access. Read-only is enforced by the engine's sandbox, not by a prompt.
- **Keep only the parts you want.** Edits show as a diff with a checkbox on every hunk, and each hunk has its own Undo after it lands.
- **Undo without Git.** Every message is a checkpoint you can restore.

## Chat

Ask about the code you have open. Select code and choose **Ditfa: Explain Selection**, or attach files with `@` and run commands and skills with `/`. Chat mode answers and explains and never edits files.

<p align="center"><img src="https://raw.githubusercontent.com/ditfa-dev/ditfa-ide/main/apps/vscode/media/readme/chat.gif" alt="Ditfa Code chat explaining selected TypeScript code inside VS Code" width="100%"></p>

## Fix with Ditfa

The lightbulb on any error or warning offers **Fix with Ditfa**. The fix is written in place, the editor checks it, and the line above offers **Keep**, **Undo** and **Diff**. For a bigger problem, **Fix with Ditfa Agent…** hands it to the agent.

<p align="center"><img src="https://raw.githubusercontent.com/ditfa-dev/ditfa-ide/main/apps/vscode/media/readme/fix.gif" alt="Fix with Ditfa correcting a TypeScript error in place, with Keep, Undo and Diff above the fixed code" width="100%"></p>

## Also in the box

| | |
| --- | --- |
| **Tab autocomplete** | Grey-text suggestions as you type, <kbd>Tab</kbd> to accept. Use your Ditfa plan, your own key, or a local model. Files that look like secrets are never sent. |
| **Any model** | Ditfa's models, OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, or local models through Ollama and LM Studio. |
| **Plan mode** | A step-by-step plan first. Save it, or click **Implement**. |
| **Round table** | Several models on one task: anonymous review and ranking, or a team led by the strongest model. |
| **Voice** | Dictate into the message box, or talk to Ditfa and hear the answer. |
| **Clear costs** | A context meter, the real model under every turn, optional time, tokens and estimated cost per stretch of work, and a hard token limit per turn. |
| **Terminal access** | Let Ditfa read your editor's terminals and, if you allow it, run commands in a terminal you can see. Off by default. |
| **Remote ready** | Works in Remote-SSH and WSL windows; the engine installs on the remote side. |

---

## Get started

1. Install **Ditfa Code** and open it from the activity bar, or press <kbd>Ctrl/Cmd</kbd>+<kbd>Alt</kbd>+<kbd>J</kbd>. There is no CLI to install first: the panel downloads its engine and checks it against the published SHA-256.
2. Choose how to reach a model: **sign in with Ditfa**, add your own API key, or pick a local model.
3. Ask for something. Use `@` to attach files and `/` for commands and skills.

| Shortcut | What it does |
| --- | --- |
| <kbd>Ctrl/Cmd</kbd>+<kbd>Alt</kbd>+<kbd>J</kbd> | Open Ditfa Code |
| <kbd>Ctrl/Cmd</kbd>+<kbd>Alt</kbd>+<kbd>L</kbd> | Add the selection to the chat |
| <kbd>Ctrl/Cmd</kbd>+<kbd>Alt</kbd>+<kbd>E</kbd> | Edit the selection |
| Lightbulb on a problem | Fix with Ditfa |

## Models and plans

- **A Ditfa account.** One sign-in in the browser gives the panel your plan's models, Ditfa's own tools (web search, images and more) over MCP, and your usage. Tab autocomplete and the agent use your plan's models on Plus and above. See [ditfa.com/pricing](https://ditfa.com/pricing).
- **Your own key.** OpenAI, Anthropic, Gemini, OpenRouter or DeepSeek. Keys live in your system keychain. No Ditfa account needed.
- **Local models.** Point it at Ollama or LM Studio and nothing leaves your machine.

With Ditfa as the provider, Fix with Ditfa runs through your Ditfa account: it uses a model your plan includes and counts against your plan's usage. This is rolling out with a Ditfa server update; until it reaches your account, the fix uses your key as before.

---

## FAQ and troubleshooting

**Is Ditfa Code free?**
The extension is free and open source (Apache-2.0). You pay only for the model you use: a Ditfa plan, your own API key, or nothing at all with a local model.

**Which editors does it work in?**
VS Code 1.90 or newer and editors built on it, such as Cursor, Windsurf and VSCodium. Install it from your editor's extension marketplace, or from the VSIX on the [GitHub releases](https://github.com/ditfa-dev/ditfa-ide/releases).

**Do I need a Ditfa account?**
No. An API key or a local model is enough. An account adds your plan's models, Ditfa's tools and voice.

**Can the agent change files without asking?**
Only if you allow it. In **Ask first** it asks before every edit and command. In **Read only** writing is blocked by the sandbox. With no folder open, Ditfa stays read-only.

**How do I undo what the agent did?**
Use **Undo** on a hunk, a file or the whole turn, or restore an earlier message as a checkpoint. Effects of commands, such as installed packages, are not undone, and the panel says so.

**The panel says it cannot find or start the engine.**
Run **Ditfa: Run Diagnostics** for a report you can read and share (it never includes key values), then **Ditfa: Restart Engine**. On a machine with no access to GitHub, copy the binary from a [release](https://github.com/ditfa-dev/ditfa-cli/releases) and use **Ditfa: Locate ditfa Binary…**.

**Sign-in does not come back to my editor.**
Some editors cannot receive the sign-in link. Copy the code from the browser page and run **Ditfa: Paste Sign-in Code**.

**Fix with Ditfa says it needs a plan or a key.**
The in-place fix needs a model it can call: a Ditfa plan with models, or your own API key for the provider you chose. **Fix with Ditfa Agent…** works with whatever the chat uses.

**Tab autocomplete shows nothing.**
It stays quiet until a provider is set. Run **Ditfa: Set Up Tab Autocomplete…** and pick a small, fast model. After three failures in a row it pauses for a minute.

**Does it work offline or behind a proxy?**
With a local model, yes. Extra environment variables for the engine, such as proxy settings, go in `ditfa.env`.

**Where do I report a bug or ask for a feature?**
Open an issue at [github.com/ditfa-dev/ditfa-ide](https://github.com/ditfa-dev/ditfa-ide/issues). Security reports: see [SECURITY.md](https://github.com/ditfa-dev/ditfa-ide/blob/main/SECURITY.md).

---

## Privacy

- Analytics are **off** by default.
- Prompts and file contents go only to the provider you choose. Local providers keep everything on your machine.
- Tab autocomplete sends nothing until a provider is set, and never sends files such as `.env`, `.npmrc`, SSH keys or `*.pem`.
- Voice audio goes to Ditfa for transcription and speech and is not kept.
- API keys live in your system keychain. Signing out turns off the keys this editor was given.

---

## Reference

<details>
<summary><b>Modes and access</b></summary>

Two choices, side by side in the mode menu.

**What Ditfa does**

| Mode | Behavior |
| --- | --- |
| Chat | Answers and explains; never edits files |
| Plan | Writes a step-by-step plan first. Download it, save it into the project, or click **Implement** |
| Agent | Edits files and runs commands to finish the task |

**What it may touch**

| Access | Sandbox | The agent asks |
| --- | --- | --- |
| Read only | Read-only | Never; writing is blocked |
| Ask first | Workspace | Before every edit and command |
| Auto | Workspace | Only to step outside the workspace |
| Full access | None | Never. Disposable machines only |

Read-only is enforced by the engine's sandbox, not by a prompt. Modes and models apply to your next message, in the same conversation. Changing provider starts a new one. With no folder open, Ditfa stays read-only.

</details>

<details>
<summary><b>Commands</b></summary>

| Command | Default keybinding |
| --- | --- |
| Ditfa: Open Chat | <kbd>Ctrl/Cmd</kbd>+<kbd>Alt</kbd>+<kbd>J</kbd> |
| Ditfa: Add Selection to Chat | <kbd>Ctrl/Cmd</kbd>+<kbd>Alt</kbd>+<kbd>L</kbd> |
| Ditfa: Edit Selection… | <kbd>Ctrl/Cmd</kbd>+<kbd>Alt</kbd>+<kbd>E</kbd> |
| Fix with Ditfa | Lightbulb menu on any error or warning |
| Ditfa: Fix Terminal Output | Terminal context menu |
| Ditfa: Add File to Chat | Explorer context menu |
| Ditfa: Explain Selection | Editor context menu |
| Ditfa: Set Up Tab Autocomplete… | Or click `Tab` in the status bar |
| Ditfa: Turn Tab Autocomplete On or Off | — |
| Ditfa: Review Uncommitted Changes | — |
| Ditfa: New Conversation / Stop Current Turn | — |
| Ditfa: Select Provider… / Sign In / Sign Out | — |
| Ditfa: Paste Sign-in Code | For editors that cannot receive the sign-in link |
| Ditfa: Open Settings Panel | Gear in the panel title |
| Ditfa: Upgrade Plan | — |
| Ditfa: Run Diagnostics / Show Logs / Restart Engine | — |

</details>

<details>
<summary><b>Custom providers</b></summary>

Custom providers live in `~/.ditfa/config.toml` and appear in the provider picker next to the built-in ones:

```toml
model_provider = "my-provider"
model = "my-model"

[model_providers.my-provider]
name = "My Provider"
base_url = "https://api.example.com/v1"
env_key = "MY_PROVIDER_API_KEY"
```

The model menu lists what your key can actually use, fetched from the provider. Type any id into it for a model it does not list.

</details>

<details>
<summary><b>Settings</b></summary>

| Setting | Default | Purpose |
| --- | --- | --- |
| `ditfa.executablePath` | `""` | Absolute path to `ditfa`; empty auto-detects |
| `ditfa.ditfaHome` | `""` | Override `DITFA_HOME` (default `~/.ditfa`) |
| `ditfa.provider` | `""` | Provider id |
| `ditfa.model` | `""` | Model id; empty uses the provider default |
| `ditfa.reasoningEffort` | `""` | `minimal` … `xhigh` for models that support it |
| `ditfa.approvalPolicy` | `on-request` | Set by the mode menu |
| `ditfa.sandboxMode` | `workspace-write` | Set by the mode menu |
| `ditfa.allowNetwork` | `false` | Let sandboxed commands reach the network |
| `ditfa.maxTokensPerTurn` | `0` | Stop a turn past this many tokens; `0` is off |
| `ditfa.completion.enabled` | `true` | Tab autocomplete; quiet until a provider is set |
| `ditfa.completion.provider` | `""` | Provider for Tab; empty follows the chat provider |
| `ditfa.completion.model` | `""` | A small, fast model for Tab |
| `ditfa.completion.debounceMs` | `300` | Pause after typing before asking |
| `ditfa.completion.maxTokens` | `128` | Longest suggestion, in tokens |
| `ditfa.completion.multiline` | `true` | Allow multi-line suggestions |
| `ditfa.completion.contextFiles` | `true` | Include excerpts of other open files |
| `ditfa.completion.disabledLanguages` | `["plaintext", "scminput", "git-commit"]` | Languages Tab stays quiet in |
| `ditfa.chatMode` | `""` | `chat`, `plan` or `agent`; empty keeps the last one picked |
| `ditfa.queueBehavior` | `queue` | What <kbd>Enter</kbd> does during a turn: `queue` or `steer` |
| `ditfa.notifyOnComplete` | `unfocused` | `always`, `unfocused` or `never` |
| `ditfa.chime` | `true` | Sound when a task finishes or needs approval |
| `ditfa.quickFix.preview` | `false` | Show Fix with Ditfa changes in the refactor preview before applying. Off, the fix applies at once with Keep, Undo and Diff |
| `ditfa.voice.language` | `""` | Dictation and voice language; empty follows the editor |
| `ditfa.voice.voice` | `nova` | Voice for spoken replies |
| `ditfa.voice.target` | `agent` | Who answers in voice mode: `agent` or `assistant` |
| `ditfa.voice.handsFree` | `true` | Keep listening after each reply |
| `ditfa.voice.captureSource` | `auto` | `panel`, `system`, `browser`, or `auto` |
| `ditfa.voice.autoSendDictation` | `false` | Send dictated text right away |
| `ditfa.roundtable.defaultMode` | `review` | `review` or `team` |
| `ditfa.roundtable.participants` | `[]` | Default models; empty picks a diverse set |
| `ditfa.roundtable.maxRounds` | `2` | Most critique rounds in review mode |
| `ditfa.roundtable.leader` | `auto` | Leader model; `auto` picks the strongest |
| `ditfa.featureModels` | `{}` | Model per feature; easier in the settings panel |
| `ditfa.showReasoning` | `true` | Show reasoning summaries in the transcript |
| `ditfa.autoContext.activeFile` | `true` | Tell the agent which file you have open |
| `ditfa.logLevel` | `info` | Output-channel verbosity; `trace` logs raw protocol |
| `ditfa.env` | `{}` | Extra environment variables for the `ditfa` process |

</details>

<details>
<summary><b>How it works</b></summary>

```
VS Code extension host
        │  JSON-RPC 2.0 over stdio (newline-delimited JSON)
        ▼
  ditfa app-server            ← ditfa-rs/app-server
        │
        ▼
  ditfa core agent  ──►  provider adapters  ──►  OpenAI / Anthropic / Gemini / local
```

The extension is a thin client. It spawns `ditfa app-server --listen stdio://`, completes the `initialize` handshake, and drives threads and turns over the same protocol the CLI and TUI use. All agent logic, sandboxing, and provider translation stay in Rust.

The extension is built from the packages in this repository: `@ditfa-ide/protocol` (wire types), `@ditfa-ide/contract` (panel ↔ host messages), `@ditfa-ide/core` (diffs, checkpoints, completion, sessions), `@ditfa-ide/cloud` (Ditfa account, models, voice), `@ditfa-ide/roundtable`, and `@ditfa-ide/webview`. See [ARCHITECTURE.md](https://github.com/ditfa-dev/ditfa-ide/blob/main/ARCHITECTURE.md).

Protocol types in `packages/protocol/src/generated/` are mirrored from `ditfa-rs/app-server-protocol/schema/typescript`, so the client type-checks against the exact wire contract. Regenerate with:

```bash
cargo test -p ditfa-app-server-protocol   # in ditfa-cli
DITFA_ENGINE_DIR=../ditfa-cli pnpm run sync-protocol
```

</details>

Building from source and contributing: see the [repository](https://github.com/ditfa-dev/ditfa-ide#readme) and [CONTRIBUTING.md](https://github.com/ditfa-dev/ditfa-ide/blob/main/CONTRIBUTING.md).

---

## License

Apache-2.0. See [LICENSE](https://github.com/ditfa-dev/ditfa-ide/blob/main/LICENSE) and [NOTICE](https://github.com/ditfa-dev/ditfa-ide/blob/main/NOTICE). “Ditfa” and the Ditfa mark are trademarks; see [TRADEMARKS.md](https://github.com/ditfa-dev/ditfa-ide/blob/main/TRADEMARKS.md).
