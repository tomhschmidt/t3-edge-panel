#!/usr/bin/env python3
"""Reproduce and verify the T3Panel native memory leak with real IPC + WKWebView.

Builds an isolated temporary .app copy using the compiled T3Panel binary and UI,
swaps Contents/Resources/backend/panel-host.mjs with a deterministic high-rate
mock T3 host (realistic snapshots, thread details, changed events, and streaming
commandOutput frames), and samples T3Panel memory via `top`, `vmmap --summary`,
`heap`, and `leaks`.
"""
import argparse
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

MOCK_HOST_JS = r"""
import readline from 'node:readline';

const envId = 'env-repro-1';
const threadId = 'thread-repro-1';
const now = Date.now();

const threads = Array.from({ length: 40 }, (_, i) => ({
  id: i === 0 ? threadId : `thread-repro-${i + 1}`,
  environmentId: envId,
  title: `Active thread ${i + 1} — streaming diffs, tool output, and verification logs`,
  project: 't3-edge-panel',
  projectName: 't3-edge-panel',
  host: 'MacBook Pro',
  origin: 'MacBook Pro',
  model: 'Gemini 4 Neon',
  provider: 'antigravity',
  status: i < 2 ? 'working' : 'idle',
  working: i < 2,
  updatedAt: new Date(now - i * 60_000).toISOString(),
  createdAt: new Date(now - (i + 10) * 60_000).toISOString(),
  writable: true,
  pinned: i === 0,
  unread: i === 1,
}));

const baseMessages = Array.from({ length: 48 }, (_, i) => ({
  id: `msg-${i + 1}`,
  role: i % 3 === 0 ? 'user' : (i % 3 === 1 ? 'tool' : 'assistant'),
  text: `Message ${i + 1}: ` + 'Streaming live verification output and diffs across hosts. '.repeat(35),
  title: i % 3 === 1 ? `npm run test --suite=${i + 1}` : undefined,
  status: i % 3 === 1 ? 'completed' : undefined,
  timestamp: new Date(now - (48 - i) * 5_000).toISOString(),
  createdAt: new Date(now - (48 - i) * 5_000).toISOString(),
}));

let seq = 0;
let bytesSent = 0;
let eventsSent = 0;
let rpcCount = 0;

function send(obj) {
  const line = JSON.stringify(obj) + '\n';
  bytesSent += Buffer.byteLength(line);
  process.stdout.write(line);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, op } = msg;
  if (!id) return;
  rpcCount += 1;
  if (op === 'snapshot') {
    send({
      id,
      result: {
        environments: [{
          id: envId,
          name: 'MacBook Pro',
          online: true,
          connected: true,
          writable: true,
          threadsCount: threads.length,
        }],
        threads,
        requests: [],
        pendingQuestions: [],
        usageLimits: {
          codex: { remainingPercent: 82 },
          claude: { remainingPercent: 67 },
          gemini: { remainingPercent: 91 },
        },
        seq: ++seq,
      },
    });
  } else if (op === 'thread') {
    const msgs = baseMessages.map((m, idx) => idx === baseMessages.length - 1
      ? { ...m, text: `${m.text} [tick=${seq}]` }
      : m);
    send({
      id,
      result: {
        thread: threads[0],
        messages: msgs,
        requests: [],
        pendingQuestions: [],
        writable: true,
        seq: ++seq,
      },
    });
  } else {
    send({ id, result: { ok: true } });
  }
});

const changedIntervalMs = Number(process.env.REPRO_CHANGED_MS || '40');
const outputIntervalMs = Number(process.env.REPRO_OUTPUT_MS || '10');
const payloadRepeat = Number(process.env.REPRO_PAYLOAD_REPEAT || '80');
const sampleChunk = 'PASS verification/edge-acceptance/check.py webkit 2560x720 [ok]\n'.repeat(payloadRepeat);

// High-rate realistic event stream through Backend.swift's stdout reader loop.
setInterval(() => {
  seq += 1;
  eventsSent += 1;
  send({ event: 'changed', environmentId: envId, seq });
}, changedIntervalMs).unref();

setInterval(() => {
  seq += 1;
  eventsSent += 1;
  send({
    event: 'commandOutput',
    environmentId: envId,
    threadId,
    messageId: 'msg-47',
    runId: 'run-repro-1',
    seq,
    text: sampleChunk + `tick=${seq}\n`,
    done: false,
  });
}, outputIntervalMs).unref();

// Report workload throughput on stderr? T3Panel redirects stderr to /dev/null,
// so write a tiny stats file if REPRO_STATS_PATH is set.
import { writeFileSync } from 'node:fs';
const statsPath = process.env.REPRO_STATS_PATH;
if (statsPath) {
  setInterval(() => {
    try {
      writeFileSync(statsPath, JSON.stringify({ seq, bytesSent, eventsSent, rpcCount, ts: Date.now() }) + '\n');
    } catch {}
  }, 1000).unref();
}
"""


