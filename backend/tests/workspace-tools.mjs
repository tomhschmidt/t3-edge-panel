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
  normalizeGitStatus,
  sanitizeMessage,
  validateDirectoryPath,
  validateRelativePath,
  workspaceToolsLimits,
} from "../workspace-tools.mjs";

test("path validation strictly blocks traversal, leading slashes, backslashes, drive prefixes and control chars", () => {
  assert.equal(validateDirectoryPath(undefined), "");
  assert.equal(validateDirectoryPath(""), "");
  assert.equal(validateDirectoryPath("backend"), "backend");
  assert.equal(validateDirectoryPath("backend/tests/"), "backend/tests");

  for (const bad of ["/", "/etc", "../secret", "a/../b", ".", "./a", "a//b", "a\\b", "C:foo", "a\0b", "a\nb"]) {
    assert.throws(() => validateDirectoryPath(bad), /Invalid directory path/, `should reject dir: ${JSON.stringify(bad)}`);
    assert.throws(() => validateRelativePath(bad), /Invalid file path|Select a file path/, `should reject file: ${JSON.stringify(bad)}`);
  }
  assert.throws(() => validateRelativePath(""), /Select a file path/);
  assert.throws(() => validateRelativePath("backend/"), /Invalid file path/);
  assert.equal(validateRelativePath("backend/workspace-tools.mjs"), "backend/workspace-tools.mjs");
});

test("sanitizeMessage and normalizeGitStatus never leak raw host filesystem paths", () => {
  const cwd = "/Users/alice/private/worktrees/wt-9";
  const redacted = sanitizeMessage(`Failed inside ${cwd} while reading /var/folders/xx/tmp`, cwd);
  assert.equal(redacted.includes("/Users/alice"), false);
  assert.equal(redacted.includes("/var/folders"), false);

  const status = normalizeGitStatus({
    isRepo: true,
    refName: "feat/demo",
    hasUpstream: true,
    aheadCount: 2,
    behindCount: 1,
    hasWorkingTreeChanges: true,
    workingTree: {
      rootPath: cwd,
      files: [{ path: "ui/panel.js", insertions: 12, deletions: 3 }],
      insertions: 12,
      deletions: 3,
    },
  });
  assert.equal(status.branch, "feat/demo");
  assert.equal(status.aheadCount, 2);
  assert.equal(status.behindCount, 1);
  assert.equal(status.changedFilesCount, 1);
  assert.deepEqual(status.files, [{ path: "ui/panel.js", status: "modified", additions: 12, deletions: 3 }]);
  assert.equal(JSON.stringify(status).includes("/Users/alice"), false);
  assert.equal("rootPath" in status, false);
});

