// T3 v0.1.13, server.getConfig and assets.createUrl. Only display-safe fields leave this module.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
const run = promisify(execFile);
const maxBytes = 2 * 1024 * 1024;

export function providerCatalog(config) {
  const result = new Map();
  for (const p of config.providers ?? []) {
    const models = new Map();
    for (const m of p.models ?? []) {
      if (typeof m.name !== "string") continue;
      for (const id of [m.slug, ...(m.aliases ?? [])])
        if (id) models.set(id, m.name);
    }
    result.set(p.instanceId, {
      driver: p.driver,
      label: p.displayName || p.instanceId,
      models,
    });
  }
  return result;
}
async function thumbnail(buffer, mime) {
  if (mime === "image/svg+xml") {
    // Only self-contained SVGs go to ImageIO. External fonts, documents and images
    // are unnecessary for project marks. The dashboard receives raster pixels only.
    const svg = buffer.toString("utf8");
    if (
      /<!DOCTYPE|<!ENTITY|<\s*(?:script|foreignObject|image|style)\b|<\?|\bon\w+\s*=|(?:href\s*=\s*["']\s*(?!#)|url\(\s*["']?\s*(?![#'"]))/i.test(
        svg.replace(/^\s*<\?xml[^?]*\?>/i, ""),
      )
    )
      return null;
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), "t3-project-icon-"));
  try {
    const specialExtensions = {
      "image/svg+xml": "svg",
      "image/vnd.microsoft.icon": "ico",
      "image/x-icon": "ico",
      "image/x-icns": "icns",
    };
    const source = path.join(
      dir,
      "input." + (specialExtensions[mime] ?? mime.slice(6)),
    );
    const dest = path.join(dir, "icon.png");
    await writeFile(source, buffer, { mode: 0o600 });
    await run(
      "/usr/bin/sips",
      ["-s", "format", "png", "-Z", "96", source, "--out", dest],
      { timeout: 5000, maxBuffer: 16384 },
    );
    const png = await readFile(dest);
    return png.length <= 100000 &&
      png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
      ? "data:image/png;base64," + png.toString("base64")
      : null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
async function projectImage(env, socket, project) {
  const { relativeUrl } = await socket.call("assets.createUrl", {
    resource: {
      _tag: "project-favicon",
      cwd: project.workspaceRoot,
      ...(project.faviconPath ? { path: project.faviconPath } : {}),
    },
  });
  if (
    typeof relativeUrl !== "string" ||
    !/^\/api\/assets\/[\w.-]+\/[^/\\?#\s]+$/.test(relativeUrl)
  )
    return null;
  const url = new URL(relativeUrl, env.origin);
  if (
    url.origin !== env.origin ||
    !url.pathname.startsWith("/api/assets/") ||
    url.pathname.endsWith("/project-favicon-missing")
  )
    return null;
  const r = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(6000),
  });
  const mime = (r.headers.get("content-type") ?? "")
    .split(";")[0]
    .toLowerCase()
    .trim();
  if (
    !r.ok ||
    !/^image\/(png|jpeg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon|avif|bmp|tiff|heic|x-icns)$/.test(
      mime,
    ) ||
    Number(r.headers.get("content-length")) > maxBytes
  ) {
    await r.body?.cancel();
    return null;
  }
  const chunks = [];
  let count = 0;
  for await (const chunk of r.body) {
    count += chunk.length;
    if (count > maxBytes) return null;
    chunks.push(chunk);
  }
  return thumbnail(Buffer.concat(chunks), mime);
}
export async function projectIcon(env, socket, id) {
  const project = env.projects.get(id);
  if (!project?.workspaceRoot || project.projectIcon) return { data: null };
  const key = JSON.stringify([
    project.workspaceRoot,
    project.faviconPath,
    project.updatedAt,
  ]);
  const cached = env.favicons.get(id);
  if (cached?.key === key && Date.now() < cached.expires) return cached.promise;
  const promise = projectImage(env, socket, project).then((data) => ({ data }));
  env.favicons.set(id, { key, promise, expires: Date.now() + 60000 });
  try {
    return await promise;
  } catch (err) {
    if (env.favicons.get(id)?.promise === promise) env.favicons.delete(id);
    throw new Error("T3 could not read the project icon.");
  }
}
