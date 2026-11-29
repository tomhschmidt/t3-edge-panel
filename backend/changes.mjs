// Read-only review of what a thread changed, following T3 0.1.13's checkpoint diffs:
// - orchestration.getFullThreadDiff and orchestration.getTurnDiff (packages/contracts/src/checkpointDiff.ts;
//   rpc.ts:2146-2158). A range that starts at turn 0 uses the full-thread method, as clients do
//   (apps/mobile/src/state/queryTargets.ts buildCheckpointDiffTargets; apps/web/src/state/queries.ts:472-500).
//   Mobile review asks with ignoreWhitespace: false (apps/mobile/src/features/review/useReviewSections.ts:136),
//   so the patch agrees with the checkpoint line counts.
// - Which turns changed files: ready checkpoints with an app run ordinal and changed files, plus the
//   tracked repositories each run changed (packages/client-runtime/src/state/threadCheckpoints.ts,
//   threadRepositories.ts turnChanges/turnHasChanges, apps/mobile/src/features/review/reviewModel.ts
//   getReadyReviewCheckpoints). T3 diffs only completed runs' checkpoints
//   (apps/server/src/checkpointing/CheckpointDiffQuery.ts:286-313).
// - A patch the server cut off at its size limit ends with "\n\n[truncated]" (CHECKPOINT_DIFF_TRUNCATED_MARKER);
//   tracked repositories' patches arrive beside the thread folder's own, with paths relative to that
//   repository (ThreadTurnRepositoryDiff), and review names them from the thread's folder
//   (apps/mobile/src/state/reviewTurnDiffs.ts reviewTurnDiffText).
// The patch is parsed here so the WebKit page receives bounded, structured hunks, not megabytes of text.
import { createHash } from "node:crypto";
import { ConnectionLost, Rejected } from "./rpc.mjs";

export const changesLimits = {
  turns: 100, // turns listed in a thread's summary
  files: 1000, // file entries in one response
  lineChars: 1000, // characters kept of one diff line
  fileLines: 1500, // diff lines sent inline for one file
  lines: 6000, // diff lines sent inline across one response
  chars: 512 * 1024, // characters sent inline across one response
  single: { fileLines: 5000, chars: 1024 * 1024 }, // one file loaded on its own ("Load diff")
  raw: 64 * 1024, // excerpt of a patch that could not be parsed
  cacheMs: 5 * 60 * 1000, // a parsed patch is kept this long for "Load diff"
  turnCount: 1_000_000,
  path: 4096,
};

const sum = (list, field) => list.reduce((total, item) => total + (Number.isSafeInteger(item?.[field]) && item[field] >= 0 ? item[field] : 0), 0);

// Totals for a checkpoint's file list, which may be a prefix when filesTotal is set
// (threadRepositories.ts changedFileTotals).
function fileTotals(checkpoint) {
  const files = Array.isArray(checkpoint.files) ? checkpoint.files.filter((f) => f && typeof f.path === "string") : [];
  const total = checkpoint.filesTotal;
  if (total && Number.isSafeInteger(total.count))
    return { files, count: total.count, additions: total.additions ?? 0, deletions: total.deletions ?? 0 };
  return { files, count: files.length, additions: sum(files, "additions"), deletions: sum(files, "deletions") };
}

