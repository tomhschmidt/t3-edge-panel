// Live thread settings (model selection, options, interaction mode, runtime permissions),
// following T3 v0.1.13's thread.model-selection.set, thread.interaction-mode.set and
// thread.runtime-mode.set commands.
import { createHash } from "node:crypto";
import { ConnectionLost, Rejected } from "./rpc.mjs";
import { normalizeModelOptions } from "./model.mjs";
import { providersFor, runtimeModes, validOptions } from "./creation.mjs";
import { providerCatalog } from "./identity.mjs";

const interactionModes = new Set(["default", "plan"]);
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function currentSettings(thread) {
  const selected = thread?.modelSelection ?? {};
  return {
    instanceId: selected.instanceId ?? selected.provider ?? thread?.providerInstanceId ?? null,
    model: selected.model ?? null,
    options: normalizeModelOptions(selected.options),
    runtimeMode: thread?.runtimeMode ?? null,
    interactionMode: thread?.interactionMode ?? "default",
  };
}

function optionsEqual(left, right) {
  return (
    left.length === right.length &&
    left.every((item, index) => item.id === right[index]?.id && item.value === right[index]?.value)
  );
}

function validRawOptions(raw) {
  if (!Array.isArray(raw)) return false;
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id || seen.has(item.id))
      return false;
    if (typeof item.value !== "string" && typeof item.value !== "boolean") return false;
    seen.add(item.id);
  }
  return true;
}

function reasonText(err) {
  const reason = typeof err.reason === "string" ? err.reason.trim() : "";
  return reason.replace(/^Thread \S+ /, "This thread ").slice(0, 300);
}

function validateInput(a) {
  const any =
    a.instanceId !== undefined ||
    a.model !== undefined ||
    a.options !== undefined ||
    a.runtimeMode !== undefined ||
    a.interactionMode !== undefined;
  if (!any) return "Choose at least one setting to update.";
  if (a.instanceId !== undefined && (typeof a.instanceId !== "string" || !a.instanceId.trim()))
    return "Select a valid provider.";
  if (a.model !== undefined && (typeof a.model !== "string" || !a.model.trim()))
    return "Select a valid model.";
  if (a.options !== undefined && !validRawOptions(a.options))
    return "Invalid model options.";
  if (a.runtimeMode !== undefined && !runtimeModes.includes(a.runtimeMode))
    return "Select a valid permission mode.";
  if (a.interactionMode !== undefined && !interactionModes.has(a.interactionMode))
    return "Select a valid interaction mode.";
  return null;
}

