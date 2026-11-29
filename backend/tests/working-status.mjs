// The working-status phrase and the time it counts from, over T3 0.1.13-shaped shells and thread
// projections (field shapes checked against a live 0.1.13 host: a running parent waiting on
// provider-native subagents, and one such subagent's runless root turn).
import test from "node:test";
import assert from "node:assert/strict";
import { backgroundWork, detail, threadRow } from "../model.mjs";
import {
  commandDisplayText, commandProgramName, detailWorkingStatus, shellWorkingStatus,
} from "../working-status.mjs";

const at = (seconds) => new Date(Date.UTC(2026, 10, 29, 9, 0, seconds)).toISOString();
const shell = (extra = {}) => ({
  id: "t", title: "Thread", projectId: "p", creationSource: "user",
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "t" },
  status: "idle", activityRunStatus: null, activeRunId: null, latestRunId: "run-1",
  latestRunRequestedAt: at(0), latestRunStartedAt: at(5), latestRunCompletedAt: at(50),
  activityRunStartedAt: null, blockedOnThreadWait: false, pendingBackgroundTasks: [],
  pendingRuntimeRequest: null, updatedAt: at(60), settledOverride: null, settledAt: null, ...extra,
});
const running = (extra = {}) => shell({
  status: "running", activityRunStatus: "running", activeRunId: "run-2", latestRunId: "run-2",
  latestRunRequestedAt: at(100), latestRunStartedAt: at(110), latestRunCompletedAt: null,
  activityRunStartedAt: at(110), ...extra,
});
const rowsOf = (...threads) => {
  const env = { id: "mac", providers: new Map(), rows: new Map(), shell: new Map(threads.map((t) => [t.id, t])) };
  return new Map(threads.map((t) => [t.id, threadRow(t, env, new Map())]));
};
const rowOf = (t) => rowsOf(t).get(t.id);

test("list rows say Working, Setting up or Waiting and count like T3's thread list", () => {
  assert.deepEqual(rowOf(running()).working, { label: "Working", since: at(110), runId: "run-2" });
  // Without activityRunStartedAt, the open latest run's start (resolveThreadWorkingStartedAt).
  const legacy = running();
  delete legacy.activityRunStartedAt;
  assert.equal(rowOf(legacy).working.since, at(110));
  delete legacy.latestRunStartedAt;
  assert.equal(rowOf(legacy).working.since, at(100));
  assert.deepEqual(rowOf(running({ status: "preparing", activityRunStatus: "preparing" })).working,
    { label: "Setting up", since: at(110), runId: "run-2" });
  // A queued follow-up is in flight but has no work start yet.
  assert.deepEqual(rowOf(shell({ status: "queued", activeRunId: null, latestRunCompletedAt: null })).working,
    { label: "Working", since: null, runId: null });
  // Blocked on another thread: Waiting, with no completed run to count from (Sidebar.logic.ts:987).
  assert.deepEqual(rowOf(running({ blockedOnThreadWait: true })).working,
    { label: "Waiting", since: null, runId: "run-2" });
});

test("work that holds the thread after its run counts from the run's end", () => {
  const sub = { taskId: "a", kind: "subagent", description: "Subagent: Fix counts", childThreadId: "c" };
  const held = rowOf(shell({ pendingBackgroundTasks: [sub] }));
  assert.equal(held.state, "waiting");
  assert.deepEqual(held.working, { label: "Waiting", since: at(50), runId: null });
  assert.equal(held.background.title, "Waiting · Fix counts");
  // A dev server the agent does not wait on does not hold the thread, so there is no wait to time.
  const server = rowOf(shell({ pendingBackgroundTasks: [{ taskId: "b", kind: "command", description: "npm run dev" }] }));
  assert.deepEqual(server.working, { label: "Waiting", since: null, runId: null });
  // Without latestRunCompletedAt an ended run completed when the shell last changed.
  const older = shell({ pendingBackgroundTasks: [sub] });
  delete older.latestRunCompletedAt;
  assert.equal(rowOf(older).working.since, at(60));
});

test("requests, idle threads and finished subagents have no working phrase", () => {
  const asking = rowOf(running({ pendingRuntimeRequest: { id: "q", kind: "command", createdAt: at(120) } }));
  assert.equal(asking.state, "needs_input");
  assert.equal(asking.working, null);
  assert.equal(rowOf(shell()).working, null);
  const parent = running({ id: "parent" });
  const child = shell({ id: "kid", creationSource: "provider", status: "idle", latestRunId: null,
    lineage: { parentThreadId: "parent", relationshipToParent: "subagent", rootThreadId: "parent" } });
  const rows = rowsOf(parent, child);
  // A provider-native subagent has no run of its own; T3 calls it Working.
  assert.equal(rows.get("kid").state, "running");
  assert.deepEqual(rows.get("kid").working, { label: "Working", since: null, runId: null });
  const finished = rowsOf(shell({ id: "parent" }), { ...child, settledOverride: "settled", settledAt: at(70) });
  assert.equal(finished.get("kid").working, null);
  assert.equal(shellWorkingStatus(null, "running"), null);
});

