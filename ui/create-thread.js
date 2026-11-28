// A new thread remains local until its reviewed first message is launched.
const NewThread = (() => {
  const storageKey = "t3-edge.new-thread.v1";
  const modeNames = {
    "approval-required": "Supervised",
    "auto-accept-edits": "Auto-accept edits",
    auto: "Auto",
    "full-access": "Full access",
  };
  let d = null;
  let catalog = null;
  let request = 0;
  let loading = false;
  let sending = false;
  let error = "";
  let hostStates = "";
  let caret = null;
  let storageError = false;
  let completedDraftId = null;

  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(d));
      storageError = false;
      return true;
    } catch {
      if (!storageError) notification("Draft storage unavailable. Keep the panel open.");
      storageError = true;
      return false;
    }
  }
  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (saved && saved.id !== completedDraftId && typeof saved.id === "string" && typeof saved.text === "string") return saved;
    } catch {}
    return null;
  }
  function host() { return state.envs.find(e => e.id === d?.environmentId); }
  function connected() { return Boolean(host()?.online && !state.error); }
  function project() { return catalog?.projects.find(p => p.id === d.projectId); }
  function provider() { return catalog?.providers.find(p => p.id === d.instanceId); }
  function model() { return provider()?.models.find(m => m.id === d.model); }
  function locked() { return sending || Boolean(d?.attempt); }
  function eligible() {
    return connected() && !loading && !locked() && project() && model() &&
      provider().runtimeModes.includes(d.runtimeMode) && d.text.trim() &&
      ((d.workspace === "local" && (!catalog.refsError || d.localExplicit === true)) ||
        (d.workspace === "worktree" && catalog.isRepo && !catalog.refsError && d.baseRef));
  }
  function redraw() {
    if (state.page !== "create") return;
    const field = document.getElementById("first-message");
    const focused = field && document.activeElement === field;
    const position = field?.scrollTop;
    const selected = focused && [field.selectionStart, field.selectionEnd];
    render();
    const next = document.getElementById("first-message");
    if (next && focused) {
      next.focus({preventScroll:true});
      next.setSelectionRange(...selected);
    }
    if (next && position) next.scrollTop = position;
  }
  function setText(text, selection) {
    if (!d || locked()) return;
    d.text = text;
    caret = selection || [text.length,text.length];
    save();
    const start = document.getElementById("start-thread");
    if (start) start.disabled = !eligible();
  }
  function freshDraft() {
    const t = current();
    const scope = state.project ? JSON.parse(state.project) : null;
    const id = scope?.[0] || state.host || t?.environmentId ||
      (state.envs.length === 1 ? state.envs[0].id : "");
    return {id:guid(), text:"", environmentId:id,
      projectId:scope?.[1] || (t?.environmentId === id ? t.projectId : "") || "",
      instanceId:"", model:"", runtimeMode:"", workspace:"local", baseRef:"", options:[]};
  }
  function open() {
    if (state.busy || state.voice) return;
    d = d || load() || freshDraft();
    catalog = null;
    error = "";
    caret = [d.text.length,d.text.length];
    hostStates = inventory();
    go("create");
    if (connected()) fetchOptions(!d.configured);
  }
  function inventory() { return JSON.stringify([state.error,state.envs.map(e => [e.id,e.name,e.online])]); }
  function sync() {
    if (!d || state.page !== "create" || inventory() === hostStates) return;
    hostStates = inventory();
    if (connected()) fetchOptions(!d.configured);
    else { request++; loading = false; redraw(); }
  }
  function configureDefaults(defaults) {
    d.instanceId = defaults.instanceId || "";
    d.model = defaults.model || "";
    d.options = defaults.options || [];
    d.runtimeMode = defaults.runtimeMode || "";
    d.workspace = defaults.workspace || (catalog.refsError ? "" : "local");
    d.localExplicit = false;
    d.baseRef = defaults.baseRef || "";
    d.startFromOrigin = Boolean(defaults.startFromOrigin);
    d.configured = true;
  }
  function reconcileSettings() {
    if (!catalog.refsError && !d.workspace) d.workspace = catalog.defaults.workspace || "local";
    if (d.workspace === "worktree" && !d.baseRef) d.baseRef = catalog.defaults.baseRef || "";
    const selected = model();
    if (!selected || !Array.isArray(d.options)) return;
    const seen = new Set();
    const valid = d.options.filter(o => {
      const trait = selected.options?.find(t => t.id === o?.id);
      if (!trait || seen.has(o.id)) return false;
      seen.add(o.id);
      return trait.type === "boolean" ? typeof o.value === "boolean" :
        trait.type === "select" && trait.options?.some(v => v.id === o.value);
    });
    if (valid.length !== d.options.length) {
      d.options = valid;
      error = [error, "Model options changed. Review the updated settings."].filter(Boolean).join(" ");
    }
  }
  async function fetchOptions(reset, previousError = "") {
    const seq = ++request;
    loading = true;
    error = previousError;
    redraw();
    try {
      const c = await rpc("creationOptions", {environmentId:d.environmentId, ...(d.projectId ? {projectId:d.projectId} : {})});
      if (seq !== request) return;
      catalog = c;
      if (!locked()) {
        if (!d.projectId && c.projectId) d.projectId = c.projectId;
        if (reset && project()) configureDefaults(c.defaults);
        reconcileSettings();
        save();
      }
    } catch (e) {
      if (seq !== request) return;
      catalog = null;
      error = err(e);
    } finally {
      if (seq === request) { loading = false; redraw(); }
    }
  }
  function leave() {
    if (sending) return;
    save();
    go("live");
  }
  function discard() {
    if (locked()) return;
    modal("Discard new thread draft?", "The first message and destination choices will be removed.", [
      ["Keep editing"], ["Discard", () => {
        try { localStorage.removeItem(storageKey); }
        catch { notification("Unable to remove the saved draft."); return; }
        request++;
        d = null; catalog = null; loading = false; caret = null;
        go("live");
      }],
    ]);
  }
  function changeDestination(environmentId, projectId) {
    if (locked()) return;
    ++request;
    Object.assign(d, {environmentId,projectId,instanceId:"",model:"",options:[],runtimeMode:"",
      workspace:"local",localExplicit:false,baseRef:"",startFromOrigin:false,configured:false});
    catalog = null; loading = false; error = "";
    save();
    if (connected()) fetchOptions(true);
    else redraw();
  }
  function dialog(title) {
    const box = el("dialog","project-dialog create-dialog");
    box.setAttribute("aria-label",title);
    const close = btn("Close", () => box.close(), "pill");
    close.autofocus = true;
    const list = line("project-list scroll");
    box.append(line("project-head", el("h2","",title),close),list);
    box.addEventListener("close", () => box.remove(), {once:true});
    document.body.append(box);
    box.showModal();
    return {box,list};
  }
  function option(bay, name, selected, select, secondary) {
    const button = btn(name, () => {
      if (locked()) return;
      bay.box.close();
      select();
    }, "create-option");
    if (secondary) button.append(el("small","",secondary));
    button.setAttribute("aria-pressed",String(Boolean(selected)));
    bay.list.append(button);
    return button;
  }
  function assign(values) {
    if (locked()) return;
    Object.assign(d,values);
    error = "";
    save();
    redraw();
  }
  function chooseHost() {
    const bay = dialog("Environment");
    for (const e of state.envs)
      option(bay,e.name || e.id,e.id === d.environmentId,() => {
        if (e.id !== d.environmentId) changeDestination(e.id,"");
      },e.online ? "" : "Offline");
    if (!state.envs.length) bay.list.append(empty("No paired environments."));
  }
  function chooseProject() {
    const bay = dialog("Project");
    for (const p of catalog.projects)
      option(bay,p.title || p.id,p.id === d.projectId,() => {
        if (p.id !== d.projectId) changeDestination(d.environmentId,p.id);
      });
  }
  function chooseModel(instance) {
    if (!instance && catalog.providers.length === 1) instance = catalog.providers[0];
    if (!instance) {
      const bay = dialog("Provider");
      for (const p of catalog.providers)
        option(bay,p.label || p.id,p.id === d.instanceId,() => chooseModel(p));
      return;
    }
    const bay = dialog("Model");
    for (const m of instance.models) {
      option(bay,m.label || m.id,instance.id === d.instanceId && m.id === d.model,() => {
        if (instance.id === d.instanceId && m.id === d.model) return;
        const sameDefault = instance.id === catalog.defaults.instanceId && m.id === catalog.defaults.model;
        const modes = instance.runtimeModes;
        const mode = modes.includes(d.runtimeMode) ? d.runtimeMode :
          modes.includes(catalog.defaults.runtimeMode) ? catalog.defaults.runtimeMode : modes[0] || "";
        assign({instanceId:instance.id,model:m.id,options:sameDefault ? catalog.defaults.options || [] : [],runtimeMode:mode});
      });
    }
    if (!instance.models.length) bay.list.append(empty("No available models."));
  }
  function effectiveTrait(trait) {
    return d.options?.find(o => o.id === trait.id)?.value ?? trait.currentValue ??
      trait.options?.find(o => o.isDefault)?.id;
  }
  function traitLabel(trait) {
    const value = effectiveTrait(trait);
    if (value === undefined || value === null) return "Default";
    if (typeof value === "boolean") return value ? "On" : "Off";
    return trait.options?.find(o => o.id === value)?.label || String(value);
  }
  function chooseTraits() {
    const bay = dialog("Model options");
    for (const trait of model().options || []) {
      option(bay,trait.label || trait.id,false,() => {
        const values = dialog(trait.label || trait.id);
        function use(value) {
          const options = (d.options || []).filter(o => o.id !== trait.id);
          if (value !== undefined) options.push({id:trait.id,value});
          assign({options});
        }
        option(values,"Default",!d.options?.some(o => o.id === trait.id),() => use(undefined));
        if (trait.type === "boolean") {
          for (const [value,name] of [[true,"On"],[false,"Off"]])
            option(values,name,effectiveTrait(trait) === value,() => use(value));
        } else for (const v of trait.options || [])
          option(values,v.label || v.id,effectiveTrait(trait) === v.id,() => use(v.id));
      },traitLabel(trait));
    }
  }
  function choosePermissions() {
    const bay = dialog("Permissions");
    for (const id of provider().runtimeModes)
      option(bay,modeNames[id] || id,d.runtimeMode === id,() => assign({runtimeMode:id}));
  }
  function chooseWorkspace() {
    const bay = dialog("Workspace");
    option(bay,"Current checkout",d.workspace === "local" && (!catalog.refsError || d.localExplicit),() => assign({workspace:"local",localExplicit:true}));
    if (catalog.isRepo) option(bay,"New worktree",d.workspace === "worktree",() => chooseRef());
  }
  function chooseRef() {
    const bay = dialog("Base ref");
    const scope = {environmentId:d.environmentId,projectId:d.projectId};
    const next = catalog.nextCursor;
    const query = "";
    const search = btn("Search refs",() => {
      bay.box.close();
      openKeyboard("Search refs",query,value => {
        go("create");
        if (!locked() && d.environmentId === scope.environmentId && d.projectId === scope.projectId) showSearch(value);
      });
    },"pill");
    function showSearch(value) {
      const found = dialog("Base ref");
      loadRefs(found,value,null,false);
    }
    function appendRefs(target,refs) {
      for (const ref of refs || [])
        option(target,ref.name,ref.name === d.baseRef,() => assign({workspace:"worktree",localExplicit:false,baseRef:ref.name}),ref.current ? "Current" : undefined);
    }
    function more(target,q,cursor) {
      if (cursor !== null && cursor !== undefined) {
        const button = btn("More refs",() => {button.remove();loadRefs(target,q,cursor,true);},"pill");
        target.list.append(button);
      }
    }
    async function loadRefs(target,q,cursor,append) {
      const pending = el("p","meta","Loading refs…");
      target.list.append(pending);
      try {
        const result = await rpc("creationOptions",{...scope,query:q,...(cursor == null ? {} : {cursor})});
        if (!target.box.open || d.environmentId !== scope.environmentId || d.projectId !== scope.projectId) return;
        if (result.refsError) {
          target.list.append(el("p","error",result.refsError));
          const retry = btn("Retry refs",() => {
            retry.previousElementSibling?.remove();
            retry.remove();
            loadRefs(target,q,cursor,append);
          },"pill");
          target.list.append(retry);
          return;
        }
        appendRefs(target,result.refs);
        if (!append && !result.refs?.length) target.list.append(empty("No matching refs."));
        more(target,q,result.nextCursor);
      } catch (e) {
        if (target.box.open) target.list.append(el("p","error",err(e)));
      } finally { pending.remove(); }
    }
    bay.list.append(search);
    appendRefs(bay,catalog.refs);
    more(bay,query,next);
  }
  function voice() {
    if (locked() || !d.environmentId) return;
    const activeDraft = d.id;
    startCreateVoice({
      environmentId:d.environmentId,threadId:d.id,title:"New thread",
      address:[host()?.name,project()?.title].filter(Boolean).join(" / "),
      text:d.text,range:caret || [d.text.length,d.text.length],
      onFinal(text,selection,warning) {
        if (d?.id !== activeDraft || locked()) return;
        setText(text,selection);
        error = warning || "";
      },
      onError(reason) { if (d?.id === activeDraft) error = reason; },
      onCancel() {},
    });
  }
  function keyboard() {
    const id = d.id;
    openKeyboard("First message",d.text,(text,selection) => {
      if (d?.id === id) setText(text,selection);
      go("create");
    },false,(text,selection) => { if (d?.id === id) setText(text,selection); }, caret);
  }
  async function submit() {
    if (sending || !connected() || (!d.attempt && !eligible())) return;
    if (!d.attempt) {
      d.attempt = {environmentId:d.environmentId,projectId:d.projectId,clientId:d.id,text:d.text,
        instanceId:d.instanceId,model:d.model,options:d.options || [],runtimeMode:d.runtimeMode,
        interactionMode:"default",workspace:d.workspace,
        ...(d.workspace === "local" && d.localExplicit ? {localExplicit:true} : {}),
        ...(d.workspace === "worktree" ? {baseRef:d.baseRef,startFromOrigin:Boolean(d.startFromOrigin)} : {})};
      if (!save()) {
        d.attempt = null;
        error = "Draft storage is unavailable. Restore storage before starting this thread.";
        redraw(); return;
      }
    }
    const attempt = d.attempt;
    sending = true; error = ""; redraw();
    try {
      const reply = await rpc("launchThread",attempt);
      if (reply?.status === "rejected") {
        d.attempt = null;
        // An edited retry is a new operation. Unknown outcomes always keep the original ID.
        d.id = guid();
        error = reply.error || "T3 rejected this launch. Review the choices and try again.";
        save();
        if (connected()) void fetchOptions(false, error);
      } else if (reply?.status === "created" && reply.threadId) {
        const matches = t => t?.environmentId === attempt.environmentId && t?.projectId === attempt.projectId && t?.id === reply.threadId;
        const row = matches(reply.thread) ? reply.thread : state.threads.find(matches);
        if (!row) {
          error = "Waiting for the confirmed thread to appear. Retry this same launch.";
          scheduleRefresh();
          return;
        }
        await completeNewThread(attempt.environmentId,reply.threadId,row);
        completedDraftId = d.id;
        try { localStorage.removeItem(storageKey); }
        catch {
          try { localStorage.setItem(storageKey,"null"); }
          catch { notification("Thread started. The saved launch receipt could not be cleared."); }
        }
        d = null; catalog = null; ++request; loading = false; caret = null;
      } else error = reply?.error || "Launch unconfirmed. Retry the same launch to check it.";
    } catch (e) {
      error = "Launch unconfirmed. " + err(e);
    } finally {
      sending = false;
      if (d) redraw();
    }
  }
  function setting(name,value,fn,disabled) {
    const b = el("button","create-setting");
    b.type = "button"; b.onclick = fn; b.disabled = Boolean(disabled || locked());
    b.setAttribute("aria-label",name + ": " + value);
    b.append(el("small","",name),el("strong","",value));
    return b;
  }
  function draw() {
    if (!d) { state.page = "live"; live(); return; }
    // A host can reconnect while the full-screen keyboard or recorder is visible.
    if (inventory() !== hostStates) queueMicrotask(sync);
    const left = section("cell rail create-config",label("Destination"));
    const list = line("create-settings scroll");
    const hostLabel = host()?.name || d.environmentId || "Choose environment";
    const projectLabel = project()?.title || d.projectId || "Choose project";
    const selectedModel = model();
    const modelLabel = [provider()?.label || d.instanceId,selectedModel?.label || d.model].filter(Boolean).join(" · ") || "Choose model";
    const waiting = loading || !connected() || !catalog;
    list.append(setting("Environment",hostLabel,chooseHost,!state.envs.length),
      setting("Project",projectLabel,chooseProject,waiting || !catalog?.projects.length),
      setting("Model",modelLabel,() => chooseModel(),waiting || !project() || !catalog?.providers.length),
      setting("Permissions",modeNames[d.runtimeMode] || "Choose permissions",choosePermissions,waiting || !provider()),
      setting("Workspace",d.workspace === "worktree" ? "New worktree · " + (d.baseRef || "Choose base ref") : d.workspace === "local" ? "Current checkout" : "Choose workspace",chooseWorkspace,waiting || !project()));
    if (d.workspace === "worktree") {
      const origin = btn("Start from origin",() => assign({startFromOrigin:!d.startFromOrigin}),"create-option",null,waiting || locked());
      origin.append(el("small","",d.startFromOrigin ? "On" : "Off"));
      origin.setAttribute("aria-label","Start from origin");
      origin.setAttribute("aria-pressed",String(Boolean(d.startFromOrigin)));
      list.append(origin);
    }
    if (selectedModel?.options?.length) {
      const values = selectedModel.options.filter(t => effectiveTrait(t) !== undefined)
        .map(t => (t.label || t.id) + " · " + traitLabel(t));
      const settings = setting("Model options",values.slice(0, 2).join(" / ") +
        (values.length > 2 ? " +" + (values.length - 2) : "") || "Default",chooseTraits,waiting);
      settings.setAttribute("aria-label","Model options");
      list.append(settings);
    }
    left.append(list);
    const field = el("textarea","draft create-prompt");
    field.id = "first-message"; field.value = d.text; field.placeholder = "First message";
    field.setAttribute("aria-label","First message"); field.readOnly = locked();
    field.oninput = () => setText(field.value,[field.selectionStart,field.selectionEnd]);
    const remember = () => { if (field.isConnected) caret = [field.selectionStart,field.selectionEnd]; };
    field.onselect = remember; field.onpointerup = remember;
    const top = section("inset create-head",el("h1","","New thread"),
      el("div","meta",[host()?.name,project()?.title].filter(Boolean).join(" / ")));
    const middle = section("cell create-center",top,section("inset create-editor",field));
    let status = state.error || error;
    if (!status && d.attempt) status = sending ? "Starting thread…" : "Launch unconfirmed. Retry the same launch to check it.";
    if (!status && d.environmentId && !host()?.online) status = hostLabel + " is offline.";
    if (!status && loading) status = "Loading choices…";
    if (!status && !state.envs.length) status = "No paired environments.";
    if (!status && catalog && catalog.projects.length && d.projectId && !project()) status = "Saved project unavailable. Choose another project.";
    if (!status && catalog && !catalog.projects.length) status = "No projects on this host.";
    if (!status && catalog && project() && !catalog.providers.some(p => p.models.length)) status = "No available models on this host.";
    if (catalog?.refsError && !locked()) {
      const refs = line("create-refs-error",el("span","",catalog.refsError),
        btn("Retry refs",() => fetchOptions(false),"pill",null,loading || !connected()));
      refs.setAttribute("role","status");
      middle.append(refs);
    }
    if (status) {
      const msg = el("p","create-status",status); msg.setAttribute("role","status"); middle.append(msg);
    }
    if (error && !catalog && connected() && !locked())
      middle.append(btn("Reload choices",() => fetchOptions(!d.configured),"pill"));
    const actions = section("cell actions create-actions",label("First message"),
      act("Dictate","mic",voice,"",locked() || !d.environmentId),
      act("Keyboard","keyboard",keyboard,"",locked()));
    const start = act(sending ? "Starting…" : d.attempt ? "Retry same launch" : "Start thread","send",submit,"primary hero",
      d.attempt ? sending || !connected() : !eligible());
    start.id = "start-thread";
    actions.append(start,
      btn("Full workspace",() => native("workspace.open",{environmentId:d.environmentId}),"pill",null,!connected() || sending),
      buttonRow(btn("Back",leave,"pill",null,sending),btn("Discard draft",discard,"pill",null,locked())));
    app.append(left,middle,actions);
    if (caret) field.setSelectionRange(...caret);
  }
  return {open,render:draw,sync};
})();
