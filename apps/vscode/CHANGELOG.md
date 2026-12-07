# Changelog

All notable changes to the Ditfa Code extension are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [1.5.0] — 2026-12-08

### Added

- **Several conversations at once.** Opening another conversation, or starting a new one, no longer stops the one that is working: it carries on in the background, with its own approvals, questions, queued messages and context. Its approval cards wait in that conversation and show when you go back to it. Up to three run at once (`ditfa.maxParallelConversations`, 1–10): a message sent past the limit stays in the box, to send when one finishes. A conversation out of sight keeps its own model, and the limit on tokens per turn holds for each of them. **Stop all** in the history stops every conversation at work.
- **How each conversation is doing, in the history.** A dot next to each conversation: blue and pulsing while it works, amber when it needs you (an approval or a question), green when it finished while you were elsewhere, red when it stopped with an error. Opening a finished conversation clears its dot. The history button shows a dot too, and the history says how many are running.
- **A clearer history.** Conversations are grouped by Today, Yesterday, This week and Earlier, with the provider's name, the open one marked, and a New conversation button next to search.
- **Dictation, redone.** While you talk the box shows a live meter, a timer and, with offline dictation, a first guess at the phrase you are saying; each phrase is typed in as soon as you pause. Online the guess is off by default, since each one sends the phrase so far again (several times the speech time); `ditfa.voice.livePreviewOnline` turns it on. **Cancel** (or Esc) stops and takes the dictated words back out, **Done** (or Enter) keeps them for you to read over, and **Send** stops and sends the message once the last words are in.

### Changed

