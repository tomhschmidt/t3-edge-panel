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

async function startHarness(extraEnv = {}) {
  const dir = await mkdtemp(join(tmpdir(), "panel-composer-helpers-test-"));
  const origin = "http://127.0.0.1:3773";
  await writeFile(
    join(dir, "environments.json"),
    JSON.stringify([{ id: "test", origin, name: "Fixture", threads: [] }]),
  );
  const fixture = fileURLToPath(new URL("./mock-composer-helpers.mjs", import.meta.url));
  const backend = fileURLToPath(new URL("../backend.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--import", fixture, backend], {
    env: { ...process.env, T3_EDGE_DATA_DIR: dir, ...extraEnv },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const calls = new Map();
  const events = [];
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
      return write({
        credentialResult: m.id,
        value: JSON.stringify({ origin, name: "fixture", value: "fixture" }),
      });
    }
    if (m.event) {
      events.push(m);
      return;
    }
    calls.get(m.id)?.(m);
    calls.delete(m.id);
  });
  const readCalls = async () =>
    (await readFile(join(dir, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const close = async () => {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
    await rm(dir, { recursive: true, force: true });
  };
  return { invoke, readCalls, events, wait, close };
}

test("Prompt suggestions stream, filter by run/readOnly, bound text, clear on switch/disconnect, and composer.commands merges & strips paths", async () => {
  const h = await startHarness();
  try {
    const cold = await h.invoke("snapshot", { waitForConnections: true });
    assert.equal(cold.environments[0].online, true);

    // 1. Writable thread subscribes to prompt suggestions and exposes trimmed text once streamed.
    await h.invoke("thread", { environmentId: "test", threadId: "main" });
    await h.wait(60);
    const withSuggestion = await h.invoke("thread", { environmentId: "test", threadId: "main" });
    assert.deepEqual(withSuggestion.promptSuggestion, {
      runId: "r1",
      text: "Run the backend unit tests next",
    });

    // 2. Switching threads interrupts the previous suggestion subscription.
    const beforeSwitch = await h.readCalls();
    const mainSub = beforeSwitch.find(
      (c) => c.method === "orchestration.subscribePromptSuggestion" && c.payload?.threadId === "main",
    );
    assert.ok(mainSub, "should have subscribed to main prompt suggestion");

    await h.invoke("thread", { environmentId: "test", threadId: "busy" });
    await h.wait(60);
    const busyDetail = await h.invoke("thread", { environmentId: "test", threadId: "busy" });
    assert.equal(busyDetail.promptSuggestion, undefined, "active run must hide prompt suggestion");

    const afterSwitch = await h.readCalls();
    assert.ok(
      afterSwitch.some((c) => c.interrupt === mainSub.id),
      "switching threads must interrupt prior prompt suggestion stream",
    );

    // 3. Stale suggestion whose runId does not match latest completed run is omitted.
    await h.invoke("thread", { environmentId: "test", threadId: "stale" });
    await h.wait(60);
    const staleDetail = await h.invoke("thread", { environmentId: "test", threadId: "stale" });
    assert.equal(staleDetail.promptSuggestion, undefined, "stale run suggestion must be omitted");

    // 4. Cancelled-before-start queued run does not hide suggestion for the completed run.
    await h.invoke("thread", { environmentId: "test", threadId: "withdrawn" });
    await h.wait(60);
    const withdrawnDetail = await h.invoke("thread", { environmentId: "test", threadId: "withdrawn" });
    assert.deepEqual(withdrawnDetail.promptSuggestion, {
      runId: "r1",
      text: "Still valid after cancelled queued run",
    });

    // 5. Suggestion text is bounded to <= 1000 chars.
    await h.invoke("thread", { environmentId: "test", threadId: "longtext" });
    await h.wait(60);
    const longDetail = await h.invoke("thread", { environmentId: "test", threadId: "longtext" });
    assert.equal(longDetail.promptSuggestion?.text.length, 1000);

    // 6. Emitting null clears the suggestion.
    await h.invoke("thread", { environmentId: "test", threadId: "clearable" });
    await h.wait(50);
    assert.equal(
      (await h.invoke("thread", { environmentId: "test", threadId: "clearable" })).promptSuggestion?.text,
      "Temporary suggestion",
    );
    await h.wait(80);
    assert.equal(
      (await h.invoke("thread", { environmentId: "test", threadId: "clearable" })).promptSuggestion,
      undefined,
    );

    // 7. Read-only subagent does NOT subscribe to prompt suggestions.
    await h.invoke("thread", { environmentId: "test", threadId: "subagent" });
    await h.wait(50);
    const subDetail = await h.invoke("thread", { environmentId: "test", threadId: "subagent" });
    assert.equal(subDetail.promptSuggestion, undefined);
    const callsAfterSub = await h.readCalls();
    assert.equal(
      callsAfterSub.some(
        (c) => c.method === "orchestration.subscribePromptSuggestion" && c.payload?.threadId === "subagent",
      ),
      false,
    );

    // 8. Disconnect clears cached suggestion and reconnect re-subscribes cleanly.
    await h.invoke("thread", { environmentId: "test", threadId: "drop" });
    await h.wait(40);
    assert.equal(
      (await h.invoke("thread", { environmentId: "test", threadId: "drop" })).promptSuggestion?.text,
      "Before disconnect 1",
    );
    await h.wait(60);
    // Socket closed -> next getThread reconnects and re-subscribes.
    await h.invoke("thread", { environmentId: "test", threadId: "drop" });
    await h.wait(40);
    assert.equal(
      (await h.invoke("thread", { environmentId: "test", threadId: "drop" })).promptSuggestion?.text,
      "Before disconnect 2",
    );

    // 9. composer.commands merges provider + matching project workspaceSnapshot, filters disabled &
    //    userInvocable:false skills, deduplicates cleanly, and NEVER leaks raw paths or cwd.
    const alphaCatalog = await h.invoke("composer.commands", {
      environmentId: "test",
      threadId: "main",
    });
    assert.deepEqual(alphaCatalog.commands, [
      { name: "duplicate-cmd", description: "Alpha workspace override", hint: "alpha-hint" },
      { name: "alpha-only", description: "Alpha workspace command", hint: null },
      { name: "compact", description: "Compact thread context", hint: "[focus]" },
      { name: "plan", description: "Switch to plan mode", hint: null },
    ]);
    assert.deepEqual(alphaCatalog.skills, [
      {
        name: "alpha-skill",
        displayName: "Alpha Skill",
        description: "Workspace skill for Alpha",
        userInvocationOnly: false,
      },
      {
        name: "deploy",
        displayName: "Deploy App",
        description: "Deploy current branch",
        userInvocationOnly: true,
      },
    ]);
    const serializedAlpha = JSON.stringify(alphaCatalog);
    assert.equal(serializedAlpha.includes("/secret/"), false, "workspaceRoot/cwd must never leak");
    assert.equal(serializedAlpha.includes("/Users/alice"), false, "skill.path must never leak");
    assert.equal(serializedAlpha.includes("SKILL.md"), false, "skill file path must never leak");
    assert.equal(serializedAlpha.includes("disabled-skill"), false, "disabled skill must be excluded");
    assert.equal(serializedAlpha.includes("internal-only"), false, "userInvocable:false skill must be excluded");
    assert.equal(serializedAlpha.includes("workspace-override"), false, "workspace disabled override must win");

    // 10. Worktree thread resolves workspaceSnapshot by thread.worktreePath over project.workspaceRoot.
    const wtCatalog = await h.invoke("composer.commands", {
      environmentId: "test",
      threadId: "worktree",
    });
    assert.ok(wtCatalog.commands.some((c) => c.name === "wt-cmd" && c.hint === "<target>"));
    assert.ok(wtCatalog.skills.some((s) => s.name === "wt-skill"));
    assert.equal(wtCatalog.commands.some((c) => c.name === "alpha-only"), false);
    assert.equal(JSON.stringify(wtCatalog).includes("/secret/"), false);

    // 11. Explicit instanceId + projectId (New Thread screen without threadId) resolves that provider.
    const claudeCatalog = await h.invoke("composer.commands", {
      environmentId: "test",
      projectId: "proj-a",
      instanceId: "claude-1",
    });
    assert.deepEqual(claudeCatalog.commands, [{ name: "init", description: "Initialize CLAUDE.md", hint: null }]);
    assert.deepEqual(claudeCatalog.skills, [
      {
        name: "claude-review",
        displayName: "Claude Review",
        description: "Review PR diff",
        userInvocationOnly: false,
      },
    ]);
    assert.equal(JSON.stringify(claudeCatalog).includes("/Users/alice"), false);

    // 12. Unknown explicit instanceId returns empty catalog; invalid args are rejected.
    const unknownCatalog = await h.invoke("composer.commands", {
      environmentId: "test",
      instanceId: "missing-provider",
    });
    assert.deepEqual(unknownCatalog, { commands: [], skills: [] });

    await assert.rejects(
      h.invoke("composer.commands", { environmentId: "nope" }),
      /Select a paired environment/,
    );
    await assert.rejects(
      h.invoke("composer.commands", { environmentId: "test", threadId: "nonexistent" }),
      /no longer available/,
    );
    await assert.rejects(
      h.invoke("composer.commands", { environmentId: "test", projectId: "" }),
      /Select a valid project/,
    );
    await assert.rejects(
      h.invoke("composer.commands", { environmentId: "test", instanceId: "" }),
      /Select a valid provider/,
    );
  } finally {
    await h.close();
  }
});

test("Older server without subscribePromptSuggestion degrades gracefully without breaking getThread", async () => {
  const h = await startHarness({ MOCK_NO_SUGGESTIONS: "1" });
  try {
    await h.invoke("snapshot", { waitForConnections: true });
    const first = await h.invoke("thread", { environmentId: "test", threadId: "main" });
    assert.equal(first.promptSuggestion, undefined);
    assert.equal(first.thread.id, "main");
    await h.wait(40);
    // Second getThread on same socket & thread succeeds and does not spam re-subscriptions.
    const second = await h.invoke("thread", { environmentId: "test", threadId: "main" });
    assert.equal(second.promptSuggestion, undefined);
    const subCalls = (await h.readCalls()).filter(
      (c) => c.method === "orchestration.subscribePromptSuggestion" && c.payload?.threadId === "main",
    );
    assert.equal(subCalls.length, 1);
  } finally {
    await h.close();
  }
});
