import { createHash } from "node:crypto";
import { ConnectionLost } from "./rpc.mjs";
// Agent questions (runtime requests of kind "user_input") follow pingdotgg/t3code v0.1.13:
// contracts orchestrationV2.ts OrchestrationV2UserInputQuestion and runtime-request.respond,
// client-runtime state/pendingUserInput.ts for answer shapes, and the server's
// dispatchRuntimeRequestRespond for message-mode checks.

// Characters that draw as nothing, reorder text or break lines. Tab and line feed are allowed.
const undrawn = /[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/u;
const limits = { questions: 8, options: 16, text: 4000, label: 300, answer: 10000 };
const fallbackTitle = "Agent question";

const safe = (value, max = limits.text) =>
  typeof value === "string" && value.length <= max && !undrawn.test(value);
const filled = (value, max) => safe(value, max) && value.trim().length > 0;
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Returns the panel's copy of one question, or null when the panel cannot show it faithfully.
function panelQuestion(q) {
  if (!q || typeof q !== "object") return null;
  if (!filled(q.id, 512) || !filled(q.header, limits.label) || !filled(q.question)) return null;
  if (!Array.isArray(q.options) || q.options.length > limits.options) return null;
  for (const flag of ["multiSelect", "allowCustomAnswer", "required"])
    if (q[flag] !== undefined && typeof q[flag] !== "boolean") return null;
  if (q.initialAnswer !== undefined && !safe(q.initialAnswer, limits.answer)) return null;
  const options = [];
  const values = new Set();
  for (const o of q.options) {
    if (!o || typeof o !== "object" || !filled(o.label, limits.label)) return null;
    if (o.description !== undefined && !safe(o.description)) return null;
    if (o.preview !== undefined && !safe(o.preview)) return null;
    if (o.value !== undefined && !filled(o.value, limits.label)) return null;
    // An option without a value is answered with its label, as T3's clients do.
    const value = o.value ?? o.label.trim();
    if (values.has(value)) return null;
    values.add(value);
    options.push({
      value,
      label: o.label,
      ...(o.description && o.description !== o.label ? { description: o.description } : {}),
      ...(o.preview ? { preview: o.preview } : {}),
    });
  }
  const allowCustomAnswer = q.allowCustomAnswer !== false;
  // Without options or free text, only an attachment could answer it.
  if (!options.length && !allowCustomAnswer && q.required !== false) return null;
  return {
    id: q.id,
    header: q.header,
    question: q.question,
    multiSelect: q.multiSelect === true,
    allowCustomAnswer,
    required: q.required ?? null,
    ...(allowCustomAnswer && q.initialAnswer !== undefined ? { initialAnswer: q.initialAnswer } : {}),
    options,
  };
}

export function pendingQuestions(p) {
  const items = new Map(
    [...(p.turnItems ?? []), ...(p.visibleTurnItems?.map((v) => v.item) ?? [])]
      .filter((i) => i?.type === "user_input_request")
      .map((i) => [i.requestId, i]),
  );
  return (p.runtimeRequests ?? [])
    .filter((r) => r.status === "pending" && r.kind === "user_input")
    .map((r) => {
      const item = items.get(r.id);
      const capability = r.responseCapability?.type;
      const message = item?.responseMode === "message" || capability === "message";
      const raw = Array.isArray(item?.questions) ? item.questions : [];
      let questions = raw.length && raw.length <= limits.questions ? raw.map(panelQuestion) : [null];
      const ids = new Set(questions.map((q) => q?.id));
      let detail = "";
      if (!item || !raw.length) detail = "Open Full workspace to see this question.";
      else if (capability !== "live" && capability !== "message")
        detail = "The agent can no longer receive an answer here. Open Full workspace.";
      else if (questions.includes(null) || ids.size !== questions.length)
        detail = "This question has content the panel can’t show. Answer it in Full workspace.";
      if (detail) questions = [];
      const header = raw[0]?.header;
      const request = {
        id: r.id,
        kind: "user_input",
        title: filled(header, limits.label) ? header : fallbackTitle,
        answerable: !detail,
        mode: message ? "message" : "live",
        dismissible: !detail && message,
        questions,
        ...(detail ? { detail } : {}),
      };
      return { ...request, revision: hash(request) };
    });
}

const sorted = (answers) =>
  JSON.stringify(Object.entries(answers ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const sameAnswers = (a, b) => sorted(a) === sorted(b);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

// Accepts exactly the answers T3's clients build (buildPendingUserInputAnswers) and
// returns them in question order. Throws a message the panel can show.
export function validateAnswers(request, answers) {
  if (!answers || typeof answers !== "object" || Array.isArray(answers))
    throw new Error("Answer each question before sending.");
  const known = new Set(request.questions.map((q) => q.id));
  if (Object.keys(answers).some((id) => !known.has(id)))
    throw new Error("These answers belong to a different question.");
  const result = [];
  let replies = 0;
  for (const q of request.questions) {
    const values = new Set(q.options.map((o) => o.value));
    if (!own(answers, q.id) || answers[q.id] === undefined) {
      if (q.required !== false) throw new Error("Answer “" + q.header + "” before sending.");
      continue;
    }
    const a = answers[q.id];
    if (Array.isArray(a)) {
      if (!q.multiSelect || new Set(a).size !== a.length || a.some((v) => !values.has(v)))
        throw new Error("Choose from the offered answers for “" + q.header + "”.");
      if (!a.length && q.required === true)
        throw new Error("Choose at least one answer for “" + q.header + "”.");
      result.push([q.id, [...a]]);
      replies++;
      continue;
    }
    if (typeof a !== "string") throw new Error("Answer “" + q.header + "” with text or a choice.");
    const choice = !q.multiSelect && values.has(a);
    const blank =
      a === "" &&
      ((q.required === false && !q.options.length) ||
        (q.initialAnswer !== undefined && q.allowCustomAnswer));
    if (!choice && !blank) {
      if (!q.allowCustomAnswer)
        throw new Error("Choose from the offered answers for “" + q.header + "”.");
      if (!safe(a, limits.answer) || !a.length || (q.initialAnswer === undefined && a !== a.trim()))
        throw new Error("Edit the answer for “" + q.header + "”; it can’t be sent as typed.");
    }
    // Message-mode answers become a reply; T3 rejects blank answers to required questions.
    if (a.trim()) replies++;
    else if (request.mode === "message" && q.required !== false)
      throw new Error("Answer “" + q.header + "” before sending.");
    result.push([q.id, a]);
  }
  if (request.mode === "message" && !replies) throw new Error("Enter an answer before sending.");
  return Object.fromEntries(result);
}

export function makeQuestionOperations({ scoped, connect, projection, authorizedThread }) {
  async function current(a) {
    if (typeof a.requestId !== "string" || !a.requestId || a.requestId.length > 512)
      throw new Error("Select a pending question.");
    const e = scoped(a);
    const sock = await connect(e);
    const snap = await projection(e, a.threadId);
    authorizedThread(e, a.threadId);
    const request = pendingQuestions(snap.projection).find((q) => q.id === a.requestId);
    if (!request) throw new Error("This question was answered or closed. Refresh the thread.");
    if (typeof a.expectedRevision !== "string" || a.expectedRevision !== request.revision)
      throw new Error("The question changed. Review it again before sending.");
    if (!request.answerable) throw new Error(request.detail);
    return { e, sock, request };
  }
  async function dispatch(e, sock, a, command, settled) {
    try {
      await sock.call("orchestration.dispatchCommand", command);
    } catch (err) {
      if (!(err instanceof ConnectionLost)) throw err;
      // The command may have landed. Its deterministic ID makes a retry safe either way.
      try {
        const after = await projection(e, a.threadId);
        const r = after.projection.runtimeRequests?.find((r) => r.id === a.requestId);
        if (r && settled(r)) return { status: "confirmed" };
      } catch {}
      return { status: "unknown" };
    }
    return { status: "confirmed" };
  }
  async function answerQuestion(a) {
    const { e, sock, request } = await current(a);
    const answers = validateAnswers(request, a.answers);
    const id = hash([e.id, a.threadId, a.requestId, answers]);
    return dispatch(
      e,
      sock,
      a,
      {
        type: "runtime-request.respond",
        commandId: "edge-answer-" + id,
        threadId: a.threadId,
        requestId: a.requestId,
        answers,
      },
      (r) => r.status === "resolved" && sameAnswers(r.answers, answers),
    );
  }
  async function dismissQuestion(a) {
    const { e, sock, request } = await current(a);
    if (!request.dismissible) throw new Error("This question needs an answer. Answer it or stop the turn.");
    const id = hash([e.id, a.threadId, a.requestId, "dismiss"]);
    return dispatch(
      e,
      sock,
      a,
      {
        type: "thread.user-input.dismiss",
        commandId: "edge-dismiss-" + id,
        threadId: a.threadId,
        requestId: a.requestId,
      },
      (r) => r.status === "resolved" && r.decision === "cancel",
    );
  }
  return { answerQuestion, dismissQuestion };
}