// Whether the thread has changes, from the projection alone: the turns that changed files, newest
// first, and a summary for the entry point. The summary adds up the turns' own counts; the
// whole-thread patch nets them, so a line changed in two turns counts twice here.
export function threadChanges(p) {
  const checkpoints = Array.isArray(p?.checkpoints) ? p.checkpoints.filter((c) => c && typeof c === "object") : [];
  if (!checkpoints.length) return null;
  const repositoryScopes = new Map(
    (Array.isArray(p.checkpointScopes) ? p.checkpointScopes : [])
      .filter((s) => typeof s?.repositoryPath === "string")
      .map((s) => [s.id, s]),
  );
  const runStatus = new Map((Array.isArray(p.runs) ? p.runs : []).map((r) => [r?.id, r?.status]));
  const repositoriesByRun = new Map();
  for (const c of checkpoints) {
    if (!repositoryScopes.has(c.scopeId) || c.runId == null || c.status !== "ready") continue;
    const totals = fileTotals(c);
    if (!totals.count) continue;
    const list = repositoriesByRun.get(c.runId) ?? [];
    list.push({ scopeId: c.scopeId, ...totals });
    repositoriesByRun.set(c.runId, list);
  }
  const turns = [];
  const paths = new Set();
  let unlisted = 0, additions = 0, deletions = 0, latestTurnCount = 0;
  for (const c of checkpoints) {
    if (repositoryScopes.has(c.scopeId) || c.runId == null) continue;
    const turnCount = c.appRunOrdinal;
    if (!Number.isSafeInteger(turnCount) || turnCount < 1) continue;
    // A run missing from a bounded projection is assumed complete; T3 answers either way.
    const status = runStatus.get(c.runId);
    if ((status !== undefined && status !== "completed") || (c.status !== "ready" && c.status !== "missing")) continue;
    latestTurnCount = Math.max(latestTurnCount, turnCount);
    const sources = [
      ...(c.status === "ready" ? [{ scopeId: "", ...fileTotals(c) }] : []),
      ...(repositoriesByRun.get(c.runId) ?? []),
    ].filter((source) => source.count > 0);
    if (!sources.length) continue;
    const turn = { turnCount, fileCount: 0, additions: 0, deletions: 0 };
    for (const source of sources) {
      turn.fileCount += source.count;
      turn.additions += source.additions;
      turn.deletions += source.deletions;
      for (const f of source.files) paths.add(source.scopeId + "\0" + f.path);
      unlisted += Math.max(0, source.count - source.files.length);
    }
    additions += turn.additions;
    deletions += turn.deletions;
    turns.push(turn);
  }
  if (!turns.length || !latestTurnCount) return null;
  turns.sort((a, b) => b.turnCount - a.turnCount);
  const listed = turns.slice(0, changesLimits.turns);
  const revision = createHash("sha256").update(JSON.stringify(turns)).digest("hex").slice(0, 16);
  return {
    revision,
    latestTurnCount,
    fileCount: paths.size + unlisted,
    additions,
    deletions,
    turns: listed,
    ...(turns.length > listed.length ? { moreTurns: turns.length - listed.length } : {}),
  };
}

// ----- Unified diff parsing -----

const TRUNCATED = /(?:(?:\r?\n){1,2}|^)\[truncated\]\s*$/;
const QUOTED = /^"(?:[^"\\]|\\.)*"/;
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;
const escapes = { a: "\x07", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r", '"': '"', "\\": "\\" };

// Git C-quotes a path holding special characters; octal escapes are UTF-8 bytes.
export function unquotePath(token) {
  if (token.length < 2 || token[0] !== '"' || token.at(-1) !== '"') return token;
  let out = "", bytes = [];
  const flush = () => {
    if (bytes.length) out += Buffer.from(bytes).toString("utf8");
    bytes = [];
  };
  const body = token.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "\\") {
      flush();
      out += body[i];
      continue;
    }
    const octal = /^[0-3][0-7]{2}/.exec(body.slice(i + 1, i + 4));
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      i += 3;
      continue;
    }
    flush();
    out += escapes[body[i + 1]] ?? body[i + 1] ?? "";
    i += 1;
  }
  flush();
  return out;
}

function sidePath(token, prefix) {
  const path = unquotePath(token);
  if (path === "/dev/null") return null;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

// "diff --git a/x b/y": an unchanged name repeats, which settles where a name holding " b/" ends
// (as apps/mobile/src/state/reviewTurnDiffs.ts gitHeaderPaths).
function headerPaths(rest) {
  let a, b;
  if (rest.startsWith('"')) {
    const m = QUOTED.exec(rest);
    if (!m || rest[m[0].length] !== " ") return null;
    [a, b] = [m[0], rest.slice(m[0].length + 1)];
  } else {
    const middle = (rest.length - 1) / 2;
    if (Number.isInteger(middle) && rest.startsWith("a/") && rest.startsWith(" b/", middle) &&
        rest.slice(2, middle) === rest.slice(middle + 3)) {
      [a, b] = [rest.slice(0, middle), rest.slice(middle + 1)];
    } else {
      const m = /^(a\/.*?) ("(?:[^"\\]|\\.)*"|b\/.*)$/.exec(rest);
      if (!m) return null;
      [a, b] = [m[1], m[2]];
    }
  }
  return [sidePath(a, "a/"), sidePath(b, "b/")];
}