test("files.list, files.read, git.status, git.pull, git.action, and unpair work end-to-end", async () => {
  const dir = await mkdtemp(join(tmpdir(), "panel-workspace-tools-"));
  const origin1 = "http://127.0.0.1:3773";
  const origin2 = "http://127.0.0.1:3774";
  await writeFile(
    join(dir, "environments.json"),
    JSON.stringify([
      { id: "test", origin: origin1, name: "Primary", threads: [] },
      { id: "secondary", origin: origin2, name: "Secondary", threads: [] },
    ]),
  );

  const fixture = fileURLToPath(new URL("./mock-workspace-tools.mjs", import.meta.url));
  const backend = fileURLToPath(new URL("../backend.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--import", fixture, backend], {
    env: { ...process.env, T3_EDGE_DATA_DIR: dir },
    stdio: ["pipe", "pipe", "inherit"],
  });

  const calls = new Map();
  const credentials = [];
  const write = (data) => child.stdin.write(JSON.stringify(data) + "\n");
  const invoke = (op, args = {}) =>
    new Promise((resolve, reject) => {
      const id = randomUUID();
      calls.set(id, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.result)));
      write({ id, op, args });
    });

  createInterface({ input: child.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.event === "credential") {
      credentials.push({ action: m.action, key: m.key });
      const origin = m.key.endsWith(":secondary") ? origin2 : origin1;
      return write({
        credentialResult: m.id,
        value: m.action === "get" ? JSON.stringify({ origin, name: "fixture", value: "fixture" }) : null,
      });
    }
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });

  const rpcLog = async () =>
    (await readFile(join(dir, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

  try {
    const snap = await invoke("snapshot", { waitForConnections: true });
    assert.equal(snap.environments.length, 2);
    assert.equal(snap.environments.every((e) => e.online), true);

    // 1. files.list resolves worktreePath on backend, sorts directories-first then alphabetically, leaks no cwd.
    const rootList = await invoke("files.list", { environmentId: "test", threadId: "wt-thread" });
    assert.equal(rootList.directoryPath, "");
    assert.deepEqual(
      rootList.entries.map((e) => `${e.kind}:${e.name}`),
      ["directory:backend", "directory:dist", "directory:ui", "file:package.json", "file:README.md"],
    );
    assert.equal(JSON.stringify(rootList).includes("/Users/secret"), false);

    // Subdirectory listing
    const subList = await invoke("files.list", {
      environmentId: "test",
      threadId: "wt-thread",
      directoryPath: "backend",
    });
    assert.equal(subList.directoryPath, "backend");
    assert.deepEqual(
      subList.entries.map((e) => `${e.kind}:${e.path}`),
      ["directory:backend/tests", "file:backend/backend.mjs", "file:backend/rpc.mjs"],
    );

    // Path traversal blocked before reaching server
    const beforeLogCount = (await rpcLog()).length;
    await assert.rejects(
      () => invoke("files.list", { environmentId: "test", threadId: "wt-thread", directoryPath: "../outside" }),
      /Invalid directory path/,
    );
    await assert.rejects(
      () => invoke("files.read", { environmentId: "test", threadId: "wt-thread", relativePath: "/etc/passwd" }),
      /Invalid file path/,
    );
    await assert.rejects(
      () => invoke("files.read", { environmentId: "test", threadId: "wt-thread", relativePath: "a/../../etc/passwd" }),
      /Invalid file path/,
    );
    assert.equal((await rpcLog()).length, beforeLogCount, "blocked paths never invoke upstream RPC");

    // 2. files.read normal, binary, truncated, missing
    const normalFile = await invoke("files.read", {
      environmentId: "test",
      threadId: "wt-thread",
      relativePath: "backend/rpc.mjs",
    });
    assert.equal(normalFile.binary, false);
    assert.equal(normalFile.truncated, false);
    assert.match(normalFile.contents, /export const ok = true/);
    assert.equal(JSON.stringify(normalFile).includes("/Users/secret"), false);

    const binaryFile = await invoke("files.read", {
      environmentId: "test",
      threadId: "wt-thread",
      relativePath: "assets/logo.png",
    });
    assert.deepEqual(binaryFile, {
      relativePath: "assets/logo.png",
      contents: "",
      byteLength: 0,
      truncated: false,
      binary: true,
    });

    const hugeFile = await invoke("files.read", {
      environmentId: "test",
      threadId: "wt-thread",
      relativePath: "logs/huge.txt",
    });
    assert.equal(hugeFile.binary, false);
    assert.equal(hugeFile.truncated, true);
    assert.ok(hugeFile.contents.split("\n").length <= workspaceToolsLimits.fileMaxLines);
    assert.ok(Buffer.byteLength(hugeFile.contents, "utf8") <= workspaceToolsLimits.fileMaxBytes);

    await assert.rejects(
      () => invoke("files.read", { environmentId: "test", threadId: "wt-thread", relativePath: "missing.txt" }),
      /File not found/,
    );

    // Read-only subagent CAN list and read files & git status
    const subagentFile = await invoke("files.read", {
      environmentId: "test",
      threadId: "subagent",
      relativePath: "README.md",
    });
    assert.equal(subagentFile.binary, false);

    // 3. git.status on worktree thread, root thread (>100 files bounded), and non-git thread
    const wtGit = await invoke("git.status", { environmentId: "test", threadId: "wt-thread" });
    assert.equal(wtGit.isRepo, true);
    assert.equal(wtGit.branch, "feat/workspace-tools");
    assert.equal(wtGit.aheadCount, 1);
    assert.equal(wtGit.behindCount, 2);
    assert.equal(wtGit.hasChanges, true);
    assert.equal(wtGit.changedFilesCount, 2);
    assert.equal(JSON.stringify(wtGit).includes("/Users/secret"), false);

    const rootGit = await invoke("git.status", { environmentId: "test", threadId: "root-thread" });
    assert.equal(rootGit.isRepo, true);
    assert.equal(rootGit.changedFilesCount, 120);
    assert.equal(rootGit.files.length, 100, "git file list is bounded to 100");
    assert.equal(rootGit.filesTruncated, true);
    assert.equal(JSON.stringify(rootGit).includes("/Users/secret"), false);

    const noGit = await invoke("git.status", { environmentId: "test", threadId: "non-git" });
    assert.equal(noGit.isRepo, false);

    // 4. git.pull succeeds & refreshes git status, rejects on read-only subagent, sanitizes host error
    const pullRes = await invoke("git.pull", { environmentId: "test", threadId: "wt-thread" });
    assert.equal(pullRes.status, "pulled");
    assert.equal(pullRes.git.behindCount, 0);
    assert.match(pullRes.summary, /Pulled latest changes/);

    const pullErr = await invoke("git.pull", { environmentId: "test", threadId: "root-thread" });
    assert.equal(pullErr.status, "rejected");
    assert.equal(pullErr.error.includes("/Users/secret"), false);

    await assert.rejects(
      () => invoke("git.pull", { environmentId: "test", threadId: "subagent" }),
      /read-only/,
    );

    // 5. git.action streams chunks, supports deterministic actionId, handles failure & read-only rejection
    const failAct = await invoke("git.action", {
      environmentId: "test",
      threadId: "wt-thread",
      action: "commit",
      commitMessage: "TRIGGER_FAIL",
      clientId: "cid-fail",
    });
    assert.equal(failAct.status, "rejected");
    assert.equal(failAct.error.includes("/Users/secret"), false, "action_failed redacts raw cwd");

    const okAct = await invoke("git.action", {
      environmentId: "test",
      threadId: "wt-thread",
      action: "commit_push_pr",
      commitMessage: "Add workspace tools",
      clientId: "cid-1",
    });
    assert.equal(okAct.status, "ok");
    assert.equal(okAct.result.commit.status, "created");
    assert.equal(okAct.result.push.status, "pushed");
    assert.equal(okAct.result.pr.number, 108);
    assert.equal(okAct.result.pr.url, "https://github.com/acme/panel/pull/108");
    assert.equal(okAct.git.hasChanges, false);
    assert.equal(okAct.git.aheadCount, 0);

    // Verify deterministic actionId sent to server
    const stackedCalls = (await rpcLog()).filter((c) => c.method === "git.runStackedAction");
    assert.equal(stackedCalls.length, 2);
    assert.equal(stackedCalls[1].payload.cwd, "/Users/secret/private/worktrees/wt-1");
    assert.equal(stackedCalls[1].payload.threadId, "wt-thread");
    assert.equal(stackedCalls[1].payload.projectId, "proj-1");
    assert.match(stackedCalls[1].payload.actionId, /^edge-git-[0-9a-f]{32}$/);

    // Invalid action & read-only subagent rejected
    await assert.rejects(
      () => invoke("git.action", { environmentId: "test", threadId: "wt-thread", action: "rebase" }),
      /valid Git action/,
    );
    await assert.rejects(
      () => invoke("git.action", { environmentId: "test", threadId: "subagent", action: "commit" }),
      /read-only/,
    );

    // 6. unpair closes socket, deletes Keychain credential, persists environments.json, keeps other env intact
    const unpairRes = await invoke("unpair", { environmentId: "secondary" });
    assert.deepEqual(unpairRes, { ok: true });
    assert.ok(
      credentials.some((c) => c.action === "delete" && c.key === "browser-session:secondary"),
      "unpair deletes Keychain credential for environment",
    );
    const closedEvents = (await rpcLog()).filter((c) => c.event === "socket.close" && c.envId === "secondary");
    assert.ok(closedEvents.length >= 1, "unpair closes active socket");

    const saved = JSON.parse(await readFile(join(dir, "environments.json"), "utf8"));
    assert.deepEqual(saved.map((e) => e.id), ["test"]);

    const afterSnap = await invoke("snapshot");
    assert.deepEqual(afterSnap.environments.map((e) => e.id), ["test"]);

    await assert.rejects(() => invoke("unpair", { environmentId: "secondary" }), /Select a paired environment/);
  } finally {
    child.stdin.end();
    await once(child, "exit");
    await rm(dir, { recursive: true, force: true });
  }
});