- **A 500K-token context window for every cloud model**, from the first message of a window, and for older conversations once reopened. It is never more than the size a model's listing states (Ditfa's catalog, and services such as OpenRouter that list sizes); models on this machine or your local network keep the engine's size. The sizes are read when Ditfa starts and when you switch provider. A model of your own key whose service states no size gets 500K: if it holds less, the conversation is compacted and the message sent again when the service says it is full. Each conversation has its own window and its own gauge.
- **Test a key in Settings.** **Test** next to a saved key asks the service anew for its models and says how many it offers, or why it refused, without leaving Settings.
- **A full context window recovers by itself.** When the service says a conversation no longer fits the model (OpenAI's error code, or the usual wording: "maximum context length", "prompt is too long"), it is compacted and your message sent again, once. A service that words it otherwise still shows the error with a Compact button.
- **Keys, models and providers** in the model menu now opens Settings at Models, also when Settings is already open on another section.
- New icons for Settings (a proper gear), images, the advisor and skills.

### Fixed

- **Anthropic's model list.** The list request sent the key both as `x-api-key` and as a bearer token; it now sends it the way Anthropic documents (`x-api-key` only), and loads the whole list instead of the first 20. When a service still refuses, the message says why in the service's own words, and a 403 (region, permission) no longer reads as a bad key.
- **Conversation titles no longer show Ditfa's hidden notes** ("hi <ditfa-context> - note: Mode: Auto…").
- A blank conversation no longer picks up messages from another conversation running beside it.
- Messages waiting in a queue survive an engine restart (new keys, a turn that would not stop): the open conversation keeps them, and one that was running out of sight shows red and keeps them, paused, until you open it. New keys wait for background conversations to finish, and say so.
- The "/" list follows the engine after it restarts, and Shift+Enter makes a new line even while the "@" or "/" list is open.
- **"@" always lists files.** With no file open in the editor, "@" showed nothing; it now lists the workspace's files after the open tabs (without build output and dependencies). Folders show as folders, a late search no longer reopens a list you typed past or covers another menu, and "@" right after a Persian zero-width joiner works.
- **"/" commands.** Picking a command or skill removes only the "/name" you typed, not the rest of the message; commands whose name starts with what you typed come first; and the Commands and Reference tiles in the sliders menu work when the box already has text.
- `/compact` in an empty conversation says there is nothing to compact instead of doing nothing.

## [1.3.0] — 2026-12-07

### Added

- **Custom providers.** Settings → Models → **Other providers** connects any model service that speaks the OpenAI Chat Completions or Responses API: a hosted service, a company gateway, or a server on your network. Give it a name, a base URL (https, or http on this machine or your local network) and, if needed, an API key, extra headers and model ids. Its models show in the chat's model menu like the built-in providers; ids it does not list can be typed. The key and header values stay in your system keychain, and nothing is written to config.toml. Services with only an Anthropic- or Gemini-style API are not supported; most offer an OpenAI-compatible endpoint.
- **Auto mode, now the default.** Auto picks how to work from the request: it answers a question directly, and for work with several steps it reads first, sets out a plan, carries it out and checks the result. Chat, Plan and Agent are still in the mode menu. If your default mode was Agent, it moves to Auto once; pick Agent again to keep it.
- **Go back from the Done card.** The undo button at the end of a turn's Done card opens a short confirm card. **Go back** reverts that turn's file changes and every later turn's, removes those messages and puts the prompt back in the box. It works on older turns and after a restart. Side effects of commands stay, and files with unsaved edits are left alone.
- **Message details.** The info button next to **Ask again** shows when an answer was given: the date, the time and how long ago.
- **Drop anywhere in the panel.** Dragging files or images over Ditfa Code shows a drop target over the whole panel, not only over the composer.
- **Advisor (`/advisor`).** Pick a stronger model for a conversation, and the model you chat with consults it when it is stuck, before a large or risky change, or to check a plan. The model you chat with still does the work. The picker lists the models you can reach, strongest first, and each consultation shows in the conversation with the advice it got. The choice is kept per conversation. Conversations started before this version cannot use an advisor; start a new one.
- **Questions from the agent.** When a request is unclear, or a choice is yours to make, the agent asks one to three short questions. They appear in a card above the message box, in the language you write in. Each option shows its trade-off and the recommended one is marked. You can pick one with a number key or type your own answer. Skip lets the agent go on with its own judgement.
- **A larger context window.** Ditfa's own models now get up to a 500K-token window, never more than the model's listing says it takes; models of other providers keep their own size. The gauge shows the part a conversation can fill, a little under the full window. Ditfa compacts on its own near the end, and at 85% a card offers to compact first. The size is set when a conversation starts, so switching to a smaller model mid-conversation keeps it until the conversation is reopened.

### Changed

- **A cleaner message box.** Mode, permissions and the context gauge moved into the sliders menu next to the box, together with the advisor. That menu shows how full the context is and opens the context card. The sliders button shows a dot when the context is nearly full, and turns red with full access. `/compact` compacts from the box.

### Fixed

- **Connected apps reach the agent.** Apps connected to your Ditfa account (GitHub, for example) showed as connected while the agent said it had no access. The engine listed their tools once per conversation, so an app connected later never arrived; Ditfa Code now reloads the tools when the connected set changes, and tells the model which apps it has and how their tools are named.
- **Round table setup no longer throws** when a checkbox had focus as the panel redrew.

### Security

- A custom provider that a Ditfa config file also defines under the same id is not used: the file's key settings would merge into it. The turn stops with a message naming the entry to remove.

## [1.2.0] — 2026-12-06

### Fixed

- **Images drop into the composer.** An image dragged from Finder, a web page, the Explorer or an editor tab now attaches as an image the model can see, not as a path. Files and folders from the Explorer attach as before. The composer outlines itself while you drag, and says when a dropped image is over 8 MB. VS Code only lets a panel take a drop from the Explorer or an editor tab while you hold Shift.
- **Dictation and voice mode start right away.** They now record with the computer's own recorder (sox or ffmpeg) first, instead of waiting on the panel's microphone, which VS Code always refuses. A short phrase taken for a language Ditfa Voice does not transcribe no longer fails dictation (needs the matching Ditfa speech update).
- **The model button shows the model you chose.** Picking a Ditfa model showed its internal id and the Ditfa logo; it now shows the model's own name and logo, also after a restart.

### Changed

- **Context, on hover.** Hovering the context gauge opens a card above the composer with how much is used, how much is left and this conversation's tokens. Clicking it no longer compacts at once: the card asks first, with **Compact** and **Not now**.
- **Voice mode looks like Ditfa.** The orb is Ditfa's blue and glows with your voice.

- **Plugins has tabs.** Settings → Plugins is now split into **Connectors**, **Skills**, **MCP servers** and **Project rules**, like Plugins on the web. Search still finds everything on every tab.
  - **Connectors** lists what your Ditfa account has under Plugins on the web: the apps you connected, with their logo, a short description and whether they are connected or need reconnecting, and a few more you can connect. It is read-only here; **Manage** and **Connect** open that connector on the web, and **Manage on the web** opens Plugins. If the list cannot load, the tab says so and offers **Try again**.
  - **MCP servers** keeps your local servers manageable as before (switch, edit, remove, add), with terminal access below them.

## [1.1.0] — 2026-12-05

### Added

- **Ditfa's models on every plan, Free included.** Signed in to Ditfa, the agent runs on the models your plan includes, the same ones as Ditfa on the web, and counts against the same usage. Free no longer asks you to upgrade first. Models your plan does not include show with a lock and the plan that has them. Needs the matching Ditfa server update.
- **One Plugins page.** MCP & tools and Skills & rules are now one Settings page:
  - **Your Ditfa account's connectors.** GitHub, Notion and the other apps you connected on the web show here with their status, and the agent can use them too. **Open Plugins** adds more.
  - **Popular servers in one click.** Context7, Playwright, DeepWiki, Memory and Fetch fill the form for you. **Edit** changes a server's command or URL and keeps its environment and headers.
  - **Skills you can manage.** Turn any skill on or off, built-in ones included. Open one to edit it, delete your own (they go to the trash), or name a new one and start from a template.
- **Ditfa Voice on every plan, Free included.** Signed in to Ditfa, dictation and voice mode run on Ditfa's own speech models, free and online, in many languages, with nothing to download. The microphone's setup card offers Ditfa Voice next to the two offline models; signed out, dictation stays offline on this computer. Choose what dictation runs on in Settings → Voice → Dictation. Needs the matching Ditfa server update.
- **Read aloud.** A speaker button under each answer reads it with Ditfa Voice, without the code blocks. Click it again, or start another answer, to stop.

### Fixed

- **Model names show as names.** The model menu shows each Ditfa model's name from your plan instead of its internal id, and searching finds a model by either.
- **Adding an MCP server is clearer.** The name field no longer looks filled in when it is empty.

## [1.0.1] — 2026-12-05

### Fixed

- **Settings and the model menu load again for signed-in accounts.** Ditfa's plans now bill by tokens, and the account page no longer sends credit counts; the extension still read them, so Settings showed "Cannot read properties of undefined (reading 'used')" and the Ditfa model list stayed empty. The profile is now read field by field, so a missing part shows as empty instead of breaking the page.
- **Settings no longer asks the server again and again while it is open.** Reading the profile counted as a change, which made the page read the profile again, several times a second. Now only a real change refreshes it.

### Changed

- **Usage shows as a share left.** The account page and the account button show how much of your plan's usage is left ("73% left") and how long the window takes to refill, instead of credit counts.
- **Voice mode moved to the message box.** With nothing typed, the round button at the bottom right starts voice mode; type a character or attach a file and it turns back into Send. The voice button at the top of the panel is gone.

## [1.0.0] — 2026-12-05

### Added

- **Fix with Ditfa for every signed-in account.** With Ditfa as the provider, the in-place fix now goes through your Ditfa account instead of an API key: it uses a model your plan includes and counts against your plan's usage, on Free too. When the usage is spent, the message says so and links to the plans. Other providers still use their own key. Needs the matching Ditfa server update.
- **A live task list.** For work with more than one step, the agent's tasks show under the conversation: a dashed ring for what waits, a turning ring for what runs now, a tick for what is done, with a count and a progress bar. Fold it to keep only the current task in view. The agent is now asked to keep this list for every multi-step request.
- **Work folds into one line.** Each stretch of commands, edits, tool calls and thinking becomes a single line such as "Ran 2 commands, edited 5 files, created 2 files +340 −260". It stays open while it runs or when something failed, and folds when done. Open it to see each step, and open a step to see the command and its output, or the diff with Review and Undo.
- **Makers' marks on models, in colour.** The model menu, the model button, the provider tabs, the round table's seats and Settings show the mark of the company behind each model, in its own colours on a small tile. Makers whose mark is one colour by design (OpenAI, Anthropic, xAI and others) get a tile in the opposite tone. Ditfa's own models show the Ditfa mark.
- **Time, tokens and an estimated cost for each stretch of work.** The folded line of a stretch of work, and the end of each turn, can show how long it took, how many tokens it used and a rough cost from the model's public API price. Only the time is on at first; turn the others on in Settings → Agent → Work summary. The cost is an estimate, not a bill: a plan charges credits, a local model costs nothing, and Ditfa's own models have no public price, so none is shown. Set your own prices with `ditfa.activity.prices`.
- **A new Marketplace page.** The README now opens with short recordings of the agent, chat and Fix with Ditfa, a quick start, and answers to common questions.
- **A card where each turn ends.** It says whether the turn is done, stopped or stopped by an error, what it took and changed, and how many tasks are left, with **Continue** when there is more to do. A stopped or failed turn gets one too.

### Changed

- File rows say Created, Updated or Deleted instead of A, M, D, and line counts leave out an empty side ("+27", not "+27 -0").
- A command shows a turning ring while it runs, and the full command line when opened.
- A tool call with details opens on click instead of always showing them.
- The task list moved from above the composer into the conversation.

- The footer under a turn is now its end card; tokens there follow the Work summary settings.

### Fixed

- In a narrow panel the mode button no longer spills out of its pill; the permission label gives way below 400 px.
- A switch that is on no longer shows blank in a theme without a button colour.

## [0.7.0] — 2026-11-05

### Added

- **Terminal access for Ditfa.** Ditfa in the web app, the desktop app and Ditfa Code's own agent can list your editor's terminals, read what ran in them (commands, exit codes, output) and, if you allow it, run commands in a terminal you can see. Turn it on in Settings → MCP & tools → Terminal access: **Ask before running commands** shows each command, why it is wanted and who asks before anything runs; **Read and run without asking** skips the question. Off by default, uses your Ditfa sign-in, and never runs commands in Restricted Mode.
- Output Ditfa reads has escape codes removed and obvious secrets (API keys, tokens, passwords, private keys) hidden before it leaves the editor.
- A status bar entry shows whether terminal access is connected.
- **Panel Review.** Every model you seat reviews your uncommitted changes on its own, each reading the files in its own order. They then vote anonymously on each other's findings, so you see only what holds up: each finding has its severity, file and line, and a Unanimous, Majority, Single reviewer or Disputed badge. **Fix with agent** and **Fix all confirmed** hand the confirmed findings to the agent, which changes code through its usual approvals. It never sends lock files, build output, binaries or the target of a symbolic link, and it runs only in a trusted workspace.

### Changed

- **The round table is a team view now.** The big table diagram is gone. Each run is one card: the request, a step rail (Answers → Critique → Ranking → Verdict, Plan → Assign → Build & review → Integrate, or Find → Vote → Summary), the answer first, then one row per model. Open a row to read everything that model wrote, step by step. Review mode shows the peer ranking, and Team mode a task list.
- Settings → Round table lists models in a table (model, provider, strengths, leader, seated) instead of the diagram.
- Every panel and settings page fits widths from about 170 px up, plus short windows.
- Models keep their letter after the reveal ("B · GPT-5"), so the verdict's references still make sense.
- Implement and Fix use Agent mode for that one message without changing your chosen mode. What the models wrote goes to the agent as material to check, not as instructions.

### Fixed

- **Stop works on the first click**, even while the models stream. It says "Stopping…" at once, and every model still working ends as Stopped. Esc and the composer's Stop button stop the newest table too.
- A round table card no longer vanishes when the chat's first message (often Implement) is sent. It comes back after a reload, stays in the conversation it started in, and a table cut off by a reload shows as stopped.
- A "no change" critique no longer replaces a model's proposal. A failed or empty answer from the leader hands over to the next model instead of showing half an answer, and two leaders' texts are never joined.
- Busy (429) and server (5xx) errors are retried. A model that is thinking quietly is no longer taken for a stuck one. OpenAI reasoning models get the parameters they accept.
- A request too short to work on, or too few reachable models, is refused before anything starts, and what you typed stays in the sheet.
- Saved reports no longer overwrite each other.

## [0.6.0] — 2026-11-05

### Added

- **A real round table.** The models sit around a round table you can see: each has its own color, the leader wears a crown, and while the table works every seat shows whether it is thinking, done or failed. What each model says reads like a conversation, the peer ranking is a bar chart, and the leader's answer stands out at the end.
- **Seat models from Settings → Round table.** Click any model to seat it and a seat to free it; models are grouped by provider, and the table you set is where the next round table starts.
- **Models from every provider at the round table and in Settings**: Ditfa, each API key you added (OpenAI included), local servers, and providers from your Ditfa config.
- **The model menu switches providers itself.** Tabs for Ditfa, OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Ollama and LM Studio show which ones are ready; a provider that is not set up shows its key form, sign-in or start command right there.
- **A new composer**, like Ditfa on the web: a soft rounded box; a menu for files, commands, references, the open file, round table and settings; the model with ⌃⌄; and voice mode in the send button's place while the box is empty.
- **Attach files from the system file dialog** and the open file or selection from the composer menu.
- **Voice mode at the top of the panel.** The whole panel becomes a conversation, like Ditfa's own voice mode: a white orb that follows your voice, listens, thinks and speaks, shows what you said and what Ditfa answered, with mute and end buttons. Talk or tap the orb to interrupt.
- **Offline dictation, free and private.** The microphone in the message box turns speech into text on this computer with Whisper (whisper.cpp): no account, no API, no internet once set up. Text appears phrase by phrase while you talk. One click sets it up on macOS (Homebrew), with a Fast (82 MB) or Accurate (574 MB, every major language) model checked against its published checksum; on Windows and Linux it uses `whisper-cli` from your PATH. The open file and project names prime the model so code words come out right. `ditfa.voice.dictationEngine` chooses offline, cloud, or offline first.
- **A broken microphone recorder is found and named.** An ffmpeg or sox that is installed but no longer starts (after a Homebrew upgrade, say) is skipped with the reason, and offline dictation setup installs sox in its place.
- **Voice with your own OpenAI key.** Dictation and voice mode run on the Ditfa plan's voice, or, without a Ditfa sign-in, on an OpenAI key you added (transcription and speech).

### Changed

- API keys and the sign-in code are typed into the panel itself, in the setup screen, the model menu and Settings; no input box opens at the top of the editor anymore. Keys still go only to the system keychain.
- Ollama and LM Studio count as ready only while they answer: a message is no longer sent to a local server that is not running, and the panel shows how to start it instead.

### Fixed

- OpenAI keys work at the round table and show as saved in Settings.
- Settings listed no models without a Ditfa sign-in.

## [0.5.1] — 2026-11-05

### Changed

- The extension uses the Ditfa app icon in the VS Code Marketplace, Open VSX, and the editor.

## [0.5.0] — 2026-11-03

Ditfa Code now lives in its own repository, [ditfa-dev/ditfa-ide](https://github.com/ditfa-dev/ditfa-ide), split into packages under `@ditfa-ide/*`.

### Added

- **Round table.** Put several models on one task. *Review* mode: every model answers on its own, critiques the others anonymously (labels, not names), ranks them, and the leader writes the result with the disagreements kept. *Team* mode: the leader splits the work and each part goes to the model best suited for it, reviewed by a different model. The leader is the strongest participant by default. Each model gets its own live lane; a token and cost budget stops the table cleanly. Save the outcome to `.ditfa/round-tables/`, copy it, or hand it to the agent to implement.
- **Voice.** A dictation button that only types what you say, and a separate voice mode that talks back in your language, with hands-free turn taking and barge-in. Voice requests go to the agent (with a spoken summary) or to a quick assistant; voice, language, and microphone source are settings.
- **Settings panel** (**Ditfa: Open Settings Panel**): account and plan, usage meters, models per feature, modes and permissions, Tab autocomplete, voice, round table, MCP servers and skills, all searchable.
- **Message queue.** Messages sent while Ditfa works wait above the input and go out one by one; reorder, edit, remove, or send one now. <kbd>Cmd/Ctrl</kbd>+<kbd>Enter</kbd> steers the running turn instead. A failed or stopped turn pauses the queue.
- **Fix with Ditfa** now fixes the code in place: a quick, focused edit around the problem, shown in the refactor preview first. **Fix with Ditfa Agent…** hands the problem to the agent instead.
- Per-message actions: copy, edit and resend, retry, and **Back to here**, which restores the files and the conversation to that message.
- Plans can be downloaded, saved into the project, or implemented with one click.
- Notification and an optional chime when a task finishes or needs your approval.
- Models show what they accept (images, files, reasoning effort) and only the controls they support; models your plan does not include are marked, with the plan that does.

### Changed

- Modes are two separate choices: **Chat / Plan / Agent** (what Ditfa does) and **Read only / Ask first / Auto / Full access** (what it may touch).
- Tab autocomplete is on by default and stays silent until a provider is set.
- Diffs show line numbers and word-level highlights; small changes open expanded.
- The loading mark is the Ditfa sparkle.

## [0.4.0] — 2026-10-24

### Added

- **Sign in with Ditfa** in the browser, for VS Code, Cursor, Windsurf, VSCodium, and other editors built on VS Code. The handoff is a PKCE-bound one-time code; editors that cannot receive the link take the code pasted. One sign-in sets up Ditfa models, Ditfa's own tools (web search, images, and more) over MCP, and usage.
- Account chip in the panel with plan and usage, and upgrade links where a feature needs a higher plan.
- **Ditfa: Sign Out** turns off the keys this editor was given.

### Fixed

- Sign-in no longer opens a page that does not exist, and no token is ever put in a URL.

## [0.3.0] — 2026-10-13

### Added

- **Tab autocomplete.** Inline suggestions accepted with <kbd>Tab</kbd>, from any provider Ditfa supports or a local model. Local code models use fill-in-the-middle; everything else uses chat completions. Off until you set it up and turn it on; never uses files that look like secrets; pauses after repeated failures.
- **Choose hunks before an edit lands.** Every hunk of a multi-hunk edit has a checkbox in the approval card; unticked hunks are taken back out as soon as the patch is applied.
- **Undo any hunk, or a whole file, after an edit.** Hunks are located by content, so it still works after other edits moved the lines. The agent is told what you took back.
- Status-bar item for Tab autocomplete, and **Ditfa: Set Up Tab Autocomplete…**.

### Changed

- Restoring a checkpoint, the diff editor, and the turn review all account for hunks you already undid.

## [0.2.0] — 2026-09-29

A rebuild of the panel and the layer under it.

### Added

- One-click engine install with SHA-256 verification, and diagnostics.
- Setup with no CLI and no account: Ditfa sign-in, API keys in the system keychain, or local models.
- Checkpoints: restore any message to revert file changes and rewind, without Git.
- Plan, Ask first, Auto, and Full access modes, applied per message and enforced by the sandbox.
- Model menu in the panel, listing what the provider really offers.
- Conversation search, rename, and delete in the panel.
- `/` commands and skills, inline edit, Fix with Ditfa, Fix Terminal Output, pasted images.
- Inline diff preview in the approval card.
- Context meter, per-turn tokens and model, an optional token limit, and a loop guard.
- Conversations restored on reload, including commands and diffs.
- Automatic engine restart with the conversation resumed.
- New look built on the Ditfa mark and its motion.

### Fixed

- **Attached files never reached the model.** `mention` inputs are for plugins and are dropped by the core.
- **Sign-in used the wrong flow** for Ditfa accounts; it now runs `ditfa login`.
- **Every user message appeared twice.**
- **Click handlers stacked up** on each state update, so collapse toggles cancelled themselves, and the draft was wiped.
- **Context percentage used lifetime tokens**, reaching 100% far too early.
- **New and deleted files showed wrong stats and an empty diff**: they carry content, not a diff.
- **Provider model lists showed OpenAI models** for every provider.
- **A retried request added a card per attempt**, and a fatal error appeared twice.
- **An approval stayed on screen** after the turn was interrupted.
- **A server killed by a signal looked alive**, and MCP elicitation requests failed.
- **A hung or failing engine gave no reason.** Starting now times out and shows stderr.
- Writing to a dead server could crash the extension host (EPIPE).
- Picking a model failed with no folder open and dirtied `.vscode/settings.json` otherwise.
- `Cmd+Shift+D` no longer overrides Run and Debug.
- A window with no folder ran the agent against `/`.

### Changed

- The engine starts with the panel, not with the editor, and a missing engine no longer opens a modal on startup.
- Streaming updates are batched, and command output is capped.

## [0.1.1] — 2026-09-15

### Fixed

- **Wrong wire field names.** The extension still used the pre-rebrand login and
  home-directory field names, which the server had already renamed. Sign-in
  via browser and the startup log line were both affected.
- **Release pipeline never ran.** The workflow's path filters and working
  directories assumed `ditfa-code/` was a subdirectory; it is the repository root.
- **Repository metadata** pointed at `Foshati/arlenta` instead of
  `ditfa-dev/ditfa-cli`.
- **Install instructions** referenced `@ditfa/cli`, which is not a published
  package. The CLI is published as `ditfa`.

### Changed

- Protocol types regenerated after the error-info and response-handoff enums were
  renamed in Rust, so the generated schema filenames now match the types they
  export and `sync-protocol` no longer has to repair them.

### Verified

- End-to-end against a compiled `ditfa` binary: handshake, `thread/start`,
  `model/list`, `account/read`, `permissionProfile/list`, `config/read`, and
  server notifications.

## [0.1.0] — 2026-09-13

First release.

### Added

- Chat sidebar backed by `ditfa app-server` over JSON-RPC/stdio, with streaming
  agent messages, reasoning summaries, and live plan tracking.
- Command execution cards with streamed output, exit status, and duration.
- File change cards that open in VS Code's native diff editor, reconstructing the
  pre- or post-patch document from the unified diff.
- Inline approvals for command execution, file changes, permission escalation, and
  agent questions.
- Provider and model pickers sourced from `config.toml` and `model/list`, with
  free-text entry for catalogs the server cannot enumerate.
- Ditfa account support: browser sign-in, device-code sign-in, API key, sign-out,
  and a plan/rate-limit/usage report.
- Approval-mode picker covering read-only, workspace-write, and full-access
  sandboxes, with explicit confirmation before disabling the sandbox.
- Thread history: resume any previous thread scoped to the current workspace.
- `@`-mention file attachment backed by the server's fuzzy file search.
- Editor integration: add selection to chat, explain selection, review uncommitted
  changes, open ditfa in a terminal.
- Status-bar item showing connection, active model, and subscription usage.
- Binary resolution across setting, bundled binary, `PATH`, and workspace Cargo
  builds, with actionable guidance when none is found.
