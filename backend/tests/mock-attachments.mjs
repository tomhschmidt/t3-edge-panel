// T3 fixture for message attachments, runId propagation, and assets.createUrl image loading.
import { appendFileSync } from "node:fs";
import path from "node:path";

// Valid 1x1 PNG bytes.
const PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex",
);
const WEBP_BYTES = Buffer.from("5249464610000000574542505650384c040000002f000000", "hex");

function record(value) {
  appendFileSync(
    path.join(process.env.T3_EDGE_DATA_DIR, "calls.jsonl"),
    JSON.stringify(value) + "\n",
  );
}

const shell = {
  threads: [
    {
      id: "main",
      title: "Attachment parity thread",
      projectId: "proj-1",
      status: "idle",
      latestRunId: "r1",
      updatedAt: "2026-11-29T12:00:00.000Z",
    },
    {
      id: "other",
      title: "Other thread",
      projectId: "proj-1",
      status: "idle",
      latestRunId: "r2",
      updatedAt: "2026-11-29T11:00:00.000Z",
    },
  ],
  projects: [{ id: "proj-1", title: "Edge Panel" }],
  snapshotSequence: 1,
};

const projections = {
  main: {
    thread: { id: "main" },
    messages: [
      {
        id: "u1",
        role: "user",
        runId: "r1",
        text: "Check these screenshots and the spec",
        createdAt: "2026-11-29T11:55:00.000Z",
        streaming: false,
        attachments: [
          {
            id: "img-png",
            type: "image",
            name: "/Users/secret/Desktop/shot.png",
            mimeType: "image/png",
            sizeBytes: PNG_BYTES.length,
            filePath: "/Users/secret/Desktop/shot.png",
          },
          {
            id: "img-webp",
            type: "image",
            name: "diagram.webp",
            mimeType: "image/webp",
            sizeBytes: WEBP_BYTES.length,
          },
          {
            id: "img-svg",
            type: "image",
            name: "vector.svg",
            mimeType: "image/svg+xml",
            sizeBytes: 64,
          },
          {
            id: "img-spoof-svg",
            type: "image",
            name: "spoof.png",
            mimeType: "image/png",
            sizeBytes: 64,
          },
          {
            id: "img-spoof-html",
            type: "image",
            name: "html.png",
            mimeType: "image/png",
            sizeBytes: 64,
          },
          {
            id: "img-big-declared",
            type: "image",
            name: "huge.png",
            mimeType: "image/png",
            sizeBytes: 7 * 1024 * 1024,
          },
          {
            id: "img-big-stream",
            type: "image",
            name: "stream-huge.png",
            mimeType: "image/png",
            sizeBytes: 120,
          },
          {
            id: "img-bad-url",
            type: "image",
            name: "external.png",
            mimeType: "image/png",
            sizeBytes: 100,
          },
          {
            id: "file-pdf",
            type: "file",
            name: "docs/spec.pdf",
            mimeType: "application/pdf",
            sizeBytes: 145_408,
          },
        ],
      },
      {
        id: "a1",
        role: "assistant",
        runId: "r1",
        text: "Reviewed the files and ran the checks.",
        createdAt: "2026-11-29T11:56:00.000Z",
        streaming: false,
        attachments: [],
      },
    ],
    turnItems: [
      {
        id: "th1",
        threadId: "main",
        runId: "r1",
        type: "reasoning",
        text: "Inspecting the attachment layout.",
        streaming: false,
        startedAt: "2026-11-29T11:55:10.000Z",
      },
      {
        id: "tool1",
        threadId: "main",
        runId: "r1",
        type: "file_change",
        fileName: "ui/reading.js",
        status: "completed",
        additions: 14,
        deletions: 3,
        startedAt: "2026-11-29T11:55:20.000Z",
      },
    ],
    runs: [{ id: "r1", status: "completed", userMessageId: "u1" }],
  },
  other: {
    thread: { id: "other" },
    messages: [
      {
        id: "ou1",
        role: "user",
        runId: "r2",
        text: "Other thread image",
        createdAt: "2026-11-29T10:55:00.000Z",
        streaming: false,
        attachments: [
          {
            id: "other-img",
            type: "image",
            name: "private.png",
            mimeType: "image/png",
            sizeBytes: PNG_BYTES.length,
          },
        ],
      },
    ],
    turnItems: [],
    runs: [{ id: "r2", status: "completed", userMessageId: "ou1" }],
  },
};