def parse_mem_mb(tok: str) -> float:
    m = re.match(r"^([0-9.]+)([BKMG]?)", tok.strip())
    if not m:
        return 0.0
    val = float(m.group(1))
    unit = m.group(2)
    if unit == "G":
        return val * 1024.0
    if unit == "M":
        return val
    if unit == "K":
        return val / 1024.0
    return val / (1024.0 * 1024.0)


def sample_top(pid: int) -> tuple[str, float, float]:
    out = subprocess.check_output(
        ["top", "-l", "1", "-pid", str(pid), "-stats", "pid,command,mem,cmprs"],
        text=True,
        stderr=subprocess.DEVNULL,
    )
    lines = [l for l in out.splitlines() if str(pid) in l and "T3Panel" in l]
    if not lines:
        return ("(process not found)", 0.0, 0.0)
    line = lines[-1].strip()
    parts = line.split()
    # Format: PID COMMAND MEM CMPRS
    mem_tok = parts[-2] if len(parts) >= 4 else "0M"
    cmprs_tok = parts[-1] if len(parts) >= 4 else "0B"
    return (line, parse_mem_mb(mem_tok), parse_mem_mb(cmprs_tok))


def run_cmd_capture(cmd: list[str], timeout: int = 30) -> str:
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return (res.stdout + "\n" + res.stderr).strip()
    except Exception as exc:
        return f"ERROR running {cmd}: {exc}"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--app", required=True, help="Path to built T3 Edge Panel.app")
    parser.add_argument("--duration", type=int, default=60, help="Duration in seconds")
    parser.add_argument("--interval", type=int, default=5, help="Sample interval in seconds")
    parser.add_argument("--out-dir", required=True, help="Directory for logs and diagnostics")
    parser.add_argument("--changed-ms", type=int, default=40)
    parser.add_argument("--output-ms", type=int, default=10)
    parser.add_argument("--payload-repeat", type=int, default=80)
    parser.add_argument("--malloc-stack-logging", action="store_true")
    parser.add_argument("--max-mem-mb", type=float, default=0.0, help="Optional cap to stop early if exceeded")
    args = parser.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    tmp_root = Path(tempfile.mkdtemp(prefix="t3panel-soak-"))
    test_app = tmp_root / "T3 Edge Panel.app"
    stats_file = tmp_root / "stats.json"

    try:
        subprocess.check_call(["ditto", args.app, str(test_app)])
        host_js = test_app / "Contents/Resources/backend/panel-host.mjs"
        host_js.write_text(MOCK_HOST_JS, encoding="utf-8")

        # Ad-hoc sign the temp copy WITH get-task-allow so vmmap/heap/leaks/malloc_history can inspect it.
        ent = tmp_root / "debug.entitlements.plist"
        ent.write_text(
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
            '<plist version="1.0"><dict>'
            '<key>com.apple.security.get-task-allow</key><true/>'
            '<key>com.apple.security.device.audio-input</key><true/>'
            '</dict></plist>\n',
            encoding="utf-8",
        )
        subprocess.check_call(
            ["codesign", "--force", "--sign", "-", "--entitlements", str(ent), str(test_app)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        env = os.environ.copy()
        env["REPRO_CHANGED_MS"] = str(args.changed_ms)
        env["REPRO_OUTPUT_MS"] = str(args.output_ms)
        env["REPRO_PAYLOAD_REPEAT"] = str(args.payload_repeat)
        env["REPRO_STATS_PATH"] = str(stats_file)
        if args.malloc_stack_logging:
            env["MallocStackLogging"] = "lite"

        binary = test_app / "Contents/MacOS/T3Panel"
        proc = subprocess.Popen(
            [str(binary)],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        pid = proc.pid
        print(f"Launched isolated T3Panel PID={pid} from {test_app}")

        log_lines = []
        samples = []
        start = time.monotonic()

        # Wait briefly for WKWebView + Backend to come up and start receiving events
        time.sleep(3)

        # Initial baseline vmmap + heap
        (out_dir / "vmmap-start.txt").write_text(run_cmd_capture(["vmmap", "--summary", str(pid)]), encoding="utf-8")
        (out_dir / "heap-start.txt").write_text(run_cmd_capture(["heap", "-s", str(pid)]), encoding="utf-8")

        while True:
            elapsed = time.monotonic() - start
            if proc.poll() is not None:
                print(f"T3Panel exited early with code {proc.returncode}")
                break
            top_line, mem_mb, cmprs_mb = sample_top(pid)
            stats_txt = stats_file.read_text().strip() if stats_file.exists() else "{}"
            ts = time.strftime("%Y-%m-%dT%H:%M:%S")
            entry = f"{ts} +{elapsed:6.1f}s | {top_line} | mem={mem_mb:.1f}MB cmprs={cmprs_mb:.1f}MB | {stats_txt}"
            print(entry, flush=True)
            log_lines.append(entry)
            samples.append((elapsed, mem_mb, cmprs_mb))
            if args.max_mem_mb > 0 and mem_mb >= args.max_mem_mb:
                print(f"Reached early-stop ceiling {args.max_mem_mb} MB")
                break
            if elapsed >= args.duration:
                break
            time.sleep(args.interval)

        # Final diagnostics BEFORE terminating
        if proc.poll() is None:
            (out_dir / "vmmap-end.txt").write_text(run_cmd_capture(["vmmap", "--summary", str(pid)]), encoding="utf-8")
            (out_dir / "heap-end.txt").write_text(run_cmd_capture(["heap", "-s", str(pid)]), encoding="utf-8")
            (out_dir / "leaks-end.txt").write_text(run_cmd_capture(["leaks", str(pid)], timeout=60), encoding="utf-8")
            if args.malloc_stack_logging:
                # Sample top growing class stack trace via leaks --groupByType or malloc_history
                (out_dir / "heap-top-stacks.txt").write_text(
                    run_cmd_capture(["heap", "-addresses", "NSConcreteData", str(pid)], timeout=30)[:8000],
                    encoding="utf-8",
                )

        (out_dir / "samples.log").write_text("\n".join(log_lines) + "\n", encoding="utf-8")

        if len(samples) >= 2:
            dt_hours = (samples[-1][0] - samples[0][0]) / 3600.0
            dmem = samples[-1][1] - samples[0][1]
            rate = dmem / dt_hours if dt_hours > 0 else 0.0
            summary = (
                f"Elapsed: {samples[-1][0] - samples[0][0]:.1f}s | "
                f"MEM: {samples[0][1]:.1f} MB -> {samples[-1][1]:.1f} MB (delta {dmem:+.1f} MB, rate {rate:+.1f} MB/hour) | "
                f"CMPRS: {samples[0][2]:.1f} MB -> {samples[-1][2]:.1f} MB"
            )
            print("SUMMARY:", summary)
            (out_dir / "summary.txt").write_text(summary + "\n", encoding="utf-8")

        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        return 0
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
