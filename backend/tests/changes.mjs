import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  boundedChanges, boundedFileChanges, changesLimits, checkpointPatch, parsePatch, threadChanges, unquotePath,
} from "../changes.mjs";
import { detail } from "../model.mjs";

const patch = (...lines) => lines.join("\n") + "\n";
const checkpoint = (id, runId, appRunOrdinal, files, extra = {}) => ({
  id, scopeId: "root", runId, appRunOrdinal, ordinalWithinScope: appRunOrdinal ?? 0, status: "ready", files, ...extra,
});
const file = (path, additions, deletions) => ({ path, kind: "modified", additions, deletions });

test("the projection says whether a thread has changes, newest turn first", () => {
  const p = {
    runs: [{ id: "r1", status: "completed" }, { id: "r2", status: "completed" }, { id: "r3", status: "completed" },
      { id: "r4", status: "interrupted" }],
    checkpointScopes: [{ id: "root", kind: "root_run", parentScopeId: null }],
    checkpoints: [
      checkpoint("c0", null, null, []),
      checkpoint("c1", "r1", 1, [file("a.js", 3, 1)]),
      checkpoint("c2", "r2", 2, []),
      checkpoint("c3", "r3", 3, [file("a.js", 2, 2), file("b.md", 4, 0)]),
      // T3 diffs only completed runs (CheckpointDiffQuery.ts), so an interrupted turn is not offered.
      checkpoint("c4", "r4", 4, [file("c.txt", 1, 0)]),
    ],
  };
  const changes = threadChanges(p);
  assert.equal(changes.latestTurnCount, 3);
  assert.deepEqual(changes.turns, [
    { turnCount: 3, fileCount: 2, additions: 6, deletions: 2 },
    { turnCount: 1, fileCount: 1, additions: 3, deletions: 1 },
  ]);
  // Distinct files across turns; their line counts add up.
  assert.deepEqual([changes.fileCount, changes.additions, changes.deletions], [2, 9, 3]);
  assert.match(changes.revision, /^[0-9a-f]{16}$/);
  // detail() carries it, and the revision is stable until a turn's changes differ.
  assert.deepEqual(detail({ projection: { ...p, messages: [] } }).changes, changes);
  assert.equal(threadChanges(structuredClone(p)).revision, changes.revision);
  const later = structuredClone(p);
  later.runs.push({ id: "r5", status: "completed" });
  later.checkpoints.push(checkpoint("c5", "r5", 5, []));
  assert.equal(threadChanges(later).revision, changes.revision, "a turn without changes keeps the revision");
  assert.equal(threadChanges(later).latestTurnCount, 5);
  later.checkpoints.push(checkpoint("c6", "r6", 6, [file("d.js", 1, 1)]));
  assert.notEqual(threadChanges(later).revision, changes.revision);

  // No changed files, no checkpoints, or no completed run: no Changes entry.
  assert.equal(threadChanges({ ...p, checkpoints: p.checkpoints.slice(0, 3).map((c) => ({ ...c, files: [] })) }), null);
  assert.equal(threadChanges({}), null);
  assert.equal(threadChanges({ runs: [{ id: "r4", status: "failed" }], checkpoints: [checkpoint("c4", "r4", 1, [file("x", 1, 0)])] }), null);
  // A checkpoint whose snapshot failed shows nothing; a run outside a bounded projection counts.
  assert.equal(threadChanges({ checkpoints: [checkpoint("e", "rx", 1, [file("x", 1, 0)], { status: "error" })] }), null);
  assert.equal(threadChanges({ checkpoints: [checkpoint("u", "ru", 1, [file("x", 1, 0)])] }).latestTurnCount, 1);
});