// "--- a/x" and "+++ b/x" end with a tab when the name holds a space; a plain diff puts a
// timestamp after the tab. Git quotes a name that holds a tab, so the name ends at the first one.
function markerPath(line, prefix) {
  return sidePath(line.slice(4).split("\t")[0], prefix);
}

function binaryPaths(line) {
  const m = /^Binary files ("(?:[^"\\]|\\.)*"|.+?) and ("(?:[^"\\]|\\.)*"|.+) differ$/.exec(line);
  return m ? [sidePath(m[1], "a/"), sidePath(m[2], "b/")] : null;
}

function newFile() {
  return {
    oldPath: null, newPath: null, header: null, added: false, deleted: false, renamed: false, copied: false,
    binary: false, oldMode: null, newMode: null, hunks: [], additions: 0, deletions: 0, partial: false,
  };
}

// Parses one unified patch (git's format, or plain ---/+++ files). Each hunk keeps its lines with
// their leading " ", "+", "-" or "\" so nothing is lost; counts follow the hunk header, so a
// content line that looks like a header stays content.
export function parsePatch(text) {
  const source = typeof text === "string" ? text : "";
  const marker = TRUNCATED.exec(source);
  const body = marker ? source.slice(0, marker.index) : source;
  const lines = body.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const files = [];
  let file = null, hunk = null, oldLeft = 0, newLeft = 0, header = false;
  const start = () => {
    file = newFile();
    files.push(file);
    hunk = null;
    header = true;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (hunk && line.startsWith("\\")) {
      hunk.lines.push(line);
      continue;
    }
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      const kind = line[0];
      if (kind === " " || line === "") {
        hunk.lines.push(line === "" ? " " : line);
        oldLeft--;
        newLeft--;
        continue;
      }
      if (kind === "+") {
        hunk.lines.push(line);
        file.additions++;
        newLeft--;
        continue;
      }
      if (kind === "-") {
        hunk.lines.push(line);
        file.deletions++;
        oldLeft--;
        continue;
      }
    }
    hunk = null;
    if (line.startsWith("diff --git ")) {
      start();
      file.header = headerPaths(line.slice("diff --git ".length));
      continue;
    }
    const range = HUNK.exec(line);
    if (range && file) {
      header = false;
      const count = (value) => (value === undefined ? 1 : Number(value));
      hunk = {
        oldStart: Number(range[1]), oldLines: count(range[2]),
        newStart: Number(range[3]), newLines: count(range[4]),
        section: range[5] ?? "", lines: [],
      };
      oldLeft = hunk.oldLines;
      newLeft = hunk.newLines;
      file.hunks.push(hunk);
      continue;
    }
    // A plain unified diff starts its file at "--- " followed by "+++ ".
    if (line.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ") && (!file || !header)) start();
    if (!file || !header) continue;
    if (line.startsWith("--- ")) file.oldPath = markerPath(line, "a/") ?? file.oldPath, file.added ||= line === "--- /dev/null";
    else if (line.startsWith("+++ ")) file.newPath = markerPath(line, "b/") ?? file.newPath, file.deleted ||= line === "+++ /dev/null";
    else if (line.startsWith("new file mode ")) file.added = true, file.newMode = line.slice(14);
    else if (line.startsWith("deleted file mode ")) file.deleted = true, file.oldMode = line.slice(18);
    else if (line.startsWith("old mode ")) file.oldMode = line.slice(9);
    else if (line.startsWith("new mode ")) file.newMode = line.slice(9);
    else if (line.startsWith("rename from ")) file.renamed = true, file.oldPath = unquotePath(line.slice(12));
    else if (line.startsWith("rename to ")) file.renamed = true, file.newPath = unquotePath(line.slice(10));
    else if (line.startsWith("copy from ")) file.copied = true, file.oldPath = unquotePath(line.slice(10));
    else if (line.startsWith("copy to ")) file.copied = true, file.newPath = unquotePath(line.slice(8));
    else if (line === "GIT binary patch") file.binary = true, header = false;
    else if (line.startsWith("Binary files ")) {
      file.binary = true;
      const sides = binaryPaths(line);
      if (sides) {
        file.oldPath ??= sides[0];
        file.newPath ??= sides[1];
        file.added ||= sides[0] === null;
        file.deleted ||= sides[1] === null;
      }
    }
  }
  if (marker && files.length) files.at(-1).partial = true;
  else if (hunk && (oldLeft > 0 || newLeft > 0)) file.partial = true;
  return { files: files.map(finishFile).filter(Boolean), truncated: Boolean(marker) };
}