export function makeThreadSettings({ scoped, connect, projection, authorizedThread, applyThread }) {
  const inFlight = new Map();

  async function loadCatalog(e, sock, thread, existingConfig = null) {
    const config = existingConfig ?? (await sock.call("server.getConfig", {}));
    if (config?.providers) e.providers = providerCatalog(config);
    const project = e.projects.get(thread.projectId) ?? { id: thread.projectId, workspaceRoot: null };
    const cwd = thread.worktreePath || project.workspaceRoot || null;
    const providers = providersFor(config, { ...project, ...(cwd ? { cwd } : {}) });
    if (cwd) {
      await Promise.all(
        providers.map(async (p) => {
          const response = await sock.call("server.getProviderRuntimeModeLimits", { instanceId: p.id, cwd });
          p.runtimeModes = p.runtimeModes.filter(
            (mode) => !response?.limits?.some((limit) => limit.mode === mode),
          );
        }),
      );
    }
    return providers.filter((p) => p.runtimeModes.length);
  }

  async function options(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a thread.");
    const sock = await connect(e);
    const [snap, config] = await Promise.all([
      projection(e, a.threadId),
      sock.call("server.getConfig", {}),
    ]);
    const thread = snap.projection.thread;
    if (!e.rows.has(a.threadId) || thread.deletedAt || thread.archivedAt)
      throw new Error("Thread is archived, deleted or no longer available.");
    const providers = await loadCatalog(e, sock, thread, config);
    return {
      threadId: a.threadId,
      projectId: thread.projectId ?? null,
      providers,
      current: currentSettings(thread),
    };
  }

  async function update(a) {
    const e = scoped(a);
    if (!a.threadId) throw new Error("Select a thread.");
    const inputError = validateInput(a);
    if (inputError) return { status: "rejected", error: inputError };
    const normalizedInputOptions = a.options !== undefined ? normalizeModelOptions(a.options) : undefined;
    const flightKey = JSON.stringify([
      e.id,
      a.threadId,
      a.instanceId ?? null,
      a.model ?? null,
      normalizedInputOptions ?? null,
      a.runtimeMode ?? null,
      a.interactionMode ?? null,
    ]);
    if (inFlight.has(flightKey)) return inFlight.get(flightKey);
    const operation = (async () => {
      const sock = await connect(e);
      const before = (await projection(e, a.threadId)).projection;
      authorizedThread(e, a.threadId);
      const thread = before.thread;
      const cur = currentSettings(thread);
      const modelTouched = a.instanceId !== undefined || a.model !== undefined || a.options !== undefined;
      const nextInstanceId = a.instanceId !== undefined ? a.instanceId : cur.instanceId;
      const nextModel = a.model !== undefined ? a.model : cur.model;
      const nextOptions = normalizedInputOptions !== undefined ? normalizedInputOptions : cur.options;
      const nextRuntimeMode = a.runtimeMode !== undefined ? a.runtimeMode : cur.runtimeMode;
      const nextInteractionMode = a.interactionMode !== undefined ? a.interactionMode : cur.interactionMode;

      const modelChanged =
        modelTouched &&
        (nextInstanceId !== cur.instanceId ||
          nextModel !== cur.model ||
          !optionsEqual(nextOptions, cur.options));
      const interactionChanged = a.interactionMode !== undefined && nextInteractionMode !== cur.interactionMode;
      const runtimeChanged = a.runtimeMode !== undefined && nextRuntimeMode !== cur.runtimeMode;

      if (!modelChanged && !interactionChanged && !runtimeChanged) {
        applyThread(e, a.threadId, thread);
        return { status: "updated", thread: e.rows.get(a.threadId) ?? null };
      }

      const providers = await loadCatalog(e, sock, thread);
      const provider = providers.find((p) => p.id === nextInstanceId);
      if (modelChanged) {
        if (!provider) return { status: "rejected", error: "The selected provider is no longer available." };
        const model = provider.models.find((m) => m.id === nextModel);
        if (!model) return { status: "rejected", error: "The selected model is no longer available." };
        if (!validOptions(nextOptions, model.options))
          return { status: "rejected", error: "Model options changed. Review the settings." };
      }
      if (interactionChanged && nextInteractionMode === "plan" && !provider?.plan)
        return { status: "rejected", error: "Plan mode is unavailable for this provider." };
      if (runtimeChanged && (!provider || !provider.runtimeModes.includes(nextRuntimeMode)))
        return { status: "rejected", error: "The selected permission mode is unavailable on this project." };

      const commands = [];
      if (modelChanged) {
        const modelSelection = {
          instanceId: nextInstanceId,
          model: nextModel,
          ...(nextOptions.length ? { options: nextOptions } : {}),
        };
        commands.push({
          type: "thread.model-selection.set",
          commandId:
            "edge-model-" +
            hash([e.id, a.threadId, "model", modelSelection, [cur.instanceId, cur.model, cur.options]]),
          threadId: a.threadId,
          modelSelection,
        });
      }
      if (interactionChanged) {
        commands.push({
          type: "thread.interaction-mode.set",
          commandId:
            "edge-interaction-" +
            hash([e.id, a.threadId, "interaction", nextInteractionMode, cur.interactionMode]),
          threadId: a.threadId,
          interactionMode: nextInteractionMode,
        });
      }
      if (runtimeChanged) {
        commands.push({
          type: "thread.runtime-mode.set",
          commandId:
            "edge-runtime-" + hash([e.id, a.threadId, "runtime", nextRuntimeMode, cur.runtimeMode]),
          threadId: a.threadId,
          runtimeMode: nextRuntimeMode,
        });
      }

      const landed = (th) => {
        if (!th) return false;
        const after = currentSettings(th);
        if (
          modelChanged &&
          (after.instanceId !== nextInstanceId ||
            after.model !== nextModel ||
            !optionsEqual(after.options, nextOptions))
        )
          return false;
        if (interactionChanged && after.interactionMode !== nextInteractionMode) return false;
        if (runtimeChanged && after.runtimeMode !== nextRuntimeMode) return false;
        return true;
      };
      const reread = async () => {
        try {
          const th = (await projection(e, a.threadId)).projection.thread;
          if (th) applyThread(e, a.threadId, th);
          return th;
        } catch {
          return null;
        }
      };

      for (const command of commands) {
        try {
          await sock.call("orchestration.dispatchCommand", command);
        } catch (err) {
          if (!(err instanceof ConnectionLost || err instanceof Rejected)) throw err;
          const after = await reread();
          if (landed(after)) return { status: "updated", thread: e.rows.get(a.threadId) ?? null };
          if (err instanceof Rejected) {
            const reason = reasonText(err);
            return {
              status: "rejected",
              error: reason || "Could not update thread settings.",
              ...(after ? { thread: e.rows.get(a.threadId) ?? null } : {}),
            };
          }
          return { status: "unknown" };
        }
      }
      await reread();
      return { status: "updated", thread: e.rows.get(a.threadId) ?? null };
    })();
    inFlight.set(flightKey, operation);
    return operation.finally(() => inFlight.delete(flightKey));
  }

  return { options, update };
}