// A projection with one live run, its attempt's provider turn, and a ready Codex session.
const run = (extra = {}) => ({
  id: "run-2", threadId: "t", ordinal: 2, providerInstanceId: "codex", activeAttemptId: "att-2",
  status: "running", requestedAt: at(100), startedAt: at(110), completedAt: null, ...extra,
});
const item = (ordinal, type, extra = {}) => ({
  id: "item-" + ordinal, threadId: "t", runId: "run-2", nodeId: "n", parentItemId: null,
  providerTurnId: "turn-2", ordinal, type, status: "completed", title: null,
  startedAt: at(110 + ordinal), completedAt: null, updatedAt: at(110 + ordinal), ...extra,
});
const projection = (items = [], extra = {}) => ({
  thread: { id: "t", creationSource: "user", lineage: { relationshipToParent: null } },
  runs: [run({ id: "run-1", ordinal: 1, activeAttemptId: "att-1", status: "completed", completedAt: at(50) }), run()],
  providerTurns: [{ id: "turn-2", runAttemptId: "att-2", ordinal: 2, status: "running" }],
  providerSessions: [{ id: "s", providerInstanceId: "codex", driver: "codex", status: "ready" }],
  runtimeRequests: [],
  turnItems: [item(0, "user_message"), ...items],
  ...extra,
});
const phrase = (p, shellThread, providers) => detailWorkingStatus(p, shellThread, providers)?.label ?? null;

test("the thread view names the running tool, else Thinking", () => {
  const p = projection([item(1, "reasoning", { status: "running" })]);
  assert.deepEqual(detailWorkingStatus(p), { label: "Thinking", since: at(110), runId: "run-2" });
  // A run's work start wins over its start (orchestrationV2RunWorkStartedAt).
  assert.equal(detailWorkingStatus({ ...p, runs: [run({ workStartedAt: at(120) })] }).since, at(120));
  const command = (input) => phrase(projection([item(1, "command_execution", { status: "running", input })]));
  assert.equal(command("/bin/zsh -lc 'cd app && npm test'"), "Running npm");
  assert.equal(command("$PY scripts/check.py"), "Running command");
  assert.equal(phrase(projection([item(1, "dynamic_tool", { status: "running", toolName: "read", title: "Read package.json" })])),
    "Read package.json");
  assert.equal(phrase(projection([item(1, "file_change", { status: "running", fileName: "a.ts" })])), "File change");
  // Finished work, or a finished reply, leaves the agent thinking about what comes next.
  assert.equal(phrase(projection([item(1, "command_execution", { input: "npm test" })])), "Thinking");
  assert.equal(phrase(projection([item(1, "assistant_message", { streaming: false })])), "Thinking");
  assert.equal(phrase(projection()), "Thinking");
  // Streaming text carries its own caret; the turn is working.
  assert.equal(phrase(projection([item(1, "assistant_message", { status: "running", streaming: true })])), "Working");
  // Nested items belong to their parent's card.
  assert.equal(phrase(projection([item(1, "command_execution", { status: "running", input: "ls", parentItemId: "x" })])),
    "Thinking");
});

test("subagents at the end of the run and compaction outrank the running tool", () => {
  const sub = (ordinal, status) => item(ordinal, "subagent", { status, childThreadId: "c" + ordinal, origin: "provider_native" });
  assert.equal(phrase(projection([sub(1, "running")])), "Waiting on a subagent");
  // The live 0.1.13 parent: four subagents launched in a row, its own reply after them.
  assert.equal(phrase(projection([item(1, "command_execution", { input: "ls" }), sub(2, "running"), sub(3, "running"),
    sub(4, "completed"), sub(5, "running"), item(6, "assistant_message", { streaming: false })])), "Waiting on 3 subagents");
  // Newer work of the parent's own ends the wait.
  assert.equal(phrase(projection([sub(1, "running"), item(2, "command_execution", { status: "running", input: "git status" })])),
    "Running git");
  assert.equal(phrase(projection([sub(1, "completed")])), "Thinking");
  assert.equal(phrase(projection([item(1, "compaction", { status: "running" }),
    item(2, "command_execution", { status: "running", input: "npm test" })])), "Compacting context");
  assert.equal(phrase(projection([item(1, "compaction", { status: "completed" })])), "Thinking");
});

