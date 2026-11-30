# T3 Edge Panel

Open the Coding profile in Vardek and tap T3 Panel. Choose a thread, tap Dictate reply, then Stop & review. Edit with the touchscreen keyboard and tap Send reply. A busy thread offers Queue reply. To end the current run, tap **Stop agent** beside Type reply, then **Stop agent** again in the confirmation. The panel stops only the run you confirmed. Queued replies stay paused until you tap **Resume queue**. Subagents are read-only here, except that you can answer their approvals and stop one that is running. Full workspace opens that environment’s T3 web client inside the EDGE panel.

## Queued replies

A busy thread lists its queued replies above Dictate reply, including ones queued from T3 or by an agent. They also appear in the conversation, marked Queued, not sent. Tap **Queued replies** to page through them. **Remove from queue** asks for a second tap before T3 cancels the reply. **Edit** opens the reply on the review screen, where the keyboard and dictation work as usual. **Save queued reply** updates the same queued message, so it is never sent twice. **Discard changes** leaves the queued reply as it was. Your thread draft stays untouched while you edit.

If the reply starts before you save, the panel says so. When the thread has no draft, your edit becomes the draft. Otherwise it is discarded, as in T3. A guest’s reply can be removed but not rewritten. Replies with composer context or other special content are edited in Full workspace. An unsaved edit is kept until the panel closes.

After Stop, the queue is paused and the Queued replies entry says **Queue paused**. Nothing starts until you tap **Resume queue** in the queued reply view. T3 then sends the queued replies in order. If T3 can’t resume yet, for example after a usage limit, the panel shows its reason.

**Send now** sends one queued reply ahead of the queue, as in T3. While the agent is working on a run that accepts steering, the reply goes into the current turn. A queued slash command moves to the front of the queue instead. When no run is active, Send now starts a turn with that reply and resumes the rest of the queue after it. Send now asks for a second tap, and it’s bound to the run you saw. If that run ended or another one started, the panel asks you to review the queue. Send now isn’t offered for a run that can’t be steered, or for a reply that starts a fresh session. When two or more replies are queued on a writable thread, **↑** and **↓** reorder the selected reply up or down in the queue.

## Usage limits

The live panel shows the lowest remaining quota for Codex, Claude, and Gemini. Tap the strip to see each reported window and its reset time in your local time zone. The readings follow the selected thread’s host. With no thread selected, they show this Mac. The details view names the host.

On this Mac, Codex and Claude use their installed CLIs’ read-only usage reports. Gemini uses the running Antigravity daemon’s Gemini allowances. Each provider refreshes independently about every five minutes while the dashboard is visible, and again when a reported window resets. If a CLI has no reading, the MacBook’s paired T3 server at 127.0.0.1:3773 fills the gap.

For another host, Codex and Claude come from the limits its T3 server reports for its own accounts. The panel keeps these in memory only and updates them as T3 sends changes. A spend budget or credit cap appears in the details view but doesn’t set the lowest figure. If a host is offline or has no current reading for a provider, the panel shows this Mac’s reading and says so in the details view. T3 doesn’t report Antigravity limits, so Gemini always uses this Mac. If the host needs usage access for a provider, the strip shows a dash, and the details view asks you to allow it in T3 on that host. A dash means there is no current reading.

## Settle and snooze

When you're done with a thread, tap **Settle** beside its title, then **Settle thread**. To hide it for a while, choose a time under **Snooze**: In 1 hour, In 3 hours, This evening, Tomorrow, Next week or Indefinitely. Settled and snoozed threads leave Working and Needs input. They're listed under **Snoozed** and **Settled** at the end of All threads. Tap a heading to show or hide its threads. Subagents stay with their parent. The open thread stays open and listed when you settle or snooze it.

A snoozed thread returns at its wake time. It returns sooner if it asks for approval, asks a new question, or fails. Sending a message brings back a settled or snoozed thread, as in T3. To bring one back yourself, tap its **Settled** or **Snoozed** chip, then **Un-settle thread** or **Wake thread**. T3 won't settle a thread that is still running or waiting on an approval. It won't snooze one with a pending approval. The panel shows T3's reason. Subagents can't be settled or snoozed here.

## Thread organization and lifecycle

For any online top-level thread, tap **⋯** beside **Settle** in its title card to open **Thread actions**:

- **Pin thread** / **Unpin thread** keeps a thread at the top of **All threads** and **Working** under **Pinned** (ordered by T3's pin order, with subagent families attached to their pinned parent) and marks its row with a pin icon.
- **Rename thread** opens the touchscreen keyboard to edit the title; **Regenerate title** asks T3 to generate a new title from the conversation.
- **Mark unread** marks the latest completed run unseen so the row shows **Done** until you open it again.
- **Fork thread** branches a new thread from the latest stable point and opens it immediately.
- **Files & Git** opens the full-screen read-only project file explorer and Git working-tree tools for the thread (even on non-Git projects).
- **Find in thread** opens a compact inline find bar below the title card (`orchestration.searchThread`, falling back to local transcript matching on older servers) with **Prev (`‹`)** / **Next (`›`)** controls that jump across paginated history and highlight the matched message.
- **Archive thread** asks for a second tap to confirm, then moves the thread off the active list into the **Archived** shelf at the end of **All threads**. Expanding **Archived** loads archived top-level threads on demand; tap one to confirm **Unarchive thread** and jump back into it.
- **Checkpoints & rollback** (shown with its ready count when the thread has captured checkpoints) lists rollbackable turns newest-first with prompt previews and file diffstats. Selecting a checkpoint opens a two-tap confirmation where you choose **Restore files & conversation** or **Conversation only**; rollback stays disabled while a run is active.

In the thread rail, opening the search filter and entering 2+ characters runs server-side full-text search (`orchestration.searchThreads`) across online paired hosts, showing inline message-snippet matches and a **Message matches** section (including older settled threads) that jumps straight to the matched message on tap. When a host holds older settled threads beyond the initial shell snapshot, expanding **Settled** in **All threads** shows **Load older settled threads** (`orchestration.getOlderSettledThreads`) to page them in on demand.

Read-only subagents and offline threads hide these actions.

## Subagents

When a subagent asks for approval, its parent thread shows **Needs input**, and the request appears under **Pending approvals** in the parent, marked **Approval from** and the subagent’s name. Allow or deny it there, or in the subagent’s own view. Either way the decision goes to the subagent, as in T3. Subagents that run inside the provider, such as Claude’s Task agents, ask on their parent’s own thread. A subagent’s view stays read-only otherwise.

A running subagent shows **Stop agent** beside its title. Tap it, then **Stop** in the confirmation. Only that agent stops; its parent keeps working. A workflow shows **Stop workflow**, which stops every running agent in it. Stop appears only for agents T3 can stop on their own.
## Usage limit stops and run errors

When a run stops on a provider usage limit, the thread shows **Limited** in the list, and a card under the conversation says when the limit resets. **Resume at reset** has T3 continue the run once the limit resets; **Cancel auto-resume** undoes it. Once the reset has passed, the button reads **Resume now**. **Snooze until reset** moves the thread to Snoozed until then. **Wake now** on the card, or **Wake thread** under Settle, brings it back and keeps auto-resume as it was. T3 won't change recovery for a settled thread or while a request is pending. For a ChatGPT plan limit, the card also offers **Manage usage**, or **Copy request for admin** for a workspace limit. Subagents show the card without these actions.

When a run fails for another reason, the list shows **Failed** until you open the thread, and a one-line notice under the conversation gives T3's error. Tap **Show full error** to read all of it, or the close button to hide it until the panel closes.

## Live thread settings

The thread title card and the review screen’s side pane show the thread’s active model, non-default model options, **Plan** mode pill, and permission level. Tap the model strip on any online writable thread to switch provider, model, model options (such as reasoning effort or fast mode), **Default** / **Plan** interaction mode (when supported by the provider), and runtime permissions (**Approval required**, **Auto-accept edits**, **Auto**, or **Full access**, filtered by the host’s checkout limits). Only changed settings are dispatched to T3. Read-only subagents and offline threads show their settings without editing controls.

## Prompt suggestions and commands

When T3 suggests a follow-up prompt for an idle, writable thread, a **Suggested follow-up** bar appears below the conversation. Tap **Use suggestion** (or the suggestion text) to load it into the Review draft where you can edit, dictate more, or tap **Send reply** with no risk of accidental sends. Tap **×** to dismiss that suggestion for the session. Suggestions stay hidden while a thread is busy, offline, read-only, waiting on input, or already has a draft.

On the **Review** screen (and in **New thread** once an environment and provider are selected), tap **Commands** (`/`) to open the live **Commands & skills** picker from the host’s provider and workspace catalog. Filter by **All**, **Commands**, or **Skills**, or use **Search** with the touch keyboard. Tapping a command inserts `/name ` and tapping a skill inserts `$name ` directly into the draft.

## Start a thread

Tap **New thread** in the thread rail. Choose an environment and project, then review the model, its options, permissions, and workspace. For Git projects, **New worktree** lets you choose a base ref. **Dictate** records with T3 voice and returns the transcript to the first message. **Keyboard** opens the touch keyboard.

Tap **Start thread** to create the thread and send the opening message together. **Keep draft** returns to the thread list. **Resume draft** restores the message and settings. **Draft actions** contains **Discard draft** and **Full workspace**, which opens the host’s T3 client for scratch setup, attachments and multi-model launches.

During dictation, the preview shows where speech will be inserted or which selection it will replace. If the connection drops after starting a thread, **Retry same launch** checks the original attempt. **Back to threads** lets you leave the receipt and return through **Check launch**.

The [spec and mocks](docs/design/new-thread.html) cover the native T3 flow and its EDGE counterpart.

## Build

Use Apple silicon, Xcode Command Line Tools, and a standalone arm64 Node 22.18.0 runtime. This panel was tested with T3 Code 0.1.13. From the repository root, run the following.

```sh
./tools/build-app.sh "$PWD/build/T3 Edge Panel.app"
node --test backend/tests/{activity,attachments,changes,checkpoints,command-output,composer-helpers,context-usage,creation,interrupt,limit-recovery,native-allowlist,plan,proposed-plan,pull-requests,questions,queued,regression,search,subagent-controls,subagents,thread-lifecycle,thread-settings,triage,unread,usage-limits,working-status,workspace-tools}.mjs
```

The build script looks for the pinned Node distribution under nvm, then on PATH. Set `PANEL_NODE_RUNTIME` to its `bin/node` for another install location. The build script signs the app locally. To install on another Mac, quit any old panel, copy the built app to /Applications, and add an Open action pointing to T3 Edge Panel.app in the Vardek Macro Pad. The bundled configure-vardek.py script targets the Coding profile and coding-apps macro pad from this setup.

## Pairing and voice

On the panel, tap Environments and enter a pairing link from the T3 host’s Sharing & access settings. Sessions are stored in the macOS Keychain. To unpair a host, tap **Remove** on its row and confirm; the panel closes its connection, removes it from the environment list, and deletes its saved session token from Keychain. The panel uses the native T3 server interface for thread lists, conversation history, replies, and approval decisions. The workspace view uses the web client supplied by that same host.

For an SSH-connected host, the optional ssh-routes.json file under ~/Library/Application Support/T3 Edge Panel/ contains a JSON array of objects with target, localPort, and remotePort. Configure the target in SSH and verify its host key before launching the panel. Pair the forwarded loopback address in the panel.

Dictation uses the MacBook’s paired T3 Code server at 127.0.0.1:3773 for replies to either host. On this installation it runs Parakeet Unified English 0.6B. The panel uses the same authenticated streaming and batch transcription endpoints as the T3 composer. It captures your selected input at its hardware rate and converts to 16 kHz mono Float32. A tap on Stop & review places the transcript in the selected thread’s draft. Tap Send reply when ready.

Microphone access is requested on the first recording if needed. The panel stores audio in memory during dictation. On a new Mac, pair the local T3 environment and install its chosen model in T3 Settings → Voice. Back to Vardek hides the panel. Before building, run `tools/create-signing-identity.sh` once, so macOS keeps the panel's microphone permission across rebuilds. It creates a local certificate and trusts it for code signing, which asks for your login password once. Without that trust, macOS ties microphone access to each build, and the build script warns about it. The build script prefers an Apple Development certificate if your keychain has one (Xcode → Settings → Accounts → Manage Certificates; your team needs access to Certificates, Identifiers & Profiles). Saved sessions are read by a small helper, `Contents/Helpers/T3PanelSessions`, built from `native/sessions/main.swift`. `native/build.sh` reuses its compiled code from `~/Library/Caches/local.t3panel.build` until that file changes. macOS therefore asks for your login password once per saved session the first time the helper runs (choose Always Allow), and not again after rebuilds. It asks again after a change to the helper, unless the app is signed with an Apple team. The helper serves only a panel signed with its own certificate. Builds signed with neither certificate are ad hoc and ask for microphone access after each rebuild.

## Touch and thread navigation

Swipe the list or conversation with one finger to scroll. Swipe wide code blocks and tables sideways. Tap the subagent count beside a parent thread to expand it. The count covers subagents that are still running; it drops as they finish. Finished subagents are marked **Finished** and collapse into a group under the parent; tap it to show them. A parent whose subagents have all finished shows the subagent icon without a count. Working and search show individual matching agents. While reading older replies, Latest returns to the newest message. Drafts appears when there are unsent replies in open threads. Tap a draft to resume editing. Long conversations open at the newest 48 events. Use Earlier messages and Newer messages to page through the full history, or Latest to return to the end.

Small animations show live work: a pulsing dot on a working thread’s status, an orbiting ring on a parent’s subagent count while its subagents work, a turning ring with T3’s background-work summary (for example, “Running a command”), three dots after the conversation while the agent works without streaming text, and a caret on streaming replies. With Reduce Motion on, these cues stay visible but don’t move.

While a thread works, its title card says what the agent is doing, in T3’s words, and for how long, for example “Thinking · 45s”, “Running npm · 1m 12s”, “Waiting on 2 subagents”, “Compacting context”, “Starting Codex” or “Stopping…”. The time counts from the start of the run, like T3’s “Working for” timer. In the thread list, a working thread says **Working** or **Setting up** with T3’s shorter duration, and the open thread’s row uses its title card’s phrase. A thread held by background work says **Waiting**, timed from the end of its run, beside T3’s summary of that work. An open subagent shows its own step and time. Long phrases end in an ellipsis. The time updates once a second while the panel is visible.

A green dot and **Done** mark a thread whose latest run finished after you last viewed it, in any T3 client. Opening a thread marks it read in T3, and new activity on the open thread is marked read as it arrives. Tap **Needs input** to see online threads that need a response. Tap **Projects** to select a project on a particular host. Reopening the panel restores the selected thread and filters. Pending approvals stay alongside the conversation. Open a request to inspect the command, target, and any option warnings before deciding (**Deny**, **Cancel**, **Allow once**, **Allow for session**, or **Always allow** as offered by T3); tap **Add note** to attach optional feedback using the inline field or touchscreen keyboard. Tap a tool run to see its original output. Opening a running command streams its output live, following the end until you scroll up within it; colours and progress-line rewrites appear as in a terminal. File changes show their added and removed line counts.

When T3 reports context window usage for the active thread, a compact ring meter beside the thread status shows the percentage used (or token count when no limit is reported), shifting from blue to amber at 75% and red at 90%. Tap it to inspect the full token breakdown (**Used / Max**, **Input**, **Cached**, **Output**, **Reasoning**, **Total processed**, and **Tool uses**). Threads with an active or recorded goal also show a **Goal** pill (**Running**, **Complete**, **Paused**, **Blocked**, or **Limited**); tap it to read the full objective, token budget, elapsed time, check count, and last check note.

When an agent asks you questions, they appear under **Agent questions** beside the conversation. Tap one to answer. Choose one option, or several where the question allows it. **Keyboard** types your own answer when the agent accepts one. A single choice moves to the next question. Check **Review**, then tap **Send answers**. Questions the agent can answer later also offer **Dismiss question**. Questions with content the panel can’t show faithfully, such as hidden control characters, open in Full workspace instead.

When the agent keeps a task list, **Tasks** beside the thread title shows how many steps are done and the current one. Tap it to see the whole checklist, as in T3’s thread details. It shows the newest run’s list, and stays after the run ends.

When the thread's turns have changed files, **Changes** beside the thread title shows how many files they changed and the lines they added and removed. Tap it to review the changes, read-only. The file list is on the left; tap a file to see its diff, with added and removed lines coloured and numbered. Swipe a diff sideways for long lines, or tap **Enable line wrapping**. **All turns** shows what the whole thread changed; **Select diff** also lists each turn that changed files, as in T3's review. Until you open it, the button adds up each turn's own counts, so a line changed in two turns counts twice; once All turns has loaded, it shows the net counts. Large files wait for **Load diff**, and binary files aren't shown. If T3 cut a very large diff short, the view says so. The view refreshes when a turn records new changes. Subagents' changes can be reviewed too.

Threads on a Git branch show an interactive branch button in the title header (marked **WT** for a worktree without exposing local paths); tap it to open **Workspace Tools** on the **Git** tab (or open **Files & Git** from **Thread actions (`⋯`)** on any online thread). **Files** lets you navigate project directories with breadcrumbs and inspect files read-only with line numbers, line wrapping, one-tap **Copy**, and binary/truncation notices (all filesystem paths stay on the backend). **Git** shows the live branch, upstream, ahead/behind counts, and working-tree changed files, with an optional touchscreen-keyboard commit message and two-tap confirmed **Pull**, **Commit**, **Push**, **Commit & Push**, and **Commit, Push & PR** actions (disabled on read-only subagents or while offline). Linked pull requests show a status pill in the thread list and a **PR** button beside the thread title; tap it to inspect PR metadata, switch across stacked PRs, view live CI checks (falling back to the last known status on older servers), toggle **Watch checks** / **Watch merge** / **Unwatch PR** on open PRs, and open checks, PRs or linked issues in your browser. Linked issues also appear beside the thread title.

When an agent in plan mode finishes a plan, it appears under **Proposed plan** beside the conversation. Tap it to read the whole plan; the section list on the left jumps to each heading. **Implement plan** asks for a second tap, then takes the thread out of plan mode and asks the agent to carry out the plan. T3’s own clients have no such button; the panel sends the plan as a message linked to it, which marks the plan implemented in T3. **Dictate feedback** or **Type feedback** sends an ordinary reply, and the thread stays in plan mode so the agent can revise the plan. To copy, download or save the plan to a file, use Full workspace. Plans that are very long or contain content the panel can’t show faithfully open in Full workspace instead.

Messages use a local Markdown renderer, with subtle timestamps, one-tap **Copy** on user and assistant messages, and a tinted card for user prompts. Attached files appear as compact chips with file sizes, and raster image attachments load lazily as thumbnails that open in a fullscreen touch lightbox on tap. Completed turns with two or more tool or thought rows collapse into a compact **Worked** summary (showing tool/thought counts and file diffstats) while keeping single items, active runs, and failed tools expanded. Copy on a fenced block copies its code to the Mac clipboard. Tapping a web link opens it in the default browser. Project icons and model labels come from each thread’s paired T3 host, with monograms for projects without artwork.

### EDGE touch after reopening

Back to Vardek detaches the existing WebKit view before hiding the panel. Reopening attaches the same view, preserving the page and refreshing the accessibility window the EDGE touch driver uses to route taps. This works with Vardek’s original driver and its existing macOS permissions. Display sleep, the lock screen or an EDGE reconnect can leave the same stale window while the panel stays open, so the driver rejects every tap ("Touch target activation could not be confirmed" in `~/Library/Logs/MacXeneonEdgeTouchDriver/driver.log`). The panel reattaches its view after the displays wake, the session unlocks, the screens change or the panel comes back into view. To check it on the touchscreen, keep a draft, tap Back to Vardek, open T3 Panel again, and tap Resume draft. The first tap should open the saved message.

## Development

The Swift host is in `native/`, the T3 connector is in `backend/`, and the touch interface is in `ui/`. The approved design and mockup are in `docs/design/`. The custom Coding services widget and reference layout are in `vardek/`. The reference layout shows the Coding profile and its actions. Use `tools/configure-vardek.py` to add the launcher to an existing Coding profile.

Run `node --test backend/tests/{activity,attachments,changes,checkpoints,command-output,composer-helpers,context-usage,creation,interrupt,limit-recovery,native-allowlist,plan,proposed-plan,pull-requests,questions,queued,regression,search,subagent-controls,subagents,thread-lifecycle,thread-settings,triage,unread,usage-limits,working-status,workspace-tools}.mjs` for the isolated connector tests. For WebKit acceptance tests, install Python Playwright and its WebKit browser, then run:

```sh
python3 verification/edge-acceptance/check.py webkit
python3 verification/edge-acceptance/workspace-gestures.py
python3 verification/ux-round2/acceptance.py
python3 verification/ux-round2/activity.py
python3 verification/new-thread/check.py
python3 verification/new-thread/council.py
python3 verification/reopen/lifecycle.py
python3 verification/reopen/history.py
python3 verification/unread/check.py
python3 verification/stop-run/check.py
python3 verification/questions/check.py
python3 verification/proposed-plan/check.py
python3 verification/queued/check.py
python3 verification/plan/check.py
python3 verification/queue-controls/check.py
python3 verification/usage-limits/strip.py
python3 verification/liveness/check.py
python3 verification/settle/check.py
python3 verification/limit-recovery/check.py
python3 verification/command-output/check.py
python3 verification/subagents/check.py
python3 verification/subagent-controls/check.py
python3 verification/changes/check.py
python3 verification/pull-requests/check.py
python3 verification/working-status/check.py
python3 verification/thread-settings/check.py
python3 verification/thread-lifecycle/check.py
python3 verification/timeline-polish/check.py
python3 verification/context-usage/check.py
python3 verification/composer-helpers/check.py
python3 verification/checkpoints/check.py
python3 verification/workspace-tools/check.py
python3 verification/search/check.py
```

The JavaScript browser tests accept `PANEL_PLAYWRIGHT` (module name or absolute path to Playwright) and `PANEL_BROWSER` (path to a Chromium executable).

To pair the installed app using the local T3 CLI, run `python3 tools/provision.py MacBook`. For a Mac mini with an existing SSH route, set `T3_EDGE_SSH_TARGET` to its SSH alias and run `python3 tools/provision.py "Mac mini"`. The default local forwarded port is 39773. Use `T3_EDGE_FORWARD_PORT` to override it. Run `python3 tools/status.py` to see the paired hosts’ connection state.