test("file totals and tracked repositories count toward a turn", () => {
  const changes = threadChanges({
    runs: [{ id: "r1", status: "completed" }, { id: "r2", status: "completed" }],
    checkpointScopes: [
      { id: "root", kind: "root_run", parentScopeId: null },
      { id: "lib", kind: "manual", parentScopeId: "root", repositoryPath: "/work/lib" },
    ],
    checkpoints: [
      // A prefix of the files, with totals for the full list (OrchestrationV2CheckpointFileTotals).
      checkpoint("c1", "r1", 1, [file("a.js", 1, 0)], { filesTotal: { count: 30, additions: 300, deletions: 7 } }),
      // A plain folder holding a repository: no ready checkpoint of its own, yet the turn changed files.
      checkpoint("c2", "r2", 2, [], { status: "missing" }),
      { id: "l2", scopeId: "lib", runId: "r2", appRunOrdinal: null, ordinalWithinScope: 1, status: "ready",
        files: [file("index.js", 5, 2)] },
    ],
  });
  assert.deepEqual(changes.turns, [
    { turnCount: 2, fileCount: 1, additions: 5, deletions: 2 },
    { turnCount: 1, fileCount: 30, additions: 300, deletions: 7 },
  ]);
  assert.deepEqual([changes.fileCount, changes.additions, changes.deletions, changes.latestTurnCount], [31, 305, 9, 2]);
});

test("unified diffs parse into files and hunks, including renames, binary, new and deleted files", () => {
  const { files, truncated } = parsePatch(patch(
    "diff --git a/src/app.js b/src/app.js",
    "index 1111111..2222222 100644",
    "--- a/src/app.js",
    "+++ b/src/app.js",
    "@@ -1,3 +1,4 @@ function main() {",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 3;",
    "+const c = 4;",
    "",
    "diff --git a/old name.txt b/new name.txt",
    "similarity index 90%",
    "rename from old name.txt",
    "rename to new name.txt",
    "index 3333333..4444444 100644",
    "--- a/old name.txt\t",
    "+++ b/new name.txt\t",
    "@@ -1 +1 @@",
    "-hello",
    "+hello world",
    "\\ No newline at end of file",
    "diff --git a/moved.js b/lib/moved.js",
    "similarity index 100%",
    "rename from moved.js",
    "rename to lib/moved.js",
    "diff --git a/img.png b/img.png",
    "new file mode 100644",
    "index 0000000..5555555",
    "Binary files /dev/null and b/img.png differ",
    "diff --git a/gone.txt b/gone.txt",
    "deleted file mode 100644",
    "index 6666666..0000000",
    "--- a/gone.txt",
    "+++ /dev/null",
    "@@ -1,2 +0,0 @@",
    "-x",
    "-y",
    'diff --git "a/caf\\303\\251 \\"q\\".txt" "b/caf\\303\\251 \\"q\\".txt"',
    "new file mode 100755",
    "index 0000000..7777777",
    "--- /dev/null",
    '+++ "b/caf\\303\\251 \\"q\\".txt"',
    "@@ -0,0 +1,2 @@",
    "+--- not a header",
    "++++ nor this",
    "diff --git a/run.sh b/run.sh",
    "old mode 100644",
    "new mode 100755",
    "diff --git a/a b/a b b/a b/a b",
    "index 8888888..9999999 100644",
    "GIT binary patch",
    "literal 3",
    "KcmZ>B0000",
    "",
  ));
  assert.equal(truncated, false);
  const rows = files.map((f) => [f.path, f.oldPath, f.status, f.additions, f.deletions, f.binary, f.mode, f.hunks.length]);
  assert.deepEqual(rows, [
    ["src/app.js", null, "modified", 2, 1, false, null, 1],
    ["new name.txt", "old name.txt", "renamed", 1, 1, false, null, 1],
    ["lib/moved.js", "moved.js", "renamed", 0, 0, false, null, 0],
    ["img.png", null, "added", 0, 0, true, null, 0],
    ["gone.txt", null, "deleted", 0, 2, false, null, 1],
    ['café "q".txt', null, "added", 2, 0, false, null, 1],
    ["run.sh", null, "modified", 0, 0, false, ["100644", "100755"], 0],
    ["a b/a b", null, "modified", 0, 0, true, null, 0],
  ]);
  // Hunks keep their header numbers, section heading and prefixed lines; a blank context line stays one.
  assert.deepEqual(files[0].hunks[0], {
    oldStart: 1, oldLines: 3, newStart: 1, newLines: 4, section: "function main() {",
    lines: [" const a = 1;", "-const b = 2;", "+const b = 3;", "+const c = 4;", " "],
  });
  assert.deepEqual(files[1].hunks[0].lines, ["-hello", "+hello world", "\\ No newline at end of file"]);
  // Lines that look like file headers inside a hunk are content.
  assert.deepEqual(files[5].hunks[0].lines, ["+--- not a header", "++++ nor this"]);
  assert.equal(unquotePath('"tab\\there\\\\"'), "tab\there\\");
});