function finishFile(f) {
  const [headerOld, headerNew] = f.header ?? [null, null];
  const oldPath = f.oldPath ?? (f.added ? null : headerOld);
  const newPath = f.newPath ?? (f.deleted ? null : headerNew);
  const path = newPath ?? oldPath;
  if (!path) return null;
  const status = f.added ? "added" : f.deleted ? "deleted" : f.renamed ? "renamed" : f.copied ? "copied" : "modified";
  return {
    path,
    oldPath: (status === "renamed" || status === "copied") && oldPath && oldPath !== path ? oldPath : null,
    status,
    additions: f.additions,
    deletions: f.deletions,
    binary: f.binary,
    mode: !f.added && !f.deleted && f.oldMode && f.newMode && f.oldMode !== f.newMode ? [f.oldMode, f.newMode] : null,
    hunks: f.hunks,
    partial: f.partial,
  };
}

// The thread folder's own patch first, then each tracked repository's, its paths named from the
// thread's folder.
export function checkpointPatch(result) {
  if (!result || typeof result !== "object" || typeof result.diff !== "string")
    throw new Error("T3 returned an unexpected diff.");
  const own = parsePatch(result.diff);
  const files = [...own.files];
  let truncated = own.truncated, text = result.diff.trim() ? result.diff : "";
  for (const repo of Array.isArray(result.repositories) ? result.repositories : []) {
    if (typeof repo?.diff !== "string") continue;
    const parsed = parsePatch(repo.diff);
    truncated ||= parsed.truncated;
    if (repo.diff.trim()) text ||= repo.diff;
    const folder = typeof repo.relativePath === "string" && repo.relativePath !== "." ? repo.relativePath.replace(/\/+$/, "") : "";
    const name = typeof repo.name === "string" ? repo.name : null;
    for (const f of parsed.files)
      files.push({
        ...f,
        path: folder ? folder + "/" + f.path : f.path,
        oldPath: f.oldPath && folder ? folder + "/" + f.oldPath : f.oldPath,
        ...(name ? { repository: name } : {}),
      });
  }
  return { files, truncated, text };
}

// ----- Bounded output for the page -----

function clipLine(line, max) {
  if (line.length <= max) return [line, false];
  let end = max;
  const code = line.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return [line.slice(0, end), true];
}

// File metadata always; hunks while the budget lasts. A file over its own cap keeps a prefix
// ("cut"); a file past the response budget keeps none ("withheld") and can be loaded on its own.
function boundedFile(f, budget, fileLines) {
  const lineCount = f.hunks.reduce((n, h) => n + h.lines.length, 0);
  const charCount = f.hunks.reduce((n, h) => n + h.lines.reduce((c, l) => c + l.length, 0), 0);
  const out = {
    path: f.path,
    oldPath: f.oldPath,
    status: f.status,
    additions: f.additions,
    deletions: f.deletions,
    ...(f.binary ? { binary: true } : {}),
    ...(f.mode ? { mode: f.mode } : {}),
    ...(f.repository ? { repository: f.repository } : {}),
    ...(f.partial ? { partial: true } : {}),
    lineCount,
    charCount,
  };
  if (!f.hunks.length) return { ...out, hunks: [] };
  if (budget.lines <= 0 || budget.chars <= 0) return { ...out, withheld: true };
  let room = Math.min(fileLines, budget.lines);
  const hunks = [];
  let cut = false;
  for (const h of f.hunks) {
    if (room <= 0 || budget.chars <= 0) {
      cut = true;
      break;
    }
    const lines = [], long = [];
    for (const raw of h.lines) {
      if (room <= 0 || budget.chars <= 0) {
        cut = true;
        break;
      }
      const [line, clipped] = clipLine(raw, changesLimits.lineChars);
      if (clipped) long.push(lines.length);
      lines.push(line);
      room--;
      budget.lines--;
      budget.chars -= line.length + 1;
    }
    hunks.push({
      oldStart: h.oldStart, oldLines: h.oldLines, newStart: h.newStart, newLines: h.newLines,
      section: clipLine(h.section, 240)[0], lines, ...(long.length ? { long } : {}),
    });
  }
  return { ...out, hunks, ...(cut ? { cut: true } : {}) };
}

