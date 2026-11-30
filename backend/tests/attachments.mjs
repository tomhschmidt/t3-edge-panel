import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { detail, normalizeAttachments } from "../model.mjs";

test("normalizeAttachments bounds count, strips paths, deduplicates and validates fields", () => {
  assert.equal(normalizeAttachments(null), undefined);
  assert.equal(normalizeAttachments([]), undefined);
  assert.equal(normalizeAttachments([{ id: "", type: "image", name: "x.png" }]), undefined);
  assert.equal(normalizeAttachments([{ id: "../escape", type: "image", name: "x.png" }]), undefined);

  const many = Array.from({ length: 25 }, (_, i) => ({
    id: `att-${i}`,
    type: i === 0 ? "image" : i === 1 ? "file" : "audio",
    name: i === 0 ? "/Users/alice/private/photo.png" : i === 1 ? "C:\\Users\\alice\\spec.pdf" : `clip-${i}.mp3`,
    mimeType: i === 0 ? "image/png" : "application/octet-stream",
    sizeBytes: i === 2 ? -5 : i * 100,
    filePath: "/Users/alice/should-not-leak",
  }));
  // Add a duplicate id to verify deduplication.
  many.unshift({ ...many[0] });

  const normalized = normalizeAttachments(many);
  assert.equal(normalized.length, 20);
  assert.deepEqual(normalized[0], {
    id: "att-0",
    type: "image",
    name: "photo.png",
    mimeType: "image/png",
    sizeBytes: 0,
  });
  assert.deepEqual(normalized[1], {
    id: "att-1",
    type: "file",
    name: "spec.pdf",
    mimeType: "application/octet-stream",
    sizeBytes: 100,
  });
  assert.equal(normalized[2].type, "other");
  assert.equal(normalized[2].sizeBytes, null);
  assert.equal(JSON.stringify(normalized).includes("/Users/alice"), false);
  assert.equal(JSON.stringify(normalized).includes("C:\\Users"), false);
});

test("detail() propagates runId on messages, tools, reasoning and normalizes attachments", () => {
  const { messages } = detail({
    projection: {
      messages: [
        {
          id: "u1",
          role: "user",
          runId: "run-1",
          text: "Review this",
          createdAt: "2026-11-29T10:00:00Z",
          attachments: [
            { id: "a1", type: "file", name: "/tmp/secret/report.pdf", mimeType: "application/pdf", sizeBytes: 2048 },
          ],
        },
        {
          id: "a1",
          role: "assistant",
          text: "Done",
          createdAt: "2026-11-29T10:01:00Z",
          attachments: [],
        },
      ],
      turnItems: [
        { id: "r1", type: "reasoning", runId: "run-1", text: "Thinking carefully", startedAt: "2026-11-29T10:00:10Z" },
        { id: "t1", type: "command_execution", runId: "run-1", input: "npm test", status: "completed", startedAt: "2026-11-29T10:00:20Z" },
      ],
    },
  });
  assert.deepEqual(
    messages.map((m) => [m.id, m.role, m.runId]),
    [
      ["u1", "user", "run-1"],
      ["r1", "reasoning", "run-1"],
      ["t1", "tool", "run-1"],
      ["a1", "assistant", null],
    ],
  );
  assert.deepEqual(messages[0].attachments, [
    { id: "a1", type: "file", name: "report.pdf", mimeType: "application/pdf", sizeBytes: 2048 },
  ]);
  assert.equal("attachments" in messages[3], false, "empty attachments array is omitted");
});

