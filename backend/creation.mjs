// T3 v0.1.13 starts a draft's first message with one orchestration.launchThread.
import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { threadRow } from "./model.mjs";

export const runtimeModes = ["approval-required", "auto-accept-edits", "auto", "full-access"];
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function modelOptions(descriptors = []) {
  return descriptors.filter(d => d?.id && ["select", "boolean"].includes(d.type)).map(d => ({
    id: d.id, label: d.label || d.id, type: d.type,
    ...(d.currentValue !== undefined ? {currentValue: d.currentValue} : {}),
    ...(d.type === "select" ? {options: (d.options || []).map(o => ({
      id: o.id, label: o.label || o.id, isDefault: o.isDefault === true,
    }))} : {}),
  }));
}

export function validOptions(input, descriptors) {
  const seen = new Set();
  return Array.isArray(input) && input.every(o => {
    const d = descriptors.find(item => item.id === o?.id);
    if (!d || seen.has(o.id)) return false;
    seen.add(o.id);
    return d.type === "boolean" ? typeof o.value === "boolean" : d.options.some(v => v.id === o.value);
  });
}

export function providersFor(config, project) {
  const settings = config.settings || {};
  const overrides = project?.id ? settings.projectSettingsOverrides?.[project.id]?.providerInstances : undefined;
  const policy = config.managedPolicy?.limits;
  const result = [];
  for (const p of config.providers || []) {
    const instance = settings.providerInstances?.[p.instanceId];
    const enabled = overrides?.[p.instanceId]?.enabled ??
      (instance?.enabled === false || instance?.config?.enabled === false ? false : (instance?.enabled ?? p.enabled));
    if (!enabled || p.availability === "unavailable" || !p.installed ||
        (policy?.providers?.allowedDrivers && !policy.providers.allowedDrivers.includes(p.driver))) continue;
    const healthySubs = new Set((p.subProviders || []).filter(s => !s.unavailableReason).map(s => s.name));
    const warning = p.status === "warning" && (healthySubs.size || p.auth?.status === "authenticated");
    if (p.status !== "ready" && !warning && !p.modelsRetained) continue;
    const snapshot = p.workspaceSnapshots?.find(s =>
      (project?.cwd && s.cwd === project.cwd) || (project?.workspaceRoot && s.cwd === project.workspaceRoot));
    const hidden = settings.providerModelPreferences?.[p.instanceId]?.hiddenModels || [];
    const models = (snapshot?.models || p.models || [])
      .filter(m => m.slug && (!hidden.includes(m.slug) || m.isCustom) && (!m.subProvider || !p.subProviders || healthySubs.has(m.subProvider)))
      .map(m => ({
        id: m.slug, label: m.name || m.slug, isDefault: Boolean(m.isDefault),
        options: modelOptions(m.capabilities?.optionDescriptors ?? snapshot?.optionDescriptors),
      }));
    const ceiling = policy?.maxRuntimeMode;
    const modes = runtimeModes.filter((mode, index) =>
      (!p.supportedRuntimeModes?.length || p.supportedRuntimeModes.includes(mode)) &&
      (!ceiling || index <= runtimeModes.indexOf(ceiling)));
    if (models.length && modes.length)
      result.push({id:p.instanceId, label:p.displayName || p.instanceId, driver:p.driver,
        runtimeModes:modes, plan:p.showInteractionModeToggle === true, models});
  }
  return result;
}

function defaultsFor(config, project, providers) {
  const settings = config.settings || {};
  const override = settings.projectSettingsOverrides?.[project.id] || {};
  const legacy = settings.projectSettingsFolded ? {} : project;
  const preferred = [
    Object.hasOwn(override, "defaultModelSelection") ? override.defaultModelSelection : legacy.defaultModelSelection,
    settings.defaultModelSelection,
  ];
  let provider, model, options = [];
  for (const pref of preferred) {
    if (!pref) continue;
    const p = providers.find(p => p.id === (pref.instanceId || pref.provider));
    const m = p?.models.find(m => m.id === pref.model);
    if (!m) continue;
    provider = p; model = m;
    const raw = Array.isArray(pref.options) ? pref.options : Object.entries(pref.options || {}).map(([id,value]) => ({id,value}));
    options = raw.filter(o => validOptions([o], m.options));
    break;
  }
  provider ||= providers[0];
  model ||= provider?.models.find(m => m.isDefault) || provider?.models[0];
  const requestedMode = override.defaultRuntimeMode ?? settings.defaultRuntimeMode ?? "full-access";
  const runtimeMode = provider?.runtimeModes.includes(requestedMode) ? requestedMode : provider?.runtimeModes[0];
  const workspace = Object.hasOwn(override, "defaultThreadEnvMode") ? override.defaultThreadEnvMode :
    legacy.defaultThreadEnvMode ?? settings.defaultThreadEnvMode;
  return {instanceId:provider?.id ?? null, model:model?.id ?? null, options,
    runtimeMode:runtimeMode ?? null, interactionMode:"default", workspace,
    startFromOrigin:override.newWorktreesStartFromOrigin ?? settings.newWorktreesStartFromOrigin ?? true};
}