test("plain unified diffs and the server's truncation marker", () => {
  const plain = parsePatch(patch(
    "--- notes.txt\t2026-11-28 10:00:00.000000000 +0000",
    "+++ notes.txt\t2026-11-28 10:05:00.000000000 +0000",
    "@@ -1 +1,2 @@",
    " one",
    "+two",
  ));
  assert.deepEqual(plain.files.map((f) => [f.path, f.status, f.additions]), [["notes.txt", "modified", 1]]);

  // T3 ends a patch it cut off at its size limit with "\n\n[truncated]" (checkpointDiff.ts).
  const cut = parsePatch(patch(
    "diff --git a/a.js b/a.js",
    "--- a/a.js",
    "+++ b/a.js",
    "@@ -1,2 +1,2 @@",
    " keep",
    "-old",
    "+new",
    "diff --git a/b.js b/b.js",
    "--- a/b.js",
    "+++ b/b.js",
    "@@ -1,9 +1,9 @@",
    "-par",
  ).trimEnd() + "\n\n[truncated]");
  assert.equal(cut.truncated, true);
  assert.deepEqual(cut.files.map((f) => [f.path, f.partial]), [["a.js", false], ["b.js", true]]);
  assert.deepEqual(parsePatch("").files, []);
  assert.equal(parsePatch("[truncated]").truncated, true);
});

test("tracked repositories' files are named from the thread's folder", () => {
  const result = checkpointPatch({
    threadId: "t", fromTurnCount: 0, toTurnCount: 2,
    diff: patch("diff --git a/a.js b/a.js", "--- a/a.js", "+++ b/a.js", "@@ -1 +1 @@", "-a", "+b"),
    repositories: [
      { name: "lib", repositoryPath: "/w/lib", relativePath: "packages/lib", diff: patch(
        "diff --git a/x.js b/y.js", "similarity index 50%", "rename from x.js", "rename to y.js",
        "--- a/x.js", "+++ b/y.js", "@@ -1 +1 @@", "-1", "+2") },
      { name: "same", repositoryPath: "/w", relativePath: ".", diff: patch(
        "diff --git a/z.js b/z.js", "--- a/z.js", "+++ b/z.js", "@@ -1 +1 @@", "-1", "+2").trimEnd() + "\n\n[truncated]" },
    ],
  });
  assert.equal(result.truncated, true);
  assert.deepEqual(result.files.map((f) => [f.path, f.oldPath, f.repository ?? null]), [
    ["a.js", null, null], ["packages/lib/y.js", "packages/lib/x.js", "lib"], ["z.js", null, "same"],
  ]);
  assert.throws(() => checkpointPatch({ diff: 5 }), /unexpected diff/);
});