test("a provider that has not answered yet names its startup step", () => {
  const providers = new Map([["codex", { driver: "codex" }], ["mystery", { driver: "unknown" }]]);
  // No session yet: the run counts as running while the provider launches.
  assert.equal(phrase(projection([], { providerTurns: [], providerSessions: [] }), undefined, providers), "Starting Codex");
  assert.equal(phrase(projection([], { providerTurns: [], providerSessions: [] })), "Starting");
  const session = (extra) => ({ providerTurns: [], providerSessions: [{ id: "s", providerInstanceId: "codex", driver: "claudeAgent", status: "starting", ...extra }] });
  const phases = { plugins: "Loading Claude plugins", mcp: "Starting Claude MCP servers", hooks: "Loading Claude hooks",
    skills: "Loading Claude rules and skills", resume: "Resuming Claude session", connecting: "Connecting to Claude", other: "Starting Claude" };
  for (const [startupPhase, label] of Object.entries(phases))
    assert.equal(phrase(projection([], session({ startupPhase }))), label, startupPhase);
  // A shared session's phase that describes another thread is not this one's.
  assert.equal(phrase(projection([], session({ status: "ready", startupPhase: "mcp", startupPhaseThreadId: "other" }))), "Thinking");
  // A turn already open keeps reporting the phase until its first output.
  const opened = { providerSessions: [{ id: "s", providerInstanceId: "codex", driver: "codex", status: "ready", startupPhase: "skills" }] };
  assert.equal(phrase(projection([], opened)), "Loading Codex rules and skills");
  assert.equal(phrase(projection([item(1, "reasoning", { status: "running" })], opened)), "Thinking");
  // A turn that ended while the run settles is not thinking any more.
  assert.equal(phrase(projection([item(1, "reasoning", { status: "running" })],
    { providerTurns: [{ id: "turn-2", runAttemptId: "att-2", ordinal: 2, status: "completed" }] })), "Working");
  assert.equal(phrase(projection([], { runs: [run({ status: "preparing" })] })), "Setting up");
});

test("stops, requests and blocking waits take precedence in the thread view", () => {
  const stopping = [item(1, "command_execution", { status: "running", input: "npm test" }),
    item(2, "run_interrupt_request", { message: "Stop" })];
  assert.deepEqual(detailWorkingStatus(projection(stopping)), { label: "Stopping…", since: at(110), runId: "run-2" });
  assert.equal(phrase(projection([...stopping.slice(0, 1), item(2, "run_interrupt_request", { message: "Stop", unresponsiveAt: at(140) })])),
    "Not responding to Stop");
  assert.equal(phrase(projection([...stopping, item(3, "run_interrupt_result", { message: "Stopped" })])), "Running npm");
  // An agent stuck on an approval may also ignore Stop, so the stop shows first.
  const approval = { runtimeRequests: [{ id: "q", kind: "command", status: "pending" }] };
  assert.equal(phrase(projection(stopping, approval)), "Stopping…");
  assert.equal(phrase(projection(stopping.slice(0, 1), approval)), null);
  assert.equal(phrase(projection(stopping.slice(0, 1), { runtimeRequests: [{ id: "q", kind: "user_input", status: "resolved" }] })),
    "Running npm");
  // An unanswered stop of background work after its run ended.
  const ended = { runs: [run({ status: "completed", completedAt: at(150) })] };
  assert.deepEqual(detailWorkingStatus(projection([item(1, "run_interrupt_request", { message: "Stop", unresponsiveAt: at(160) })], ended)),
    { label: "Not responding to Stop", since: null, runId: null });
  assert.equal(phrase(projection([item(1, "run_interrupt_request", { message: "Stop" })], ended)), null);
  assert.equal(phrase(projection(stopping.slice(0, 1)), running({ blockedOnThreadWait: true })), "Waiting");
});

test("a provider-native subagent's own view times its runless turn", () => {
  const child = (status, items) => ({
    thread: { id: "kid", creationSource: "provider", lineage: { parentThreadId: "t", relationshipToParent: "subagent" } },
    runs: [], providerTurns: [], providerSessions: [], runtimeRequests: [],
    nodes: [{ kind: "root_turn", runId: null, status, startedAt: at(200) },
      { kind: "tool_call", runId: null, status: "running", startedAt: at(250) }],
    turnItems: items.map((i) => ({ ...i, threadId: "kid", runId: null })),
  });
  assert.deepEqual(detailWorkingStatus(child("running", [item(1, "command_execution", { status: "running", input: "node probe.mjs" })])),
    { label: "Running node", since: at(200), runId: null });
  assert.equal(phrase(child("running", [item(1, "file_change", { fileName: "a.ts" })])), "Thinking");
  assert.equal(phrase(child("completed", [])), null);
  // A user thread without runs is not working.
  assert.equal(phrase({ ...child("running", []), thread: { id: "kid", creationSource: "user", lineage: {} } }), null);
});

