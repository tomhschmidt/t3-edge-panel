// The Swift host refuses page operations it does not list (native/main.swift pageOperations).
// The WebKit checks mock that bridge, so only this test notices a new connector operation that
// the installed app would reject with "Unknown T3 operation."
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

function nativeAllowlist() {
  const source = read("native/main.swift");
  const block = source.match(/pageOperations: Set<String> = \[([\s\S]*?)\]/);
  assert.ok(block, "native/main.swift should declare pageOperations");
  return new Set([...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
}

function backendOperations() {
  const source = read("backend/backend.mjs");
  const body = source.slice(source.indexOf("async function operation("));
  return new Set([...body.slice(0, body.indexOf("\n}\n")).matchAll(/case "([^"]+)"/g)].map((m) => m[1]));
}

// Every operation name the page can send, including names it builds from a prefix.
function pageOperations() {
  const names = new Set();
  for (const file of readdirSync(new URL("ui/", root)).filter((f) => f.endsWith(".js"))) {
    const source = read("ui/" + file);
    for (const m of source.matchAll(/rpc\(\s*"([^"]+)"/g)) names.add(m[1]);
    for (const m of source.matchAll(/\?\s*"([^"]+)"\s*:\s*"([^"]+)"\s*,\s*\{/g)) {
      // rpc(cond ? "a" : "b", {...})
      if (source.slice(Math.max(0, m.index - 12), m.index).includes("rpc(")) names.add(m[1]).add(m[2]);
    }
  }
  return names;
}

// Voice runs from the native SpeechInput; init is the host's own startup call.
const nativeOnly = (op) => op.startsWith("voice.") || op === "init";

test("the native host allows every page operation the connector handles", () => {
  const allowed = nativeAllowlist();
  const missing = [...backendOperations()].filter((op) => !nativeOnly(op) && !allowed.has(op));
  assert.deepEqual(missing, [], "add these to pageOperations in native/main.swift");
});

test("every operation the page sends is handled by the connector and allowed natively", () => {
  const handled = backendOperations(), allowed = nativeAllowlist();
  const page = pageOperations();
  assert.ok(page.has("answerQuestion") && page.has("dismissQuestion"), "conditional names are found");
  for (const op of page) {
    if (op.endsWith(".")) {
      // A prefix such as "triage." + action: some handled operation must use it.
      assert.ok([...handled].some((h) => h.startsWith(op)), op + "* is handled");
      continue;
    }
    assert.ok(handled.has(op), op + " is handled by backend.mjs");
    assert.ok(allowed.has(op), op + " is allowed by native/main.swift");
  }
});

test("the native allowlist names no operation the connector lacks", () => {
  const handled = backendOperations();
  assert.deepEqual([...nativeAllowlist()].filter((op) => !handled.has(op)), []);
});
