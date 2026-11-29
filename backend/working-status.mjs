// What a working thread is doing, and since when, in T3's words. Pure functions over T3 0.1.13
// shells and thread projections; the page adds the ticking elapsed time (ui/working-status.js).
//
// Follows pingdotgg/t3code (wording from apps/mobile/src/i18n/translations/en.json):
// - thread list: web SidebarThreadRow.tsx:808-829 and mobile thread-list-v2-items.tsx:1760-1772
//   say "Working" or "Setting up" and count from resolveThreadWorkingStartedAt
//   (packages/client-runtime/src/state/models.ts:422); a thread held by background work says
//   "Waiting" and counts from its latest run's completion (Sidebar.logic.ts:987-1000);
// - thread view: the live row under the "Working for" timer (mobile lib/threadActivity.ts:1842-2000,
//   web MessagesTimeline.logic.ts:2397-2445): a stop the provider hasn't confirmed
//   (threadExecution.ts:735 presentRunStop, mobile ThreadDetailScreen.tsx:847-852), the provider
//   still starting (threadExecution.ts:136-251), context compaction, the running tool
//   (liveToolActivitySummary, threadActivity.ts:2401), subagents the run waits on
//   (subagentRuntime.ts:102 waitingOnSubagentsLabel), else "Thinking"; the timer counts from the
//   run's work start (orchestrationV2RunWorkStartedAt) or, for a provider-native subagent, from its
//   runless root turn (threadExecution.ts:291 deriveRunlessWorkStartedAt);
// - background work titles: threadExecution.ts:810 presentPendingBackgroundWork, with labels
//   shortened by work-log/commandLabel.ts commandDisplayText and subagentDisplay.ts:68.

const ACTIVITY_RUN = new Set(["preparing", "starting", "running", "waiting"]);
const INTERRUPTIBLE_RUN = new Set(["preparing", "starting", "running"]);
const PROVIDER_STARTING_RUN = new Set(["starting", "running"]);
const LIVE_SESSION = new Set(["ready", "running", "waiting"]);
const IN_FLIGHT = new Set(["preparing", "starting", "running", "waiting", "queued"]);
const TERMINAL_RUN = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);
// isOrchestrationV2WorkActive (contracts orchestrationV2.ts:1089).
const workActive = (status) => status === "pending" || status === "running" || status === "waiting";

// PROVIDER_DISPLAY_NAMES (contracts model.ts:201).
const PROVIDER_NAMES = {
  antigravity: "Antigravity", codex: "Codex", claudeAgent: "Claude", cursor: "Cursor", grok: "Grok",
  fx: "fx", kiro: "Kiro", muse: "Muse Code", acpRegistry: "ACP Registry", pi: "Pi", opencode: "OpenCode",
};
// providerStartingPhase (threadExecution.ts:136).
const STARTING_PHASES = {
  plugins: (p) => "Loading " + p + " plugins",
  mcp: (p) => "Starting " + p + " MCP servers",
  hooks: (p) => "Loading " + p + " hooks",
  skills: (p) => "Loading " + p + " rules and skills",
  resume: (p) => "Resuming " + p + " session",
  connecting: (p) => "Connecting to " + p,
};
// The panel's names for tools T3 presents through its own tool catalog.
const TOOL_NAMES = {
  dynamic_tool: "Tool call", tool_call: "Tool call", file_change: "File change",
  file_search: "File search", web_search: "Web search",
};
const TAIL_TYPES = new Set([
  "assistant_message", "reasoning", "command_execution", "dynamic_tool", "tool_call", "file_change",
  "file_search", "web_search", "compaction", "subagent",
]);

const valid = (value) =>
  typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;

// --- Labels -----------------------------------------------------------------------------------