test("attachment.image authorizes thread ownership, blocks SVG/HTML/oversized/bad URLs, and returns safe dataUrls", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "t3-edge-attachments-"));
  const origin = "http://127.0.0.1:39773";
  await writeFile(
    join(dataDir, "environments.json"),
    JSON.stringify([{ id: "att-env", origin, name: "Local" }]),
  );

  const backendPath = fileURLToPath(new URL("../backend.mjs", import.meta.url));
  const mockPath = new URL("./mock-attachments.mjs", import.meta.url).href;
  const proc = spawn(process.execPath, ["--import", mockPath, backendPath], {
    env: { ...process.env, T3_EDGE_DATA_DIR: dataDir },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const pending = new Map();
  let nextId = 1;
  const rl = createInterface({ input: proc.stdout });
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.event === "credential") {
      const value =
        msg.action === "get"
          ? JSON.stringify({ name: "t3_session", value: "tok-secret", origin })
          : null;
      proc.stdin.write(JSON.stringify({ credentialResult: msg.id, value }) + "\n");
      return;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error));
      else resolve(msg.result);
    }
  });

  const call = (op, args = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      proc.stdin.write(JSON.stringify({ id, op, args }) + "\n");
    });

  try {
    await call("init", { waitForConnections: true });
    const thread = await call("thread", { environmentId: "att-env", threadId: "main" });

    // Confirm projection carries runId and sanitized attachments without local paths.
    const userMsg = thread.messages.find((m) => m.id === "u1");
    assert.equal(userMsg.runId, "r1");
    assert.equal(userMsg.attachments[0].name, "shot.png");
    assert.equal(JSON.stringify(thread).includes("/Users/secret"), false);
    assert.equal(thread.messages.find((m) => m.id === "th1").runId, "r1");
    assert.equal(thread.messages.find((m) => m.id === "tool1").runId, "r1");

    // Valid PNG and WebP images load as safe data URLs.
    const png = await call("attachment.image", {
      environmentId: "att-env",
      threadId: "main",
      attachmentId: "img-png",
    });
    assert.match(png.dataUrl, /^data:image\/png;base64,/);
    assert.equal(png.mimeType, "image/png");
    assert.equal(png.name, "shot.png");
    assert.ok(png.sizeBytes > 0);

    const webp = await call("attachment.image", {
      environmentId: "att-env",
      threadId: "main",
      attachmentId: "img-webp",
    });
    assert.match(webp.dataUrl, /^data:image\/webp;base64,/);
    assert.equal(webp.mimeType, "image/webp");

    // Verify authenticated cookie was sent on HTTP asset fetch.
    const calls = (await readFile(join(dataDir, "calls.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const assetFetch = calls.find((c) => c.httpAsset?.includes("tok-img-png"));
    assert.equal(assetFetch?.cookie, "t3_session=tok-secret");

    // Reject unattached ID and cross-thread ID probing.
    await assert.rejects(
      () => call("attachment.image", { environmentId: "att-env", threadId: "main", attachmentId: "does-not-exist" }),
      /not found/i,
    );
    await assert.rejects(
      () => call("attachment.image", { environmentId: "att-env", threadId: "main", attachmentId: "other-img" }),
      /not found/i,
    );

    // Reject file (non-image) attachment.
    await assert.rejects(
      () => call("attachment.image", { environmentId: "att-env", threadId: "main", attachmentId: "file-pdf" }),
      /Only image attachments/i,
    );

    // Reject SVG (both declared and HTTP Content-Type spoofed) and HTML.
    await assert.rejects(
      () => call("attachment.image", { environmentId: "att-env", threadId: "main", attachmentId: "img-svg" }),
      /cannot be previewed/i,
    );
    await assert.rejects(
      () => call("attachment.image", { environmentId: "att-env", threadId: "main", attachmentId: "img-spoof-svg" }),
      /unsupported image type/i,
    );
    await assert.rejects(
      () => call("attachment.image", { environmentId: "att-env", threadId: "main", attachmentId: "img-spoof-html" }),
      /unsupported image type/i,
    );

    // Enforce 6 MiB size cap (both declared and streamed).
    await assert.rejects(
      () => call("attachment.image", { environmentId: "att-env", threadId: "main", attachmentId: "img-big-declared" }),
      /too large/i,
    );
    await assert.rejects(
      () => call("attachment.image", { environmentId: "att-env", threadId: "main", attachmentId: "img-big-stream" }),
      /too large/i,
    );

    // Reject external / non-asset URLs returned by assets.createUrl.
    await assert.rejects(
      () => call("attachment.image", { environmentId: "att-env", threadId: "main", attachmentId: "img-bad-url" }),
      /invalid attachment address/i,
    );
  } finally {
    proc.kill();
    await rm(dataDir, { recursive: true, force: true });
  }
});