async function fileWorkspaceDefault(sock, cwd, unavailable) {
  let file;
  try { file = await sock.call("projects.readFile", {cwd,relativePath:"t3.json",allowMissing:true}); }
  catch { return unavailable; }
  try {
    if (!file?.contents || file.truncated || file.exists === false) return "local";
    const json = file.contents.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (_, quoted) => quoted ?? " ")
      .replace(/("(?:[^"\\]|\\.)*")|,(\s*[}\]])/g, (_, quoted, end) => quoted ?? end);
    return JSON.parse(json).defaultThreadEnvMode === "worktree" ? "worktree" : "local";
  } catch { return "local"; }
}

async function listRefs(sock, project, query, cursor) {
  return sock.call("vcs.listRefs", {cwd:project.workspaceRoot, limit:100,
    ...(query ? {query} : {}), ...(cursor ? {cursor} : {})});
}

function validateInput(a) {
  if (typeof a.text !== "string" || !a.text.trim()) return "Enter a first message.";
  if (!a.projectId || !a.instanceId || !a.model) return "Select a project, provider and model.";
  if (!["local","worktree"].includes(a.workspace)) return "Choose a workspace.";
  if (a.workspace === "worktree" && (typeof a.baseRef !== "string" || !a.baseRef.trim())) return "Select a base ref.";
  if (!runtimeModes.includes(a.runtimeMode) || !["default","plan"].includes(a.interactionMode || "default")) return "Select a valid permission and interaction mode.";
  if (!Array.isArray(a.options ?? []) || (a.options || []).some(o => !o || typeof o.id !== "string" || !["boolean","string"].includes(typeof o.value)))
    return "Invalid model options.";
  if (a.title != null && typeof a.title !== "string") return "Invalid thread title.";
  if (a.startFromOrigin != null && typeof a.startFromOrigin !== "boolean") return "Invalid worktree origin choice.";
}

function launchRequest(a, commandId, threadId, messageId) {
  const title = a.title?.trim();
  const options = (a.options || []).map(({id,value}) => ({id,value})).sort((a,b) => a.id.localeCompare(b.id));
  return {
    commandId, threadId, projectId:a.projectId, creationSource:"web",
    title:title || a.text.trim().split(/\r?\n/)[0].slice(0,160), generateTitle:!title,
    modelSelection:{instanceId:a.instanceId,model:a.model,...(options.length ? {options} : {})},
    runtimeMode:a.runtimeMode, interactionMode:a.interactionMode || "default",
    workspaceStrategy:a.workspace === "local" ? {type:"root"} :
      {type:"worktree",baseRef:a.baseRef,...(a.startFromOrigin == null ? {} : {startFromOrigin:a.startFromOrigin})},
    initialMessage:{messageId,text:a.text,attachments:[]},
  };
}

// Pin an attempt before dispatch, including across process restarts. No prompt, title or token is stored.
async function pinAttempt(dir, filename, fingerprint) {
  await mkdir(dir, {recursive:true,mode:0o700});
  const temporary = path.join(dir, "." + randomUUID());
  try {
    await writeFile(temporary, fingerprint, {mode:0o600,flag:"wx"});
    try { await link(temporary, filename); return "new"; }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    return (await readFile(filename,"utf8")) === fingerprint ? "existing" : "conflict";
  } finally { await rm(temporary,{force:true}); }
}

