// Live output of an expanded, running command row, through T3 0.1.13's
// orchestration.subscribeCommandOutput (packages/contracts/src/orchestrationV2.ts:4148-4163).
// The stream is unpersisted: a `replace` frame resets the bounded tail, an `append` extends it,
// and `running: false` carries the final output, after which T3 ends the stream
// (apps/server/src/orchestration-v2/CommandOutputHub.ts:245-287). Only command_execution rows
// stream (CommandOutputHub.ts:219; apps/web/src/components/chat/V2ItemInspector.tsx:291-295), and
// clients subscribe only when the environment advertises commandOutputStreaming
// (packages/contracts/src/environment.ts:179; apps/web/.../CommandOutputPanel.tsx:15-19).
// Frames are forwarded to the panel as `commandOutput` events; the panel folds them.

export const commandOutputLimits = {
  // Expanded rows the panel may stream at once. The oldest is stopped first.
  streams: 4,
  // T3 keeps a 64 KB tail (TERMINAL_OUTPUT_TAIL_CHARS); its resume text adds cursor escapes.
  frameChars: 256 * 1024,
  id: 128,
};

// Frame fields the panel needs, or null when T3 sent something else.
export function commandOutputFrame(frame) {
  if (!frame || typeof frame !== "object") return null;
  if (frame.kind !== "replace" && frame.kind !== "append") return null;
  if (typeof frame.text !== "string" || typeof frame.running !== "boolean") return null;
  let text = frame.text;
  let truncated = frame.truncated === true;
  if (text.length > commandOutputLimits.frameChars) {
    // Keep the end; the panel bounds its own tail further and marks earlier output hidden.
    let start = text.length - commandOutputLimits.frameChars;
    const code = text.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) start += 1;
    text = text.slice(start);
    truncated = true;
  }
  return { kind: frame.kind, text, truncated, running: frame.running };
}

export function makeCommandOutput({ scoped, connect, output }) {
  const streams = new Map();
  const validId = (value) =>
    typeof value === "string" && value.length > 0 && value.length <= commandOutputLimits.id;

  function end(streamId, stream, stop) {
    if (streams.get(streamId) !== stream) return false;
    streams.delete(streamId);
    if (stop) {
      try {
        stream.stop?.();
      } catch {}
    }
    return true;
  }

  async function streamingSupported(e, sock) {
    if (typeof e.commandOutputStreaming === "boolean") return e.commandOutputStreaming;
    // server.getConfig normally arrives with the connection; ask once if it has not yet.
    try {
      const config = await sock.call("server.getConfig", {});
      e.commandOutputStreaming = config?.environment?.capabilities?.commandOutputStreaming === true;
    } catch {
      return false;
    }
    return e.commandOutputStreaming;
  }

  async function start(a) {
    const e = scoped(a);
    if (!a.threadId || !e.rows.has(a.threadId) || !validId(a.streamId) ||
        typeof a.itemId !== "string" || !a.itemId || a.itemId.length > 1024)
      throw new Error("Select an available thread and command.");
    const previous = streams.get(a.streamId);
    if (previous) end(a.streamId, previous, true);
    const sock = await connect(e);
    if (!(await streamingSupported(e, sock))) return { streaming: false };
    while (streams.size >= commandOutputLimits.streams) {
      const [oldestId, oldest] = streams.entries().next().value;
      end(oldestId, oldest, true);
      output({ event: "commandOutput", streamId: oldestId, stopped: true });
    }
    const stream = { env: e, threadId: a.threadId, itemId: a.itemId, stop: null };
    streams.set(a.streamId, stream);
    try {
      stream.stop = sock.listen(
        "orchestration.subscribeCommandOutput",
        { threadId: a.threadId, itemId: a.itemId },
        (value) => {
          if (streams.get(a.streamId) !== stream) return;
          const frame = commandOutputFrame(value);
          if (!frame) return;
          // T3 ends the stream itself after the final frame; no interrupt is needed.
          if (!frame.running) end(a.streamId, stream, false);
          output({ event: "commandOutput", streamId: a.streamId, frame });
        },
        (error) => {
          if (!end(a.streamId, stream, false)) return;
          output({
            event: "commandOutput",
            streamId: a.streamId,
            error: String(error?.message || "T3 stopped sending this command's output."),
          });
        },
      );
    } catch (error) {
      end(a.streamId, stream, false);
      throw error;
    }
    return { streaming: true };
  }

  // Without a streamId, every stream stops (the panel was hidden or reloaded).
  function stop(a) {
    if (a.streamId === undefined) {
      const count = streams.size;
      for (const [id, stream] of [...streams]) end(id, stream, true);
      return { stopped: count };
    }
    if (!validId(a.streamId)) throw new Error("Select a valid command stream.");
    const stream = streams.get(a.streamId);
    return { stopped: stream && end(a.streamId, stream, true) ? 1 : 0 };
  }

  // Selecting another thread ends output streams of the thread left behind.
  function retain(e, threadId) {
    for (const [id, stream] of [...streams])
      if (stream.env !== e || stream.threadId !== threadId) {
        end(id, stream, true);
        output({ event: "commandOutput", streamId: id, stopped: true });
      }
  }

  return { start, stop, retain, active: () => streams.size };
}