/** formatSubagentDisplayTitle (client-runtime state/subagentDisplay.ts:68). */
export function formatSubagentDisplayTitle(title) {
  const display = String(title).replace(/^Subagent:\s*/i, "");
  const path = /^\/root\/(?:[^/]+\/)*([^/]+)\/?$/u.exec(display);
  if (path === null) return display;
  const name = path[1].replace(/[_\s]+/gu, " ").trim();
  return name.replace(/(^|\s)\S/gu, (letter) => letter.toUpperCase()) || display;
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ash", "ksh", "fish"]);
const SHELL_OPTIONS_WITH_VALUE = new Set(["-o", "-O", "--rcfile", "--init-file"]);
// Shell builtins and syntax that set up for the next command rather than name the work
// (NON_DESCRIPTIVE_SHELL_PROGRAMS, commandLabel.ts:103); the terminal ones end the search (:198).
const SETUP = new Set(("! # . : [ [[ alias and autoload begin bg bind bindkey break builtin caller case " +
  "catch cd command compgen complete compopt continue coproc declare dirs disown do done elif else " +
  "enable end esac eval exec exit export false fc fg fi finally for foreach function getopts history " +
  "if in jobs let local logout mapfile nocorrect noglob not or popd pushd read readarray readonly " +
  "repeat return select set setopt shift shopt source switch suspend test then time times trap try " +
  "true type typeset ulimit umask unalias until unset unsetopt wait while").split(" "));
const TERMINAL = new Set(("and begin break case catch continue coproc do done elif else end esac exec " +
  "exit false fi finally for foreach function if in not or repeat return select switch then try " +
  "until while").split(" "));
const WRAPPER_VALUE = {
  env: new Set(["-C", "--chdir", "-S", "--split-string", "-u", "--unset"]),
  sudo: new Set(["-C", "--close-from", "-D", "--chdir", "-g", "--group", "-u", "--user"]),
};
const WRAPPER_FLAGS = {
  env: new Set(["-", "-0", "--null", "-i", "--ignore-environment", "--debug", "-v"]),
  sudo: new Set(["-A", "--askpass", "-b", "--background", "-E", "-H", "-i", "-n", "-S"]),
};
const ANSI_ESCAPES = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v",
  "\\": "\\", "'": "'", '"': '"' };

// The first top-level command and what follows it; quotes, $( ), ${ } and backticks are opaque.
function splitFirst(command) {
  const closers = [];
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === "\\" && quote !== "'") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "\\") { i++; continue; }
    if (c === "'" || c === '"' || c === "`") { quote = c; continue; }
    if (c === "$" && (command[i + 1] === "(" || command[i + 1] === "{")) {
      closers.push(command[i + 1] === "(" ? ")" : "}");
      i++;
      continue;
    }
    if (closers.length) {
      if (c === "(") closers.push(")");
      else if (c === closers.at(-1)) closers.pop();
      continue;
    }
    if (c === "#" && (i === 0 || /\s/.test(command[i - 1]))) {
      const end = command.indexOf("\n", i);
      return { first: command.slice(0, i), rest: end < 0 ? null : command.slice(end + 1), separator: "\n" };
    }
    for (const separator of ["&&", "||", ";", "|", "&", "\n"]) {
      if (!command.startsWith(separator, i)) continue;
      // `&>`, `>&` and `|&` belong to redirections.
      if (separator === "&" && (command[i + 1] === ">" || command[i - 1] === ">" || command[i - 1] === "<")) break;
      return { first: command.slice(0, i), rest: command.slice(i + separator.length), separator };
    }
  }
  return { first: command, rest: null, separator: null };
}