test("responses stay bounded: long lines, large files, the line budget and the file count", () => {
  const range = { fromTurnCount: 0, toTurnCount: 4 };
  const big = (name, count, width = 10) => [
    `diff --git a/${name} b/${name}`, `--- a/${name}`, `+++ b/${name}`, `@@ -0,0 +1,${count} @@`,
    ...Array.from({ length: count }, (_, i) => "+" + String(i).padEnd(width, "x")),
  ];
  const text = patch(
    ...big("wide.txt", 2, changesLimits.lineChars + 50),
    ...big("huge.txt", changesLimits.fileLines + 10),
    ...big("two.txt", changesLimits.fileLines),
    ...big("three.txt", changesLimits.fileLines),
    ...big("four.txt", changesLimits.fileLines),
    ...big("after.txt", 5),
  );
  const result = boundedChanges(checkpointPatch({ diff: text }), range);
  assert.equal(result.fileCount, 6);
  assert.equal(result.additions, 2 + changesLimits.fileLines * 4 + 10 + 5);
  const [wide, huge, two, three, four, after] = result.files;
  // A long line keeps its first lineChars characters and is marked.
  assert.equal(wide.hunks[0].lines[0].length, changesLimits.lineChars);
  assert.deepEqual(wide.hunks[0].long, [0, 1]);
  // One file sends at most fileLines lines; the response at most `lines` in all.
  assert.equal(huge.hunks[0].lines.length, changesLimits.fileLines);
  assert.equal(huge.cut, true);
  assert.equal(huge.lineCount, changesLimits.fileLines + 10);
  assert.deepEqual([two.cut, three.cut], [undefined, undefined]);
  assert.equal(four.cut, true);
  assert.equal(2 + changesLimits.fileLines * 3 + four.hunks[0].lines.length, changesLimits.lines);
  assert.equal(after.withheld, true);
  assert.equal(after.hunks, undefined);
  assert.equal(after.additions, 5);
  assert.ok(JSON.stringify(result).length < changesLimits.chars + 64 * 1024);

  // A withheld or cut file loads on its own with a larger cap.
  const single = boundedFileChanges(checkpointPatch({ diff: text }), range, "huge.txt").file;
  assert.equal(single.hunks[0].lines.length, changesLimits.fileLines + 10);
  assert.equal(single.cut, undefined);
  assert.throws(() => boundedFileChanges(checkpointPatch({ diff: text }), range, "nope"), /no longer in the diff/);

  // The file list itself is capped.
  const many = Array.from({ length: changesLimits.files + 3 }, (_, i) => patch(`diff --git a/f${i} b/f${i}`, "new file mode 100644", `Binary files /dev/null and b/f${i} differ`)).join("");
  const listed = boundedChanges(checkpointPatch({ diff: many }), range);
  assert.equal(listed.files.length, changesLimits.files);
  assert.equal(listed.moreFiles, 3);

  // Text that is not a patch is shown raw, bounded.
  const raw = boundedChanges(checkpointPatch({ diff: "x".repeat(changesLimits.raw + 10) }), range);
  assert.deepEqual([raw.files.length, raw.raw.length, raw.rawCut], [0, changesLimits.raw, true]);
});