export function makeCreationOperations({base, scoped, connect, projection, changed}) {
  const pending = new Map();
  const dir = path.join(base, "launch-receipts");

  async function creationOptions(a) {
    const e = scoped(a), sock = await connect(e);
    const projects = [...e.projects.values()].filter(p => !p.archivedAt)
      .sort((a,b) => Number(Boolean(b.pinnedAt)) - Number(Boolean(a.pinnedAt)) || a.title.localeCompare(b.title))
      .map(({id,title}) => ({id,title}));
    const projectId = a.projectId || projects[0]?.id || null;
    const project = e.projects.get(projectId);
    if (!project || project.archivedAt)
      return {projects,projectId:null,providers:[],defaults:{},refs:[],nextCursor:null,isRepo:false};
    if (a.query != null && (typeof a.query !== "string" || a.query.length > 256) ||
        a.cursor != null && (!Number.isSafeInteger(a.cursor) || a.cursor < 0)) throw new Error("Invalid branch search.");
    const [config, branches] = await Promise.all([
      sock.call("server.getConfig", {}),
      listRefs(sock, project, a.query?.trim(), a.cursor).catch(() => null),
    ]);
    const providers = providersFor(config, project);
    // These are per provider and checkout, independent from T3's machine-wide policy.
    await Promise.all(providers.map(async p => {
      const response = await sock.call("server.getProviderRuntimeModeLimits", {instanceId:p.id,cwd:project.workspaceRoot});
      p.runtimeModes = p.runtimeModes.filter(mode => !response.limits?.some(limit => limit.mode === mode));
    }));
    const usable = providers.filter(p => p.runtimeModes.length);
    const defaults = defaultsFor(config, project, usable);
    const isRepo = typeof branches?.isRepo === "boolean" ? branches.isRepo : null;
    if (isRepo === false) defaults.workspace = "local";
    else if (defaults.workspace == null) defaults.workspace = await fileWorkspaceDefault(sock, project.workspaceRoot, isRepo === null ? null : "local");
    const refs = (branches?.refs || []).map(({name,current,isDefault}) => ({name,current,isDefault}));
    defaults.baseRef = (refs.find(r => r.isDefault) || refs.find(r => r.current) || refs[0])?.name ?? null;
    return {projects,projectId,providers:usable,defaults,refs,nextCursor:branches?.nextCursor ?? null,isRepo,
      ...(isRepo === null ? {refsError:"Could not load Git refs. Retry or choose the current checkout."} : {})};
  }

  async function launchThread(a) {
    const e = scoped(a);
    if (typeof a.clientId !== "string" || !a.clientId.trim() || a.clientId.length > 200)
      throw new Error("A draft identifier is required.");
    const id = hash([e.id,a.clientId]), threadId = "edge-thread-" + id;
    const reject = error => ({status:"rejected",threadId,error});
    const unknown = error => ({status:"unknown",threadId,error:error || "T3 has not confirmed the launch. Check again with the same draft."});
    const error = validateInput(a);
    if (error) return reject(error);
    const command = launchRequest(a,"edge-launch-"+id,threadId,"edge-initial-"+id);
    const fingerprint = hash(command);
    const existing = pending.get(id);
    if (existing) return existing.fingerprint === fingerprint ? existing.promise : unknown("A different launch is pending for this draft.");
    const filename = path.join(dir,id);
    const accepted = result => {
      const t = result?.thread;
      if (!t || t.id !== threadId || t.projectId !== a.projectId || !result.messages?.some(m =>
        m.id === command.initialMessage.messageId && m.text === command.initialMessage.text)) return null;
      if (t.deletedAt || t.archivedAt) return reject("The created thread has since been archived or removed.");
      const row = threadRow(t,e,e.projects);
      e.rows.set(t.id,row);
      changed();
      return {status:"created",threadId,thread:row};
    };
    const reconcile = async () => {
      try { return accepted((await projection(e,threadId)).projection); } catch { return null; }
    };
    const operation = async () => {
      let pinned;
      try { pinned = await readFile(filename,"utf8"); } catch (err) { if (err.code !== "ENOENT") throw err; }
      if (pinned && pinned !== fingerprint) return unknown("This draft already has a different launch. Restore its original settings to check it.");
      let priorAttempt = Boolean(pinned);
      let sock;
      try {
        sock = await connect(e);
        if (pinned) {
          const result = await reconcile();
          if (result) return result;
        } else {
          const catalog = await creationOptions({environmentId:e.id,projectId:a.projectId,
            ...(a.workspace === "worktree" ? {query:a.baseRef} : {})});
          const provider = catalog.providers.find(p => p.id === a.instanceId);
          const model = provider?.models.find(m => m.id === a.model);
          if (!catalog.projectId || !provider || !model) return reject("This project or model is no longer available. Choose again.");
          if (!provider.runtimeModes.includes(a.runtimeMode) || (a.interactionMode === "plan" && !provider.plan))
            return reject("The selected mode is unavailable on this project.");
          if (!validOptions(a.options || [],model.options)) return reject("Model options changed. Review the settings.");
          if (catalog.isRepo === null && (a.workspace !== "local" || a.localExplicit !== true))
            return reject(catalog.refsError);
          if (a.workspace === "worktree" && (!catalog.isRepo || !catalog.refs.some(r => r.name === a.baseRef)))
            return reject("The selected worktree base is unavailable.");
          const pin = await pinAttempt(dir,filename,fingerprint);
          if (pin === "conflict") return unknown("A different launch is already associated with this draft.");
          priorAttempt = pin === "existing";
          pinned = fingerprint;
        }
      } catch (err) {
        return pinned ? unknown(err.message) : reject(err.message);
      }
      try {
        const result = await sock.call("orchestration.launchThread",command);
        return accepted(result.projection) || await reconcile() || unknown();
      } catch (err) {
        const result = await reconcile();
        if (result) return result;
        return err.notLaunched && !priorAttempt ? reject(err.message) : unknown();
      }
    };
    const promise = operation();
    pending.set(id,{fingerprint,promise});
    try { return await promise; } finally { pending.delete(id); }
  }
  return {creationOptions,launchThread};
}