globalThis.fetch = async (url, opts = {}) => {
  const parsed = new URL(url);
  const pathname = parsed.pathname;
  if (pathname === "/.well-known/t3/environment") {
    return Response.json({ environmentId: "att-env", orchestrationProtocolVersion: 2 });
  }
  if (pathname === "/api/auth/websocket-ticket") {
    return Response.json({ ticket: "fixture" });
  }
  if (pathname === "/api/orchestration/shell") {
    return Response.json(shell);
  }
  if (pathname.startsWith("/api/orchestration/threads/")) {
    const id = decodeURIComponent(pathname.slice("/api/orchestration/threads/".length));
    const proj = projections[id];
    if (!proj) return new Response("Not Found", { status: 404 });
    return Response.json({ snapshotSequence: 1, projection: proj });
  }
  if (pathname.startsWith("/api/assets/")) {
    const parts = pathname.slice("/api/assets/".length).split("/");
    const token = parts[0];
    record({ httpAsset: pathname, cookie: opts.headers?.cookie ?? null });
    if (token === "tok-img-png") {
      return new Response(PNG_BYTES, {
        status: 200,
        headers: { "content-type": "image/png; charset=binary", "content-length": String(PNG_BYTES.length) },
      });
    }
    if (token === "tok-img-webp") {
      return new Response(WEBP_BYTES, {
        status: 200,
        headers: { "content-type": "image/webp" },
      });
    }
    if (token === "tok-img-spoof-svg") {
      return new Response("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>", {
        status: 200,
        headers: { "content-type": "image/svg+xml" },
      });
    }
    if (token === "tok-img-spoof-html") {
      return new Response("<html><script>alert(1)</script></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    if (token === "tok-img-big-stream") {
      const chunk = Buffer.alloc(1024 * 1024, 0x41);
      let sent = 0;
      const stream = new ReadableStream({
        pull(controller) {
          if (sent >= 7) {
            controller.close();
            return;
          }
          sent++;
          controller.enqueue(chunk);
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    }
    return new Response("Not Found", { status: 404 });
  }
  throw new Error("Unhandled mock URL: " + pathname);
};

globalThis.WebSocket = class extends EventTarget {
  readyState = 1;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  reply(packet, exit) {
    queueMicrotask(() => {
      if (this.readyState !== 1) return;
      this.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({ _tag: "Exit", requestId: packet.id, exit }),
        }),
      );
    });
  }
  send(raw) {
    const packet = JSON.parse(raw);
    if (packet._tag !== "Request") return;
    record({ method: packet.tag, payload: packet.payload });
    if (packet.tag === "server.getConfig") {
      return this.reply(packet, { _tag: "Success", value: { providers: [] } });
    }
    if (packet.tag === "assets.createUrl") {
      const resource = packet.payload?.resource ?? {};
      if (resource._tag === "attachment") {
        if (resource.attachmentId === "img-bad-url") {
          return this.reply(packet, {
            _tag: "Success",
            value: { relativeUrl: "https://evil.invalid/steal.png" },
          });
        }
        const fileName = resource.fileName || resource.attachmentId;
        return this.reply(packet, {
          _tag: "Success",
          value: {
            relativeUrl: `/api/assets/tok-${resource.attachmentId}/${encodeURIComponent(fileName)}`,
            expiresAt: Date.now() + 3600_000,
          },
        });
      }
    }
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
};
