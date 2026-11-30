// Safe on-demand image attachment loader matching T3's assets.createUrl (/api/assets/...).
import { detail } from "./model.mjs";

export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
export const ALLOWED_IMAGE_MIME = /^image\/(png|jpeg|webp|gif|avif)$/;

function primaryMime(value) {
  return typeof value === "string" ? value.split(";")[0].toLowerCase().trim() : "";
}

export function makeAttachments({ scoped, connect, projection, getCookie }) {
  async function image(a) {
    const e = scoped(a);
    const attachmentId = typeof a.attachmentId === "string" ? a.attachmentId.trim() : "";
    if (
      !a.threadId ||
      !e.rows.has(a.threadId) ||
      !attachmentId ||
      attachmentId.length > 256 ||
      /[\x00-\x1f\x7f-\x9f/\\]/.test(attachmentId)
    ) {
      throw new Error("Select an available thread and image attachment.");
    }
    const sock = await connect(e);
    const snap = await projection(e, a.threadId);
    const projected = detail(snap);
    let match = null;
    for (const msg of projected.messages) {
      if (!msg.attachments) continue;
      const found = msg.attachments.find((att) => att.id === attachmentId);
      if (found) {
        match = found;
        break;
      }
    }
    if (!match) {
      throw new Error("Attachment was not found in this thread.");
    }
    if (match.type !== "image") {
      throw new Error("Only image attachments can be previewed.");
    }
    const declaredMime = primaryMime(match.mimeType);
    if (declaredMime && !ALLOWED_IMAGE_MIME.test(declaredMime)) {
      throw new Error("This image format cannot be previewed in the panel.");
    }
    if (Number.isSafeInteger(match.sizeBytes) && match.sizeBytes > MAX_IMAGE_BYTES) {
      throw new Error("This image attachment is too large to preview.");
    }
    const created = await sock.call("assets.createUrl", {
      resource: {
        _tag: "attachment",
        attachmentId: match.id,
        ...(match.name ? { fileName: match.name } : {}),
        ...(declaredMime ? { mimeType: declaredMime } : {}),
      },
    });
    const relativeUrl = created?.relativeUrl;
    if (
      typeof relativeUrl !== "string" ||
      !/^\/api\/assets\/[A-Za-z0-9._-]+\/[^/\\?#\s]+$/.test(relativeUrl)
    ) {
      throw new Error("T3 returned an invalid attachment address.");
    }
    const url = new URL(relativeUrl, e.origin);
    if (url.origin !== e.origin || !url.pathname.startsWith("/api/assets/")) {
      throw new Error("T3 returned an unsafe attachment address.");
    }
    const cookie = typeof getCookie === "function" ? await getCookie(e) : null;
    const headers = cookie ? { cookie: `${cookie.name}=${cookie.value}` } : undefined;
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      ...(headers ? { headers } : {}),
    });
    if (!response.ok) {
      await response.body?.cancel?.();
      throw new Error(`T3 could not load the image (HTTP ${response.status}).`);
    }
    const mime = primaryMime(response.headers.get("content-type"));
    if (!ALLOWED_IMAGE_MIME.test(mime)) {
      await response.body?.cancel?.();
      throw new Error("T3 returned an unsupported image type.");
    }
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
      await response.body?.cancel?.();
      throw new Error("This image attachment is too large to preview.");
    }
    const chunks = [];
    let total = 0;
    if (response.body) {
      for await (const chunk of response.body) {
        total += chunk.length;
        if (total > MAX_IMAGE_BYTES) {
          await response.body.cancel?.().catch(() => {});
          throw new Error("This image attachment is too large to preview.");
        }
        chunks.push(chunk);
      }
    } else {
      const buf = Buffer.from(await response.arrayBuffer());
      if (buf.length > MAX_IMAGE_BYTES) {
        throw new Error("This image attachment is too large to preview.");
      }
      total = buf.length;
      chunks.push(buf);
    }
    if (total === 0) {
      throw new Error("T3 returned an empty image.");
    }
    const buffer = Buffer.concat(chunks, total);
    return {
      dataUrl: `data:${mime};base64,${buffer.toString("base64")}`,
      mimeType: mime,
      name: match.name,
      sizeBytes: total,
    };
  }

  return { image };
}
