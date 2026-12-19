# Pipdo

A Windows assistant for tasks you can type or say. Released under the [MIT License](LICENSE).

[Website](https://pipdo.site/) · [Download Pipdo](https://github.com/ibrahembuilds/pipdo/releases/latest) · [Report an issue](https://github.com/ibrahembuilds/pipdo/issues)

## Download

- **Windows x64** — Extract the full ZIP into a writable folder and open **Pipdo.exe**. Microsoft Edge and Windows speech support are needed for the window and voice features respectively. The portable release includes Node. The first build is unsigned.
- **macOS and Linux** — [Pipdo Companion](companion/README.md) answers questions and gives guidance on screenshots you choose. Requires Python 3 and Ollama with a local vision model. Windows desktop control is separate.
- **Developers** — Use Node 26 for the full Windows project. The static website is in [site](site). See [release instructions](scripts/README.md).

If Pipdo helps you, [star the project on GitHub](https://github.com/ibrahembuilds/pipdo).

## Start here

1. Double-click **Pipdo.exe**. If you installed the optional desktop shortcut, press **Ctrl+Alt+P** to launch or restore it.
2. On **Home**, click **Speak** or press **Ctrl+M**. Wait for **Listening**, say one phrase such as “Open Calculator” and pause. Windows transcribes it locally. **Esc** cancels listening. You can also type a task or select a quick task.
3. Check the text and target window. Choose **Do it** to act, **Show me** to preview or **Ask** to get an answer about what’s on screen. Press **Enter** or click the start button. Move the mouse to pause a running task or press **Esc** twice to stop.
4. Use **Pin** to keep a task’s text on this PC. Select a pinned task to edit or unpin it. Attachments and window selections are excluded. Up to 12 pins replace the default quick tasks.

## From another window

With Pipdo running and idle, press **Ctrl+Shift+Space** to open a quick task. Type or use **Ctrl+M**. Choose **Ask** for a read-only answer, **Show me** for guidance, or **Do it** to act. **Enter** in this panel runs **Do it**. **Esc** cancels. The shortcut hint appears on Home when Windows grants the shortcut. The panel uses the default AI from Connections. Under **Home → Settings → Quick panel shortcut**, choose Ctrl+Shift or Ctrl+Alt and a key, then save. You can also select Off.

On Home, type at least three characters in **Do it** and press **Tab** to complete a matching pin or recent task. After two consistent repeats of a sequence, **Usually next** can suggest a follow-up. Select the suggestion to edit it. Nothing runs until you start it. Predictions use local history and do not need the microphone or an AI call.

**Settings** under the task box includes model, effort and spoken questions. To change direction during a task, move the mouse, choose **Talk** on the floating bar, then **Speak** or type your instruction. A task that uses an AI can share the task text and screen with the selected provider. Direct commands such as “Open Calculator” run locally in Do it without a screenshot or AI call. Ask uses the selected screen AI and blocks action commands.

For voice input, set a default microphone, enable desktop microphone access and install a supported Windows speech recognizer. On Home, the microphone activates on request for one phrase and stops after recognition, cancellation, losing focus or a timeout.

The [Windows launcher and speech recognizer](native/win/Pipdo.cs) compile on demand. The [local server](services/app-server/src/desktop.ts) stops recognition when you cancel.

The quick panel is implemented in [the Windows helper](native/win/cmj-helper.cs). See the [task loop](services/agent/src/agent.ts), [local suggestions](services/agent/src/predict.ts) and [Home screen](apps/desktop/src/screens/Agent.tsx).

## The desktop app

```powershell
npm install
npm run app:build     # once, and after UI changes
.\native\win\install-shortcut.ps1  # create the Windows shortcuts or repair them after moving the folder
npm run app           # opens Pipdo in its own window; closing the window stops it
```

The window is Microsoft Edge in app mode (no tabs or address bar, its own profile), served by a local server on 127.0.0.1. No Rust or installer is needed. Tauri can wrap the same UI later for a tray icon and an installer. The server checks a per-launch key, the Host and Origin headers, and serves a strict Content Security Policy. With the practice workflow it also starts the practice portal (test data; practice sign-in demo / demo).

![The Home screen with sample tasks](docs/screenshots/agent-desktop.png)

[Settings](docs/screenshots/pipdo-settings.png) · [Completed task](docs/screenshots/pipdo-done.png) · [Open source panel](docs/screenshots/sources.png) · [Narrow window](docs/screenshots/agent-390.png) · [Task list](docs/screenshots/draft.png)

Choose **Open source** in the sidebar to see the tools, fonts, service logos and design references. **Open project folder** opens this folder in Windows File Explorer. Start with [App.tsx](apps/desktop/src/App.tsx) for navigation, [Agent.tsx](apps/desktop/src/screens/Agent.tsx) for the task box and [styles.css](apps/desktop/src/styles.css) for the layout. The [SVG mark](apps/desktop/public/mark.svg) and [Windows icon](apps/desktop/public/pipdo.ico) share the same design.

| Screen | What it is for |
| --- | --- |
| Home | Type or speak a task. **Do it** moves the mouse and types for you; **Show me** rings what it would click and touches nothing. Pick the AI (with its logo) and, if you like, the app to work in from the **Front window** menu. Watch each step, type a note to steer it, or stop it. |
| Routines | Saved jobs with fixed, checked steps (the campaign report). Tabs: Today (rehearse or run for real), Needs you (runs that stopped, with one way to continue), History (every run with its receipt). |
| Connections | Every AI service with its logo: sign in with your plan (Claude, Codex, OpenCode), paste an API key (OpenRouter, Gemini), or use a model on this laptop (Ollama, LM Studio). Test each one, pick the one that drives the screen, set models, agree to screenshots for free tiers that may train, and switch pay-per-use services on or off. |
| Safety & privacy | How the agent behaves on your screen, what leaves this laptop, the rules every routine follows, and a read-only laptop check |

### The screen agent

The agent works like a person at the keyboard. For each step it takes a screenshot of the screen and lists the buttons and fields on it with Windows UI Automation, asks the AI for the next few commands (`click #12`, `type "..."`, `key ctrl+s`, `open notepad`), checks each command, does it, and looks again.

- **Fast.** A small native helper (`native/win/cmj-helper.cs`, compiled on first use with the C# compiler built into Windows, no SDK needed) captures the screen in about 50 ms and lists a window's controls in 130 to 530 ms. Claude Code stays open for the whole task and is started ahead of time, so each step's answer begins in about 1 to 1.5 s. Commands run while the answer is still streaming. Simple tasks (`scroll down`, `new tab`, `open notepad`, `go to github.com`) need no AI at all.
- **Exact text.** Text is pasted through the clipboard, which is put back afterwards and kept out of Windows clipboard history. Windows 11 Notepad drops and repeats characters typed as injected key presses; pasting is exact everywhere.
- **You can see it work.** The pointer glides to each target with a label beside it (“Clicking Save”), a ring marks each click, and the dark bar at the top says what it is doing (“Opening Notepad”). None of these appear in the screenshots it sends.
- **You stay in charge, and you can talk to it.** Move your mouse and it pauses: the bar offers Talk, Resume and Stop. Talk opens a box where you type or speak (Windows speech, on this laptop) what to change. When the AI needs a choice or a detail, it asks in the same box, can read the question aloud, and waits for your answer; you can also answer in the app. Press Esc twice, click Stop, or click or type somewhere else, and it stops at once.
- **Show it examples.** Attach pictures or text files (or paste a screenshot into the task box) to show the wording, format or layout you want. The AI sees them with the screen; the app keeps only their names.
- **Give it a task list.** Upload a text, Markdown, CSV, Word (.docx) or Excel (.xlsx) file with one task per line, list item or row (a column named Task is used if there is one). Untick or edit tasks, add a note for all of them, then press Do all. Tasks run one after another, up to 50 at a time. A task that cannot be done is noted and the list goes on; Stop ends the list. At the end you get a report you can copy, and the unfinished tasks can go straight back into a new list.
- **It asks first.** Clicking Send, Submit, Pay, Delete, Sign out and similar waits for you to press Allow on the screen. Password fields, card numbers and disk-wiping commands are refused. If another window comes to the front, it stops that step and looks again. Text on screen is treated as data, never as instructions.
- **Private by default.** Task history keeps words only, never screenshots. Free tiers that may train never see the screen unless you agree per service. Keys are encrypted with Windows DPAPI for your account and never sent back to the window.

Measured on this laptop (1366×768): Claude typed a line into a Notepad file and saved it in 6.3 s, with 2 looks and 4 steps.

Which AI can drive it: Claude (your plan, through the official Claude Code app; this app never touches its sign-in), Codex (your ChatGPT plan, official Codex app), OpenCode, OpenRouter, the Gemini API, and Ollama or LM Studio with a model that can see images (for example `qwen2.5vl`). Gemini models point on a 0 to 1000 grid, and the agent converts it.

**Model and effort.** Open **Settings** near the AI picker for Model and Effort. Connections has the same pickers for every service. Your choice is saved per service and used from the next task, and each task card and recent task shows what it ran with (for example `sonnet · high effort`). Effort reaches each AI in its own way: Claude Code `--effort` (low to max), Codex `model_reasoning_effort` (minimal to high), OpenCode `--variant`, and `reasoning_effort` for chat APIs (`reasoning.effort` on OpenRouter). Left on Default, each service uses its own setting; for Codex the app shows the default from Codex's own config. Higher effort thinks longer before each step: the Notepad test took 6.8 s at high effort against 6.3 s on the default.

References: [freefall](https://github.com/walidboulanouar/freefall) (MIT) for the interaction ideas (one ask box, a mode switch with a one-line explanation, a live step list with Stop, Esc twice, a page on what leaves the computer) and [OpenDive](https://github.com/zicojiao/opendive) (MIT) for waiting until the screen stops changing, steering notes typed while it works, and Gemini's 0 to 1000 grid. Pipdo uses their ideas, not their code or visual design. Service logos: [@lobehub/icons-static-svg](https://www.npmjs.com/package/@lobehub/icons-static-svg) (MIT); each logo belongs to its company.

Dev loop: `npm run app -- --no-window --port 4780 --dev http://localhost:5173` in one terminal and `npm run app:dev` in another.

## What works today: Model Hub + Council

Requires Node 24 or newer (it runs TypeScript directly; there's no build step).

```powershell
npm install                       # dev tools only (TypeScript for type checking)
npm run hub -- status             # which AIs work on this laptop and which the policy allows
npm run hub -- ask claude "Summarise this in one line: ..."
npm run hub -- council --file question.md --context brief.md
npm run hub -- usage              # today's calls and tokens per provider
npm test                          # unit tests (no real AI calls)
npm run typecheck
```

To change providers, seats or policy, copy `config/models.example.json` to `config/models.json` and edit it. Keys are never written to the config. It only names the environment variable that holds each key (`OPENROUTER_API_KEY`, `GEMINI_API_KEY`).

| Provider id | Route | Billing |
| --- | --- | --- |
| `claude` | Official Claude Code CLI, your subscription | subscription (daily cap) |
| `codex` | Official Codex CLI, your ChatGPT plan | subscription (daily cap) |
| `opencode-free`, `gemma-free` | OpenCode CLI, free models | free, may train: test data only |
| `openrouter`, `gemini` | Direct OpenAI-compatible API | per token, off by default |
| `ollama`, `lmstudio` | Local server on this laptop | local, nothing leaves the device |

A council run writes `report.md` (final answer, peer ranking, disagreement, reviews, every answer) and `transcript.json` to its output folder. `hub rechair <folder> --chairman codex` re-runs only the final synthesis.

## What works today: the daily-report vertical slice (no AI calls)

```powershell
npm run cmj -- portal                                                 # fixture portal (test data; sign-in demo / demo)
npm run cmj -- signin workflows/campaign-daily.fixture.json           # you sign in yourself in the workflow's own Edge window
npm run cmj -- run workflows/campaign-daily.fixture.json              # yesterday, in the workflow's time zone
npm run cmj -- run workflows/campaign-daily.fixture.json --rehearsal  # same steps, separate folder, never counts as the real run
npm run cmj -- inbox workflows/campaign-daily.fixture.json            # Needs You: reason + what to do next
npm run cmj -- run workflows/campaign-daily.fixture.json --redo export  # redo named steps only
```

The steps are export (Playwright through your installed Edge) → verify (report contract, exact decimals, on-screen total reconciled) → summary `.txt` → client draft (never sent) → open in Notepad and read back through UI Automation → receipt. Every step is checkpointed in SQLite. A verified date is never run twice, and a crash resumes without downloading again. Outputs land in `output/<workspace>/`.

The `npm test` suite includes integration checks. The app server tests include a real run through its API. One test opens and closes a Notepad tab. Set `CMJ_SKIP_DESKTOP=1` to skip it. `npm run test:fast` runs the unit tests only.