// Shell words without their quoting, redirections dropped; null when quoting does not balance.
function tokenize(text) {
  const tokens = [];
  let word = null;
  let redirected = false;
  // The word after a redirection operator is its target, not an argument.
  let target = false;
  const push = () => {
    if (word !== null) {
      if (target) target = false;
      else tokens.push(word);
    }
    word = null;
  };
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (/\s/.test(c)) { push(); i++; continue; }
    if (c === "<" || c === ">" || (c === "&" && text[i + 1] === ">")) {
      // A file descriptor or {name} right before the operator belongs to it.
      if (word !== null && /^(?:\d+|\{[A-Za-z_]\w*\})$/.test(word)) word = null;
      push();
      redirected = true;
      target = true;
      while (/[<>&|-]/.test(text[i] ?? "")) i++;
      continue;
    }
    word ??= "";
    if (c === "\\") {
      if (text[i + 1] !== "\n") word += text[i + 1] ?? "";
      i += 2;
      continue;
    }
    if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return null;
      word += text.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (c === "$" && text[i + 1] === "'") {
      let j = i + 2;
      for (; j < text.length && text[j] !== "'"; j++) {
        if (text[j] !== "\\") { word += text[j]; continue; }
        const next = text[++j];
        const hex = /^x([0-9a-fA-F]{1,2})/.exec(text.slice(j));
        const octal = /^([0-7]{1,3})/.exec(text.slice(j));
        if (hex) { word += String.fromCharCode(parseInt(hex[1], 16)); j += hex[0].length - 1; }
        else if (octal) { word += String.fromCharCode(parseInt(octal[1], 8)); j += octal[0].length - 1; }
        else word += ANSI_ESCAPES[next] ?? "\\" + next;
      }
      if (j >= text.length) return null;
      i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] === "\\" && '"\\$`\n'.includes(text[j + 1])) {
          if (text[j + 1] !== "\n") word += text[j + 1];
          j++;
        } else word += text[j];
      }
      if (j >= text.length) return null;
      i = j + 1;
      continue;
    }
    word += c;
    i++;
  }
  push();
  return { tokens, redirected };
}

// The argument index of a shell's -c script (shellCommandArgumentIndex, commandLabel.ts:234).
function shellScriptIndex(shell, tokens, start) {
  for (let index = start; index < tokens.length; index++) {
    const option = tokens[index];
    if (option === "--" || !/^[-+]/.test(option)) return null;
    if (SHELL_OPTIONS_WITH_VALUE.has(option) || /^[-+][a-zA-Z]*[oO]$/.test(option)) {
      index++;
      continue;
    }
    if (option === "--command" || /^-[a-zA-Z]*c[a-zA-Z]*$/.test(option))
      return index + (shell !== "fish" && tokens[index + 1] === "--" ? 2 : 1);
  }
  return null;
}

// Launchers that run the command after them (transparentWrapperCommandIndex, commandLabel.ts:809).
function wrappedIndex(wrapper, tokens, index) {
  if (wrapper === "nohup") {
    const target = index + 1 + (tokens[index + 1] === "--" ? 1 : 0);
    return tokens[target] && !tokens[target].startsWith("-") ? target : null;
  }
  if (wrapper === "bundle") return tokens[index + 1] === "exec" && tokens[index + 2] ? index + 2 : null;
  if (wrapper === "timeout" || wrapper === "gtimeout") {
    let target = index + 1;
    for (;;) {
      const option = tokens[target];
      if (option === "--") { target++; break; }
      if (!option?.startsWith("-")) break;
      if (/^(?:-[fpv]*[ks]|--(?:kill-after|signal))$/.test(option)) target += 2;
      else if (/^(?:-(?:[fpv]+|[fpv]*[ks].+)|--(?:foreground|preserve-status|verbose)|--(?:kill-after|signal)=.+)$/.test(option)) target++;
      else return null;
    }
    return /^(?:\d+(?:\.\d*)?|\.\d+)[smhd]?$/.test(tokens[target] ?? "") && tokens[target + 1] ? target + 1 : null;
  }
  return null;
}

const quoteWord = (word) => "'" + word.replaceAll("'", "'\\''") + "'";