export function boundedChanges(patch, range) {
  const budget = { lines: changesLimits.lines, chars: changesLimits.chars };
  const listed = patch.files.slice(0, changesLimits.files);
  const files = listed.map((f) => boundedFile(f, budget, changesLimits.fileLines));
  const unparsed = !patch.files.length && patch.text;
  return {
    fromTurnCount: range.fromTurnCount,
    toTurnCount: range.toTurnCount,
    fileCount: patch.files.length,
    additions: sum(patch.files, "additions"),
    deletions: sum(patch.files, "deletions"),
    truncated: patch.truncated,
    files,
    ...(patch.files.length > listed.length ? { moreFiles: patch.files.length - listed.length } : {}),
    ...(unparsed ? { raw: clipLine(patch.text.replace(TRUNCATED, ""), changesLimits.raw)[0],
      ...(patch.text.length > changesLimits.raw ? { rawCut: true } : {}) } : {}),
  };
}

export function boundedFileChanges(patch, range, wanted) {
  const f = patch.files.find((file) => file.path === wanted);
  if (!f) throw new Error("This file is no longer in the diff. Refresh the changes.");
  const budget = { lines: changesLimits.single.fileLines, chars: changesLimits.single.chars };
  return {
    fromTurnCount: range.fromTurnCount,
    toTurnCount: range.toTurnCount,
    file: boundedFile(f, budget, changesLimits.single.fileLines),
  };
}

function turnCountArg(value, min) {
  return Number.isSafeInteger(value) && value >= min && value <= changesLimits.turnCount;
}

export function makeChanges({ scoped, connect }) {
  // One parsed patch, so "Load diff" for a large file reads it again without another git diff.
  let cache = null;

  async function fetchPatch(e, a, range) {
    const sock = await connect(e);
    const full = range.fromTurnCount === 0;
    let result;
    try {
      result = full
        ? await sock.call("orchestration.getFullThreadDiff", {
          threadId: a.threadId, toTurnCount: range.toTurnCount, ignoreWhitespace: false,
        })
        : await sock.call("orchestration.getTurnDiff", {
          threadId: a.threadId, fromTurnCount: range.fromTurnCount, toTurnCount: range.toTurnCount, ignoreWhitespace: false,
        });
    } catch (error) {
      // The server's own words for a diff it could not build (apps/server/src/ws.ts:2131-2150).
      if (error instanceof Rejected && /Get(?:Turn|FullThread)DiffError/.test(error.message))
        throw new Error(full ? "Failed to load full thread diff." : "Failed to load turn diff.");
      if (error instanceof ConnectionLost) throw new Error("The connection to T3 was interrupted. Try again.");
      throw error;
    }
    if (result?.threadId !== undefined && result.threadId !== a.threadId)
      throw new Error("T3 returned a diff for another thread.");
    return checkpointPatch(result);
  }

  async function changes(a) {
    const e = scoped(a);
    if (!a.threadId || !e.rows.has(a.threadId))
      throw new Error("Select an available thread.");
    const fromTurnCount = a.fromTurnCount ?? 0;
    if (!turnCountArg(fromTurnCount, 0) || !turnCountArg(a.toTurnCount, 1) || fromTurnCount >= a.toTurnCount)
      throw new Error("Select a valid range of turns.");
    if (a.path !== undefined && (typeof a.path !== "string" || !a.path || a.path.length > changesLimits.path))
      throw new Error("Select a changed file.");
    const range = { fromTurnCount, toTurnCount: a.toTurnCount };
    const cacheKey = JSON.stringify([e.id, a.threadId, fromTurnCount, a.toTurnCount]);
    let patch;
    if (a.path !== undefined && cache?.key === cacheKey && Date.now() - cache.at < changesLimits.cacheMs) patch = cache.patch;
    else {
      patch = await fetchPatch(e, a, range);
      cache = { key: cacheKey, at: Date.now(), patch };
    }
    return a.path === undefined ? boundedChanges(patch, range) : boundedFileChanges(patch, range, a.path);
  }

  return { changes, clear: () => (cache = null) };
}
