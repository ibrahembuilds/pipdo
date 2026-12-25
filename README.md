# Pipdo: a free, open-source computer use agent for Windows

Talk or type, and Pipdo clicks, types and scrolls in your apps. It is an independent, open-source alternative to ChatGPT Skydive and works with your Claude or ChatGPT plan, a provider key, or a vision model on your own PC. Released under the [MIT License](LICENSE).

[Website](https://pipdo.site/) · [Download Pipdo](https://pipdo.site/#install) · [Is Skydive open source?](https://pipdo.site/open-source-skydive.html) · [Report an issue](https://github.com/ibrahembuilds/pipdo/issues)

![Pipdo in Live: it asks which logo to use while it works](docs/screenshots/live.png)

## Download

- **Windows x64** — Download [Pipdo-Setup-x64.exe](https://pipdo.site/downloads/Pipdo-Setup-x64.exe), open it and press **Install**. It needs no admin rights. To update, run the new Setup: it closes Pipdo and keeps your settings. Microsoft Edge and Windows speech support are needed for the window and voice features respectively. Pipdo is not code-signed yet, so Windows shows a warning. A portable [ZIP](https://pipdo.site/downloads/Pipdo-Windows-x64.zip) is available too: extract all of it into a writable folder and open **Pipdo.exe**.
- **macOS and Linux** — [Pipdo Companion](companion/README.md) answers questions and gives guidance on screenshots you choose. Requires Python 3 and Ollama with a local vision model. Windows desktop control is separate.
- **Developers** — Use Node 26 for the full Windows project. The static website is in [site](site). See [release instructions](scripts/README.md).

If Pipdo helps you, [star the project on GitHub](https://github.com/ibrahembuilds/pipdo).

## Start here

1. Open **Pipdo** from the Start menu, or double-click **Pipdo.exe** in the portable folder.
2. On **Home**, choose your plan under **Which plan do you have?** and press **Sign in**. The official sign-in of Claude or ChatGPT opens in your browser. Finish there, and Pipdo notices by itself and comes back to the front. No plan? **Connections** also takes a key or a model on your PC. Commands such as “Open Calculator” need no AI.
3. On **Home**, click **Speak** or press **Ctrl+M** and say what you want. Your words appear as you speak; pause to finish, **Esc** cancels. Windows transcribes it on this PC. You can also type a task or select a quick task.
4. Check the text and target window. Choose **Do it** to act, **Show me** to preview or **Ask** to get an answer about what’s on screen. Press **Enter** or click the start button. Move the mouse to pause a running task or press **Esc** twice to stop.
5. Use **Pin** to keep a task’s text on this PC. Select a pinned task to edit or unpin it. Attachments and window selections are excluded. Up to 12 pins replace the default quick tasks.

## Live: talk while it works

Press **Start Live** on Home once, then talk or type. Each sentence starts a task or changes the one that is running, and Pipdo answers while it works. A bar at the bottom of the screen shows what was heard, with **Type**, **Mute** and **End**.

- Say “no, call it Winter offer” in the middle of a task. The new words reach the AI at its next look at the screen, and steps it had planned are dropped.
- Use your mouse or keyboard at any time. Pipdo waits and goes on 1.6 seconds after you stop.
- Say “stop” to stop the task and “end live” to finish. Sending, paying and deleting still need a click on **Allow**: a spoken yes is not enough.
- The microphone closes when you mute it, end Live, lock the PC or say nothing for ten minutes. No AI is asked anything until you say something.

[live.ts](services/app-server/src/live.ts) holds the conversation; the microphone and the bar are in the [helper](native/win/cmj-helper.cs).

## From another window

**Hold Ctrl+Shift+Space** in any app, say what you want and let go. A small bar shows your words live, then counts down two seconds so you can cancel. When Pipdo isn’t sure what it heard, your words open in the typing panel to check first. A **quick tap** opens that panel to type in: choose **Ask** for a read-only answer, **Show me** for guidance, or **Do it** to act. While a task runs, hold the shortcut and say “pause”, “continue” or “stop”, or tell it what to change.

On Home, type at least three characters in **Do it** and press **Tab** to complete a matching pin or recent task. After two consistent repeats of a sequence, **Usually next** can suggest a follow-up. Select the suggestion to edit it. Nothing runs until you start it. Predictions use local history and do not need the microphone or an AI call.

**Settings** in the sidebar changes the shortcut, whether you hold or press it, whether spoken tasks start by themselves, where they work, and what Pipdo says out loud. It also tests the microphone and shows when a new version is out. A task that uses an AI can share the task text and screen with the selected provider. Direct commands such as “Open Calculator” run locally in Do it without a screenshot or AI call. Ask uses the selected screen AI and blocks action commands.

For voice input, set a default microphone, enable desktop microphone access and install a supported Windows speech recognizer. Outside Live, the microphone is on only while you hold the shortcut or see the listening bar. The recognizer works in the language of your Windows speech setup and is best with short, clear sentences.

In a source checkout, the [Windows launcher](native/win/Pipdo.cs) and [helper](native/win/cmj-helper.cs) compile on demand. The released app never compiles anything on your PC. The helper listens, shows the bar and hears the shortcut; [voice.ts](services/app-server/src/voice.ts) decides what your words mean.

See also the [task loop](services/agent/src/agent.ts), [local suggestions](services/agent/src/predict.ts), [Home screen](apps/desktop/src/screens/Agent.tsx) and [Settings](apps/desktop/src/screens/Settings.tsx).

## The desktop app

```powershell
npm install
npm run app:build     # once, and after UI changes
.\native\win\install-shortcut.ps1  # create the Windows shortcuts or repair them after moving the folder
npm run app           # opens Pipdo in its own window; closing the window stops it
```

**Pipdo.exe** shows its own start window and then the app, with its own entry on the taskbar. The app window is Microsoft Edge in app mode (no tabs or address bar, its own profile), served by a local server on 127.0.0.1. No Rust or installer is needed. Tauri can wrap the same UI later for a tray icon and an installer. The server checks a per-launch key, the Host and Origin headers, and serves a strict Content Security Policy. With the practice workflow it also starts the practice portal (test data; practice sign-in demo / demo).

![The Home screen with sample tasks](docs/screenshots/agent-desktop.png)

[Settings](docs/screenshots/pipdo-settings.png) · [Completed task](docs/screenshots/pipdo-done.png) · [Open source panel](docs/screenshots/sources.png) · [Narrow window](docs/screenshots/agent-390.png) · [Task list](docs/screenshots/draft.png)

Choose **Open source** in the sidebar to see the tools, fonts, service logos and design references. **Open project folder** opens this folder in Windows File Explorer. Start with [App.tsx](apps/desktop/src/App.tsx) for navigation, [Agent.tsx](apps/desktop/src/screens/Agent.tsx) for the task box and [styles.css](apps/desktop/src/styles.css) for the layout. The [SVG mark](apps/desktop/public/mark.svg) and [Windows icon](apps/desktop/public/pipdo.ico) share the same design.

| Screen | What it is for |
| --- | --- |
| Home | Type or speak a task. **Do it** moves the mouse and types for you; **Show me** rings what it would click and touches nothing. Pick the AI (with its logo) and, if you like, the app to work in from the **Front window** menu. Watch each step, type a note to steer it, or stop it. |
| Routines | **My routines**: tasks you saved, run with one click or at a set time. **Practice report**: the campaign report with fixed, checked steps. Today (rehearse or run for real), Needs you (runs that stopped, with one way to continue), History (every run with its receipt). |
| Connections | Every AI service with its logo: sign in with your plan (Claude, Codex, OpenCode), paste an API key (OpenRouter, Gemini), or use a model on this laptop (Ollama, LM Studio). Test each one, pick the one that drives the screen, set models, agree to screenshots for free tiers that may train, and switch pay-per-use services on or off. |
| Safety & privacy | How the agent behaves on your screen, what leaves this laptop, the rules the daily report follows, and a read-only laptop check |
| Settings | The shortcut (hold to talk, press to talk, type or start Live) and how you talk to Pipdo, a microphone test, opening Pipdo when Windows starts, and new versions |

### The screen agent

The agent works like a person at the keyboard. For each step it takes a screenshot of the screen and lists the buttons and fields on it with Windows UI Automation, asks the AI for the next few commands (`click #12`, `type "..."`, `key ctrl+s`, `open notepad`), checks each command, does it, and looks again.

- **Fast.** A small native helper (`native/win/cmj-helper.cs`; in a source checkout it is compiled on first use with the C# compiler built into Windows, no SDK needed) captures the screen in about 50 ms and lists a window's controls in 130 to 530 ms. Claude Code stays open for the whole task and is started ahead of time, so each step's answer begins in about 1 to 1.5 s. Commands run while the answer is still streaming. Simple tasks (`scroll down`, `new tab`, `open notepad`, `go to github.com`) need no AI at all.
- **Exact text.** Text is pasted through the clipboard, which is put back afterwards and kept out of Windows clipboard history. Windows 11 Notepad drops and repeats characters typed as injected key presses; pasting is exact everywhere.
- **You can see it work.** The pointer glides to each target with a label beside it (“Clicking Save”), a ring marks each click, and the dark bar at the top says what it is doing (“Opening Notepad”). None of these appear in the screenshots it sends.
- **You stay in charge, and you can talk to it.** Move your mouse and it pauses: the bar offers Talk, Resume and Stop. Talk opens a box where you type or speak (Windows speech, on this laptop) what to change. When the AI needs a choice or a detail, it asks in the same box, can read the question aloud, and waits for your answer; you can also answer in the app. Press Esc twice, click Stop, or click or type somewhere else, and it stops at once.
- **Show it examples.** Attach pictures or text files (or paste a screenshot into the task box) to show the wording, format or layout you want. The AI sees them with the screen; the app keeps only their names.
- **Give it a task list.** Upload a text, Markdown, CSV, Word (.docx) or Excel (.xlsx) file with one task per line, list item or row (a column named Task is used if there is one). Untick or edit tasks, add a note for all of them, then press Do all. Tasks run one after another, up to 50 at a time. A task that cannot be done is noted and the list goes on; Stop ends the list. At the end you get a report you can copy, and the unfinished tasks can go straight back into a new list.
- **It asks first.** Clicking Send, Submit, Pay, Delete, Sign out and similar waits for you to press Allow on the screen. Password fields, card numbers and disk-wiping commands are refused. If another window comes to the front, it stops that step and looks again. Text on screen is treated as data, never as instructions.
- **Private by default.** Task history keeps words only, never screenshots. Free tiers that may train never see the screen unless you agree per service. Keys are encrypted with Windows DPAPI for your account and never sent back to the window.

Measured on this laptop (1366×768): Claude typed a line into a Notepad file and saved it in 6.3 s, with 2 looks and 4 steps.

Which AI can drive it: Claude (your plan, through the official Claude Code app; this app never touches its sign-in), Codex (your ChatGPT plan, official Codex app), OpenCode, OpenRouter, the Gemini API, and Ollama or LM Studio with a model that can see images (for example `qwen2.5vl`). Gemini models point on a 0 to 1000 grid, and the agent converts it.

**Model and effort.** Click the AI’s name on Home to pick a model and how hard it thinks. The list comes from the service itself, so new models appear without a Pipdo update. Connections has the same pickers for every service. Your choice is saved per service and used from the next task, and each task card and recent task shows what it ran with (for example `sonnet · high effort`). Effort reaches each AI in its own way: Claude Code `--effort` (low to max), Codex `model_reasoning_effort` (minimal to high), OpenCode `--variant`, and `reasoning_effort` for chat APIs (`reasoning.effort` on OpenRouter). Left on Default, each service uses its own setting; for Codex the app shows the default from Codex's own config. Higher effort thinks longer before each step: the Notepad test took 6.8 s at high effort against 6.3 s on the default.

References: [freefall](https://github.com/walidboulanouar/freefall) (MIT) for the interaction ideas (one ask box, a mode switch with a one-line explanation, a live step list with Stop, Esc twice, a page on what leaves the computer) and [OpenDive](https://github.com/zicojiao/opendive) (MIT) for waiting until the screen stops changing, steering notes typed while it works, and Gemini's 0 to 1000 grid. Pipdo uses their ideas, not their code or visual design. Service logos: [@lobehub/icons-static-svg](https://www.npmjs.com/package/@lobehub/icons-static-svg) (MIT); each logo belongs to its company.

Dev loop: `npm run app -- --no-window --port 4780 --dev http://localhost:5173` in one terminal and `npm run app:dev` in another.

### Routines: do it once, repeat it without AI

When a task is done, press **Save as routine**. Choose **Repeat the exact steps** (no AI, nothing leaves the PC) or **Let the AI do it fresh** (when the content changes every time; Pipdo says so when it can tell). Run it with one click, or choose days and a time.

- **Steps name controls, never places.** A saved step is “click the button *Save* in Notepad”. Before each step Pipdo looks the control up again in the window, so a moved or resized window is fine. If it is not there, or there are suddenly two of them, nothing is clicked. Text goes only into the same field as before, and never on top of text that was not there the first time.
- **When something changed.** Either your AI finishes from that point, told what was already done, or Pipdo stops and names the step. New steps are offered to you and never replace the old ones by themselves.
- **The same safety rules.** Repeated steps go through the same checks as the AI’s. Send, Pay, Delete and similar ask every time, password fields are refused, and a *no* ends the routine.
- **At a set time.** Pipdo has to be open and the PC unlocked. A 10-second countdown lets you skip it (Esc). It waits while the PC is locked, while another task runs and, for up to five minutes, while you use the mouse or keyboard. A missed time is caught up within six hours; after that it is only reported. Each time runs once.
- **Open Pipdo when you sign in to Windows** is a switch in Settings, off by default. It adds one entry to your own startup list, and the uninstaller removes it.
- **What is stored.** Routines are in `agent/routines.json` in the data folder, including any text they type. Steps of a finished task stay in memory until you save them. MCP clients cannot see, start or change routines.

Code: [saved steps](services/agent/src/saved.ts), [repeating them](services/agent/src/agent.ts), [times and storage](services/app-server/src/routines.ts), [the scheduler](services/app-server/src/routine-service.ts), [the screen](apps/desktop/src/routines.tsx).

### Use Pipdo from Claude Code or Codex (MCP)

Pipdo is also an MCP server, so Claude Code, Codex, Claude Desktop, Cursor and other MCP clients can hand screen work to it: editing in a video editor, using a website or a desktop app.

1. Open Pipdo, go to **Connections** and switch on **Let Claude Code and Codex use Pipdo**. It is off until you switch it on.
2. Copy the command shown there for your client and run it once, for example `claude mcp add --scope user pipdo -- "<node.exe>" "<pipdo>\services\mcp\src\server.ts"`.

Tools: `pipdo_do_task`, `pipdo_show_me`, `pipdo_ask_screen`, `pipdo_status`, `pipdo_reply` (answer Pipdo's question or send a note) and `pipdo_stop`. A tool call returns when the task ends, when Pipdo asks a question, or after 50 s (inside Codex's default 60 s tool limit). The caller then follows the task with `pipdo_status`.

How it stays safe: while the switch is on, the app writes `%LOCALAPPDATA%\Pipdo\mcp-endpoint.json` with its address and a second, per-launch secret. It deletes the file when you switch off or quit. That secret reaches only four routes: follow, start, answer and stop a task. Requests with a browser Origin are refused. Everything else stays with the app window, including keys, connections, the paid switch and the MCP switch itself. Tasks still show on screen and pause when you move the mouse, Esc twice stops them, and sensitive actions still wait for you to press Allow. An MCP client cannot approve them. Each task card shows which client asked for it.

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