/**
 * The program a command runs, as T3 names a running command ("Running {program}"): a port of the
 * POSIX-shell part of commandProgramName (client-runtime work-log/commandLabel.ts:1535). It skips
 * setup such as `cd dir &&`, assignments and redirections, unwraps `bash -lc '…'`, env, sudo and
 * timeout, and gives up (null) on shell syntax it cannot read.
 */
export function commandProgramName(command, depth = 0, budget = { segments: 64 }, context = "shell") {
  if (typeof command !== "string" || depth >= 8 || --budget.segments < 0) return null;
  const { first, rest, separator } = splitFirst(command);
  const text = first.trim();
  const next = () => (rest === null ? null : commandProgramName(rest, depth, budget, "shell"));
  if (!text) return next();
  if (/^(?:catch|finally|for|foreach|function|if|switch|try|while)\s*[{(]/.test(text) ||
      /^[A-Za-z_]\w*\s*\(\s*\)\s*\{/.test(text) || text.startsWith("[[")) return null;
  const parsed = tokenize(text);
  if (!parsed) return null;
  const { tokens, redirected } = parsed;
  let wrapper = null, assigned = false;
  for (let index = 0; index < tokens.length;) {
    const token = tokens[index];
    if (!token) return null;
    if (/^[A-Za-z_]\w*\+?=/.test(token)) { assigned = true; index++; continue; }
    if (context === "shell" && token === ":") return rest && separator !== "||" ? next() : null;
    // `sudo [ -f x ] &&` probes like a shell test before the real command.
    const probe = wrapper === "sudo" && ["[", "[[", "test", "true"].includes(token);
    if ("<>(){}[];|&$`#!%@:".includes(token[0]) && !(token.startsWith("$") && token.includes("/")))
      return (context === "shell" || probe) && token.startsWith("[") ? next() : null;
    const program = token.split(/[\\/]/).at(-1);
    const bare = program === token;
    if (program === "env" || program === "sudo") {
      wrapper = program;
      context = "exec";
      index++;
      continue;
    }
    if (wrapper && token === "--") { wrapper = null; index++; continue; }
    if (wrapper && token.startsWith("-")) {
      if (wrapper === "env" && (token === "-S" || token === "--split-string"))
        return tokens[index + 1] ? commandProgramName(tokens[index + 1], depth + 1, budget, "exec") : null;
      const split = wrapper === "env" && /^(?:-S|--split-string=)(.+)$/s.exec(token);
      if (split) return commandProgramName(split[1], depth + 1, budget, "exec");
      if (WRAPPER_VALUE[wrapper].has(token)) { index += 2; continue; }
      if (WRAPPER_FLAGS[wrapper].has(token)) { index++; continue; }
      return null;
    }
    const shell = program.replace(/\.exe$/i, "").toLowerCase();
    if (SHELLS.has(shell)) {
      const script = shellScriptIndex(shell, tokens, index + 1);
      if (script !== null) return tokens[script] ? commandProgramName(tokens[script], depth + 1, budget, "shell") : null;
    }
    if (context === "shell" && bare && ["time", "nocorrect", "noglob"].includes(program)) {
      index++;
      if (program === "time" && tokens[index] === "-p") index++;
      if (tokens[index]?.startsWith("-")) return null;
      continue;
    }
    const target = bare ? wrappedIndex(program, tokens, index) : null;
    if (target !== null) {
      const wrapped = commandProgramName(tokens.slice(target).map(quoteWord).join(" "), depth + 1, budget, "exec");
      if (wrapped !== null) return wrapped;
    }
    if (bare && ["builtin", "command", "exec"].includes(program))
      return tokens[index + 1] && !tokens[index + 1].startsWith("-")
        ? commandProgramName(tokens.slice(index + 1).map(quoteWord).join(" "), depth + 1, budget, "exec") : null;
    if (bare && SETUP.has(program)) {
      const passes = !TERMINAL.has(program) || (program === "false" && separator !== "&&");
      return (context === "shell" || probe) && passes && !(program === "true" && separator === "||") && rest
        ? next() : null;
    }
    if (!program || "){]}`".includes(program.at(-1)) || program.endsWith("()")) return null;
    return program;
  }
  return (assigned || redirected) && !wrapper ? next() : null;
}

/**
 * A command as T3 displays it: a lone `bash -lc '…'` wrapper removed and control characters shown
 * as control pictures (commandDisplayText, commandLabel.ts:1544).
 */
export function commandDisplayText(command) {
  const trimmed = String(command).trim();
  let shown = trimmed;
  const { rest } = splitFirst(trimmed);
  const parsed = rest === null ? tokenize(trimmed) : null;
  const program = parsed?.tokens[0]?.split(/[\\/]/).at(-1)?.toLowerCase().replace(/\.exe$/, "");
  if (parsed && !parsed.redirected && SHELLS.has(program)) {
    const script = shellScriptIndex(program, parsed.tokens, 1);
    // Positional arguments after the script can change it, so those invocations stay whole.
    if (script !== null && script === parsed.tokens.length - 1) shown = parsed.tokens[script].trim() || trimmed;
  }
  return shown.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, (c) =>
    c === "\u007f" ? "␡" : String.fromCharCode(0x2400 + c.charCodeAt(0)));
}

/** One line for a status: whitespace collapsed, at most 200 characters (mobile threadActivity.ts:286). */
export function compactLabel(text, max = 200) {
  const value = String(text ?? "").replace(/\s+/gu, " ").trim();
  const characters = Array.from(value);
  return characters.length <= max ? value : characters.slice(0, max).join("").trimEnd() + "...";
}

/** A background task's label, shortened like presentPendingBackgroundWork (threadExecution.ts:818). */
export function backgroundLabel(task) {
  const description = typeof task?.description === "string" ? task.description.trim() : "";
  if (!description) return "";
  const label = task.kind === "subagent" ? formatSubagentDisplayTitle(description).trim()
    : task.kind === "command" || task.kind === "monitor" ? commandDisplayText(description)
      : description;
  return compactLabel(label);
}

/** liveToolActivitySummary for a tool still in progress (threadActivity.ts:2401). */
export function liveToolLabel(item) {
  if (item.type === "reasoning") return "Thinking";
  if (item.type === "compaction") return "Compacting context";
  if (item.type === "command_execution") {
    const program = commandProgramName(typeof item.input === "string" ? item.input : "");
    return program ? "Running " + compactLabel(program, 80) : "Running command";
  }
  return compactLabel(item.title?.trim() || item.toolName || TOOL_NAMES[item.type] || "Tool call");
}

export function waitingOnSubagentsLabel(count) {
  return count === 1 ? "Waiting on a subagent" : "Waiting on " + count + " subagents";
}

// --- Thread list --------------------------------------------------------------------------------

// presentThreadShell's latestRun.completedAt (client-runtime state/models.ts:330-336).
function shellCompletedAt(t) {
  if (!t.latestRunId) return null;
  if (t.latestRunCompletedAt !== undefined) return valid(t.latestRunCompletedAt);
  return t.status === "idle" || TERMINAL_RUN.has(t.status) ? valid(t.updatedAt) : null;
}

/** resolveThreadWorkingStartedAt (client-runtime state/models.ts:422) over a shell. */
export function shellWorkingSince(t) {
  if (t.activityRunStartedAt !== undefined) return valid(t.activityRunStartedAt);
  if (t.latestRunId && t.latestRunId === t.activeRunId && shellCompletedAt(t) === null)
    return valid(t.latestRunStartedAt) ?? valid(t.latestRunRequestedAt);
  return null;
}

// backgroundWorkHoldsCompletion (shared orchestrationV2PendingBackgroundWork.ts:102).
const holdsCompletion = (tasks) =>
  tasks.some((task) => task?.awaited === true || !["command", "monitor"].includes(task?.kind));

/**
 * The list row's phrase for a thread the panel shows as running or waiting (model.mjs threadRow),
 * from its shell alone: { label, since, runId }, or null.
 */
export function shellWorkingStatus(t, own, state = own) {
  if (!t || (state !== "running" && state !== "waiting")) return null;
  // A provider-native subagent has no run; its parent holds it. T3 calls it Working
  // (mobile threadAgentsPresentation.ts:101).
  if (own !== "running" && own !== "waiting") return { label: "Working", since: null, runId: null };
  const runId = t.activeRunId ?? null;
  const active = Boolean(t.activeRunId || IN_FLIGHT.has(t.status) || IN_FLIGHT.has(t.activityRunStatus));
  if (own === "waiting") {
    if (t.blockedOnThreadWait) return { label: "Waiting", since: null, runId };
    const tasks = Array.isArray(t.pendingBackgroundTasks) ? t.pendingBackgroundTasks : [];
    if (!active && tasks.length)
      return { label: "Waiting", since: holdsCompletion(tasks) ? shellCompletedAt(t) : null, runId: null };
    return { label: "Waiting", since: active ? shellWorkingSince(t) : null, runId };
  }
  const preparing = (t.activityRunStatus ?? t.status) === "preparing";
  return { label: preparing ? "Setting up" : "Working", since: shellWorkingSince(t), runId };
}

// --- Thread view --------------------------------------------------------------------------------

const byOrdinal = (a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0);
function latestRun(runs, predicate) {
  let latest = null;
  for (const run of runs ?? []) if (predicate(run) && (latest === null || run.ordinal > latest.ordinal)) latest = run;
  return latest;
}

/** presentRunStop (threadExecution.ts:735): a Stop the provider has not confirmed yet. */
export function runStop(p) {
  let active = null, latest = null;
  for (const run of p.runs ?? []) {
    if (run.status !== "queued" && run.ordinal > (latest?.ordinal ?? -1)) latest = run;
    if (INTERRUPTIBLE_RUN.has(run.status) && run.ordinal > (active?.ordinal ?? -1)) active = run;
  }
  const run = active ?? latest;
  if (!run) return null;
  let request;
  for (const item of p.turnItems ?? []) {
    if (item.runId !== run.id) continue;
    if (item.type === "run_interrupt_result") return null;
    if (item.type === "run_interrupt_request") request = item;
  }
  if (!request || (active === null && request.unresponsiveAt === undefined)) return null;
  return { unresponsive: request.unresponsiveAt !== undefined, run, background: active === null };
}

/** The label T3 shows while a run's provider has not answered (summarizeThreadRun, threadExecution.ts:214). */
export function providerStarting(p, run, providers) {
  if (!ACTIVITY_RUN.has(run.status)) return null;
  let turn;
  for (const candidate of p.providerTurns ?? [])
    if (run.activeAttemptId != null && candidate.runAttemptId === run.activeAttemptId &&
        (turn === undefined || candidate.ordinal > turn.ordinal)) turn = candidate;
  const session = (p.providerSessions ?? []).findLast((s) => s.providerInstanceId === run.providerInstanceId);
  const phase = session?.startupPhaseThreadId === undefined || session.startupPhaseThreadId === p.thread?.id
    ? session?.startupPhase ?? undefined : undefined;
  const needsLaunch = session === undefined || !LIVE_SESSION.has(session.status);
  let starting;
  if (turn === undefined) starting = PROVIDER_STARTING_RUN.has(run.status) && (phase !== undefined || needsLaunch);
  else if (turn.status === "pending" || turn.status === "running")
    starting = phase !== undefined && !(p.turnItems ?? []).some((item) =>
      item.runId === run.id && item.providerTurnId != null && item.type !== "user_message");
  else return { turnEnded: true };
  if (!starting) return null;
  const driver = session?.driver ?? providers?.get?.(run.providerInstanceId)?.driver;
  const name = PROVIDER_NAMES[driver];
  if (name === undefined) return { label: "Starting" };
  return { label: (STARTING_PHASES[phase] ?? ((n) => "Starting " + n))(name) };
}

// What the newest work of a turn is (the live row, or the Thinking row after it).
function tailLabel(items) {
  const tail = items.filter((item) => item.parentItemId == null && TAIL_TYPES.has(item.type)).sort(byOrdinal);
  // A running compaction owns the turn's live row (web MessagesTimeline.logic.ts:578).
  if (tail.some((item) => item.type === "compaction" && workActive(item.status))) return "Compacting context";
  const last = tail.at(-1);
  // A streaming reply carries its own caret; the turn is simply working.
  if (last?.type === "assistant_message" && last.streaming) return "Working";
  // runningSubagentsAtRunTail (threadActivity.ts:2071): the run's own finished reply is it parking
  // on the children.
  let waitingOn = 0;
  for (let index = tail.length - 1; index >= 0; index--) {
    const item = tail[index];
    if (item.type === "assistant_message" && !item.streaming) continue;
    if (item.type !== "subagent") break;
    if (workActive(item.status)) waitingOn++;
  }
  if (waitingOn > 0) return waitingOnSubagentsLabel(waitingOn);
  if (last && last.type !== "assistant_message" && last.type !== "subagent" && workActive(last.status))
    return liveToolLabel(last);
  return "Thinking";
}

/**
 * The thread view's phrase from its projection, with the shell for what only the shell knows
 * (blocked on another thread, background work): { label, since, runId }, or null when the
 * thread is not working or needs the user.
 */
export function detailWorkingStatus(p, shell, providers) {
  if (!p) return null;
  const items = p.turnItems ?? p.visibleTurnItems?.map((row) => row.item) ?? [];
  const live = latestRun(p.runs, (run) => ACTIVITY_RUN.has(run.status));
  const since = live ? valid(live.workStartedAt) ?? valid(live.startedAt) ?? valid(live.requestedAt) : null;
  // Before the request check: an agent stuck on an approval may also ignore Stop.
  const stop = runStop({ ...p, turnItems: items });
  if (stop) return {
    label: stop.unresponsive ? "Not responding to Stop" : "Stopping…",
    since: stop.background ? null : since, runId: stop.background ? null : stop.run.id,
  };
  // Approvals and questions come first; the panel says Needs input.
  if ((p.runtimeRequests ?? []).some((request) => request.status === "pending")) return null;
  if (live) {
    const at = (label) => ({ label, since, runId: live.id });
    if (live.status === "preparing") return at("Setting up");
    if (shell?.blockedOnThreadWait) return at("Waiting");
    const starting = providerStarting({ ...p, turnItems: items }, live, providers);
    if (starting?.turnEnded) return at("Working");
    if (starting) return at(starting.label);
    return at(tailLabel(items.filter((item) => item.runId === live.id)));
  }
  // A provider-native subagent works in a runless root turn (deriveProviderSubagentStatus).
  const thread = p.thread ?? {};
  if (thread.lineage?.relationshipToParent === "subagent" && thread.creationSource === "provider") {
    const node = (p.nodes ?? []).findLast((n) => n.kind === "root_turn" && n.runId == null);
    if (node && workActive(node.status))
      return { label: tailLabel(items.filter((item) => item.runId == null)), since: valid(node.startedAt), runId: null };
  }
  const tasks = Array.isArray(shell?.pendingBackgroundTasks) ? shell.pendingBackgroundTasks : [];
  if (tasks.length) {
    const ended = latestRun(p.runs, (run) => TERMINAL_RUN.has(run.status));
    return {
      label: "Waiting",
      since: holdsCompletion(tasks) ? (shell ? shellCompletedAt(shell) : null) ?? valid(ended?.completedAt) : null,
      runId: null,
    };
  }
  return null;
}