test("detail() adds the phrase, with the shell's background work once the run ends", () => {
  const p = projection([], { runs: [run({ status: "completed", completedAt: at(150) })] });
  const sub = { taskId: "a", kind: "subagent", childThreadId: "c" };
  assert.equal(detail({ projection: p }).working, null);
  assert.deepEqual(detail({ projection: p }, { shell: shell({ pendingBackgroundTasks: [sub], latestRunCompletedAt: at(150) }) }).working,
    { label: "Waiting", since: at(150), runId: null });
  const live = detail({ projection: projection([], { providerTurns: [], providerSessions: [] }) },
    { shell: running(), providers: new Map([["codex", { driver: "codex" }]]) });
  assert.deepEqual(live.working, { label: "Starting Codex", since: at(110), runId: "run-2" });
});

test("background titles shorten commands and subagents like T3", () => {
  const title = (task) => backgroundWork([{ taskId: "a", ...task }]).title;
  assert.equal(title({ kind: "command", description: "/bin/zsh -lc 'npm run dev'" }), "Running · npm run dev");
  assert.equal(title({ kind: "command", awaited: true, description: "bash -lc 'npm test'" }), "Waiting · npm test");
  assert.equal(title({ kind: "subagent", description: "Subagent: Live command output" }), "Waiting · Live command output");
  assert.equal(title({ kind: "subagent", description: "/root/agents/code_reviewer" }), "Waiting · Code Reviewer");
  assert.equal(title({ kind: "monitor", description: "tail -f\n  server.log" }), "Running · tail -f server.log");
  assert.equal(title({ kind: "command", description: "command" }), "Running a command");
  assert.equal(title({ kind: "background_task", description: "x".repeat(260) }), "Waiting · " + "x".repeat(200) + "...");
});

test("command labels follow T3's program names", () => {
  // A selection of client-runtime work-log/commandLabel.test.ts cases.
  for (const [command, program] of [
    ["/bin/bash --rcfile /tmp/config -c 'git status'", "git"], ['bash -euo pipefail -c "ls -la"', "ls"],
    ["zsh -lc 'CI=1 env -u DEBUG sudo -u root vp test run'", "vp"], ["bash -c $'\\x6e\\160m test'", "npm"],
    ["sudo -u root pnpm test", "pnpm"], ["zsh script.sh -c 'git status'", "zsh"], ["$HOME/.bun/bin/bun test", "bun"],
    ['rg -n "if|for|while" src', "rg"], ["cd packages/client-runtime && vp test run", "vp"],
    ["PATH+=:/tools npm test", "npm"], ["cd $(find . -type d | head -1) && git status", "git"],
    ["cd /tmp && # use the selected workspace\nnpm test", "npm"], ["cd ${ROOT:-path;with;semicolons} && bun test", "bun"],
    ['eval "$(/opt/homebrew/bin/brew shellenv)" && pnpm test', "pnpm"], ["unset DEBUG; node app.js", "node"],
    ["sudo [ -f /etc/hosts ] && git status", "git"], ["timeout -s KILL 30 npm test", "npm"],
    ['env -S"FOO=1 git status"', "git"], ["timeout -x 30 npm test", "timeout"], ["whoami&>/dev/null", "whoami"],
    ["cd /tmp && 2>& 1 node app.js", "node"], ["# first comment\n  # second comment\ngit status", "git"],
    ["zsh -lc 'git status", null], ["zsh -lc 'env'", null], ["if test -f package.json; then vp test; fi", null],
    ["export NODE_ENV=test", null], ["command -v git", null], ["env CI=1 cd /tmp && npm test", null],
    ["$PY scripts/check.py", null], ["true || git --version", null], ["Exec node app.js", "Exec"],
  ]) assert.equal(commandProgramName(command), program, command);
  let nested = "git status";
  for (let depth = 0; depth < 9; depth++) nested = `sh -c '${nested.replaceAll("'", "'\\''")}'`;
  assert.equal(commandProgramName(nested), null);
  for (const [command, shown] of [
    ['bash -lc -- "printf ok"', "printf ok"], ['fish -c -- "printf ok"', 'fish -c -- "printf ok"'],
    ['bash -c -- "printf ok" arg0', 'bash -c -- "printf ok" arg0'], ["cd a && npm test", "cd a && npm test"],
    ["printf '\u001b[0m'", "printf '␛[0m'"],
  ]) assert.equal(commandDisplayText(command), shown, command);
});