async function backend() {
  const dir = await mkdtemp(join(tmpdir(), "panel-changes-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(join(dir, "environments.json"), JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]));
  const fixture = fileURLToPath(new URL("./mock-changes.mjs", import.meta.url));
  const script = fileURLToPath(new URL("../backend.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--import", fixture, script], {
    env: { ...process.env, T3_EDGE_DATA_DIR: dir },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const calls = new Map();
  const write = (data) => child.stdin.write(JSON.stringify(data) + "\n");
  createInterface({ input: child.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.event === "credential")
      return write({ credentialResult: m.id, value: JSON.stringify({ origin, name: "fixture", value: "fixture" }) });
    if (m.event) return;
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });
  return {
    invoke: (op, args) => new Promise((resolve, reject) => {
      const id = randomUUID();
      calls.set(id, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.result)));
      write({ id, op, args });
    }),
    async log() {
      try {
        return (await readFile(join(dir, "calls.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
      } catch { return []; }
    },
    async close() {
      const exited = once(child, "exit");
      child.stdin.end();
      await exited;
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test("the changes operation asks T3 for the thread's or one turn's diff and returns parsed files", async () => {
  const b = await backend();
  try {
    await b.invoke("snapshot", { waitForConnections: true });
    const work = { environmentId: "test", threadId: "work" };
    const thread = await b.invoke("thread", work);
    assert.deepEqual([thread.changes.latestTurnCount, thread.changes.fileCount, thread.changes.turns.map((t) => t.turnCount)], [3, 2, [3, 1]]);
    assert.equal((await b.invoke("thread", { environmentId: "test", threadId: "quiet" })).changes, null);

    // Whole thread: from turn 0, through the full-thread method, as T3's clients ask.
    const all = await b.invoke("changes", { ...work, toTurnCount: 3 });
    assert.deepEqual([all.fromTurnCount, all.toTurnCount, all.fileCount, all.additions, all.deletions, all.truncated], [0, 3, 3, 8, 2, false]);
    assert.deepEqual(all.files.map((f) => [f.path, f.status, f.additions, f.deletions, f.repository ?? null]), [
      ["README.md", "added", 4, 0, null], ["src/app.js", "modified", 3, 1, null], ["lib/index.js", "modified", 1, 1, "lib"],
    ]);
    assert.deepEqual(all.files[1].hunks[0], {
      oldStart: 1, oldLines: 3, newStart: 1, newLines: 5, section: "function main() {",
      lines: [" const a = 1;", "-const b = 2;", "+const b = 3;", "+const c = 4;", "+const d = 5;", " return a;"],
    });
    // One turn; the first turn starts at 0 and so also uses the full-thread method.
    const turn = await b.invoke("changes", { ...work, fromTurnCount: 2, toTurnCount: 3 });
    assert.deepEqual(turn.files.map((f) => f.path), ["src/app.js"]);
    // A file loaded on its own reuses the parsed patch.
    const before = (await b.log()).length;
    const one = await b.invoke("changes", { ...work, fromTurnCount: 2, toTurnCount: 3, path: "src/app.js" });
    assert.deepEqual(one.file.hunks[0].lines, ["-const b = 2;", "+const b = 3;", " return a;"]);
    assert.equal((await b.log()).length, before);
    await assert.rejects(b.invoke("changes", { ...work, fromTurnCount: 2, toTurnCount: 3, path: "missing.js" }), /no longer in the diff/);
    await assert.rejects(b.invoke("changes", { ...work, fromTurnCount: 0, toTurnCount: 1 }), /^Error: Failed to load full thread diff\.$/);

    // Read-only, so a subagent's changes can be reviewed too.
    const kid = await b.invoke("changes", { environmentId: "test", threadId: "kid", toTurnCount: 1 });
    assert.deepEqual([kid.fileCount, kid.files, kid.truncated], [0, [], false]);

    assert.deepEqual((await b.log()).map((c) => [c.method, c.payload]), [
      ["orchestration.getFullThreadDiff", { threadId: "work", toTurnCount: 3, ignoreWhitespace: false }],
      ["orchestration.getTurnDiff", { threadId: "work", fromTurnCount: 2, toTurnCount: 3, ignoreWhitespace: false }],
      ["orchestration.getFullThreadDiff", { threadId: "work", toTurnCount: 1, ignoreWhitespace: false }],
      ["orchestration.getFullThreadDiff", { threadId: "kid", toTurnCount: 1, ignoreWhitespace: false }],
    ]);

    // T3's refusal and a dropped connection read as errors.
    await assert.rejects(b.invoke("changes", { ...work, fromTurnCount: 5, toTurnCount: 6 }), /^Error: Failed to load turn diff\.$/);
    await assert.rejects(b.invoke("changes", { ...work, toTurnCount: 9 }), /connection to T3 was interrupted/);
    // Malformed requests never reach T3.
    const sent = (await b.log()).length;
    for (const bad of [{ toTurnCount: 0 }, { toTurnCount: 2, fromTurnCount: 2 }, { toTurnCount: 1.5 }, { toTurnCount: "3" },
      { toTurnCount: 3, fromTurnCount: -1 }, { toTurnCount: 3, path: "" }])
      await assert.rejects(b.invoke("changes", { ...work, ...bad }), /Select a valid range|Select a changed file/);
    await assert.rejects(b.invoke("changes", { environmentId: "test", threadId: "nope", toTurnCount: 1 }), /Select an available thread/);
    assert.equal((await b.log()).length, sent);
  } finally {
    await b.close();
  }
});
