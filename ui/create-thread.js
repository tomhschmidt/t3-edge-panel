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
  let hostProjectPicker = null;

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
  function hasDraft(value) {
    // Older saved drafts did not track deliberate settings changes.
    return Boolean(value && (value.text || value.touched || value.attempt ||
      (value.configured && value.touched === undefined)));
  }
  function railLabel() {
    const value = d || load();
    if (value?.attempt) return "Check launch";
    return hasDraft(value) ? "Resume draft" : "New thread";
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
    const details = document.querySelector(".create-receipt-detail");
    const expanded = details?.open;
    const receiptScroll = details?.parentElement.scrollTop;
    const selected = focused && [field.selectionStart, field.selectionEnd];
    render();
    const next = document.getElementById("first-message");
    if (next && focused) {
      next.focus({preventScroll:true});
      next.setSelectionRange(...selected);
    }
    if (next && position) next.scrollTop = position;
    if (expanded) {
      const currentDetails = document.querySelector(".create-receipt-detail");
      if (currentDetails) {
        currentDetails.open = true;
        currentDetails.parentElement.scrollTop = receiptScroll;
      }
    }
  }
  function setText(text, selection) {
    if (!d || locked()) return;
    d.text = text;
    caret = selection || [text.length,text.length];
    save();
    const start = document.getElementById("start-thread");
    if (start) {
      start.disabled = !eligible();
      const hint = document.getElementById("launch-hint");
      if (hint) hint.textContent = launchHint();
      const back = document.querySelector(".create-keep span");
      if (back) back.textContent = hasDraft(d) ? "Keep draft" : "Back";
    }
  }
  function freshDraft() {
    const t = current();
    const scope = state.project ? JSON.parse(state.project) : null;
    const id = scope?.[0] || state.host || t?.environmentId ||
      (state.envs.length === 1 ? state.envs[0].id : "");
    return {id:guid(), text:"", touched:false, environmentId:id,
      projectId:scope?.[1] || (t?.environmentId === id ? t.projectId : "") || "",
      instanceId:"", model:"", runtimeMode:"", workspace:"local", baseRef:"", options:[]};
  }
  function open() {
    if (state.busy || state.voice) return;
    const saved = d || load();
    d = hasDraft(saved) ? saved : freshDraft();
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
    else { request++; loading = false; redraw(); updateHostProjectPicker(); }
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
      if (seq === request) { loading = false; redraw(); updateHostProjectPicker(); }
    }
  }
  function leave() {
    if (sending) return;
    const persisted = save();
    go("live");
    if (!persisted) notification("Draft kept for this session. Storage is unavailable.");
  }
  function discard() {
    if (locked()) return;
    const bay = dialog("Discard new thread draft?");
    bay.list.append(el("p","create-discard-note","This removes the first message and its settings from this Mac."));
    bay.list.append(btn("Keep editing",() => bay.box.close(),"pill"));
    const remove = btn("Discard",() => {
        try { localStorage.removeItem(storageKey); }
        catch {
          bay.box.close();
          notification("Storage is unavailable. The draft is still here.");
          return;
        }
        request++;
        d = null; catalog = null; loading = false; caret = null;
        bay.box.close(); go("live");
    },"pill create-destructive");
    bay.list.append(remove);
  }
  function changeDestination(environmentId, projectId) {
    if (locked()) return;
    ++request;
    Object.assign(d, {environmentId,projectId,instanceId:"",model:"",options:[],runtimeMode:"",
      workspace:"local",localExplicit:false,baseRef:"",startFromOrigin:false,configured:false,touched:true});
    catalog = null; loading = false; error = "";
    save();
    if (connected()) return fetchOptions(true);
    redraw();
  }
  function dialog(title, parent) {
    const box = el("dialog","project-dialog create-dialog");
    box.setAttribute("aria-label",title);
    const close = btn("Close", () => box.close(), "pill");
    close.autofocus = true;
    const list = line("project-list scroll");
    const heading = el("div","create-dialog-title");
    if (parent) heading.append(el("span","create-context",parent));
    heading.append(el("h2","",title));
    box.append(line("project-head",heading,close),list);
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
    if (selected) button.append(icon("ok"));
    button.setAttribute("aria-pressed",String(Boolean(selected)));
    bay.list.append(button);
    return button;
  }
  function assign(values) {
    if (locked()) return;
    Object.assign(d,values,{touched:true});
    error = "";
    save();
    redraw();
  }
  function chooseHost() {
    const bay = dialog("Environment");
    for (const e of state.envs)
      option(bay,e.name || e.id,e.id === d.environmentId,() => {
        if (e.id === d.environmentId) return;
        changeDestination(e.id,"");
        if (!e.online) return;
        const picker = dialog("Project",e.name);
        hostProjectPicker = {picker,environmentId:e.id};
        picker.box.addEventListener("close",() => {
          if (hostProjectPicker?.picker === picker) hostProjectPicker = null;
        },{once:true});
        updateHostProjectPicker();
      },e.online ? "" : "Offline");
    if (!state.envs.length) bay.list.append(empty("No paired environments."));
  }
  function updateHostProjectPicker() {
    if (!hostProjectPicker || hostProjectPicker.environmentId !== d?.environmentId) return;
    const {picker} = hostProjectPicker;
    if (!picker.box.open) return;
    picker.list.replaceChildren();
    if (!connected()) picker.list.append(empty("This environment is offline."));
    else if (loading) picker.list.append(el("p","meta","Loading projects…"));
    else if (catalog) projectRows(picker);
    else picker.list.append(el("p","error",error || "Projects unavailable."),
      btn("Retry",() => { fetchOptions(!d.configured); updateHostProjectPicker(); },"pill"));
  }
  function chooseProject() {
    projectRows(dialog("Project",host()?.name));
  }
  function projectRows(bay) {
    if (!catalog.projects.length) bay.list.append(empty("No projects on this host."));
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
    const bay = dialog("Model",[host()?.name,instance.label].filter(Boolean).join(" / "));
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
    const bay = dialog("Model options",model()?.label);
    for (const trait of model().options || []) {
      const group = el("fieldset","create-trait");
      group.append(el("legend","",trait.label || trait.id));
      const choices = line("create-trait-choices");
      const override = d.options?.find(o => o.id === trait.id);
      const values = trait.type === "boolean" ? [{id:true,label:"On"},{id:false,label:"Off"}] : trait.options || [];
      const inherited = trait.currentValue ?? values.find(v => v.isDefault)?.id;
      const inheritedLabel = values.find(v => v.id === inherited)?.label;
      for (const v of [{id:undefined,label:inheritedLabel ? "Default · " + inheritedLabel : "Default"}, ...values]) {
        option({box:bay.box,list:choices},v.label || String(v.id),override?.value === v.id,() => {
          const options = (d.options || []).filter(o => o.id !== trait.id);
          if (v.id !== undefined) options.push({id:trait.id,value:v.id});
          assign({options});
        });
      }
      group.append(choices); bay.list.append(group);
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
  function insertCommand({ kind, name }) {
    if (!d || locked()) return;
    const next = PanelComposerHelpers.insertToken(d.text, caret, kind, name);
    setText(next.text, next.caret);
    redraw();
    const field = document.getElementById("first-message");
    if (field) field.setSelectionRange(...next.caret);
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
        d.attempt = null; delete d.launchError;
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
        const railAction = document.querySelector(".rail-new span");
        if (railAction) railAction.textContent = railLabel();
      } else error = reply?.error || "Launch unconfirmed. Retry the same launch to check it.";
    } catch (e) {
      error = "Launch unconfirmed. " + err(e);
    } finally {
      sending = false;
      if (d) {
        if (d.attempt && error) { d.launchError = error; save(); }
        redraw();
      }
    }
  }
  function setting(name,value,fn,disabled) {
    const b = el("button","create-setting");
    b.type = "button"; b.onclick = fn; b.disabled = Boolean(disabled || locked());
    b.setAttribute("aria-label",name + ": " + value);
    b.append(el("small","",name),el("strong","",value));
    return b;
  }
  function launchHint() {
    if (!d.environmentId) return "Choose an environment.";
    if (!connected()) return "Connect the destination to start.";
    if (loading) return "Loading settings…";
    if (!project()) return "Choose a project.";
    if (!model()) return "Choose an available model.";
    if (!provider().runtimeModes.includes(d.runtimeMode)) return "Choose permissions.";
    if (!d.text.trim()) return "Type or dictate a first message.";
    if (!eligible()) return "Review the workspace settings.";
    return "";
  }
  function draftActions() {
    const bay = dialog("Draft actions",host()?.name);
    bay.list.append(btn("Full workspace",() => {
      bay.box.close(); native("workspace.open",{environmentId:d.environmentId});
    },"create-option","workspace",!connected() || locked()));
    bay.list.append(btn("Discard draft",() => { bay.box.close(); discard(); },"create-option create-destructive","no",locked()));
  }
  function draw() {
    if (!d) { state.page = "live"; live(); return; }
    // A host can reconnect while the full-screen keyboard or recorder is visible.
    if (inventory() !== hostStates) queueMicrotask(sync);
    const left = section("cell rail create-config",label(d.attempt ? "Submitted settings" : "Thread settings"));
    const list = line("create-settings scroll");
    const hostLabel = host()?.name || d.environmentId || "Choose environment";
    const projectLabel = project()?.title || d.projectId || "Choose project";
    const selectedModel = model();
    const modelLabel = [provider()?.label || d.instanceId,selectedModel?.label || d.model].filter(Boolean).join(" · ") || "Choose model";
    const waiting = loading || !connected() || !catalog;
    const permBtn = setting("Permissions",modeNames[d.runtimeMode] || "Choose permissions",choosePermissions,waiting || !provider());
    if (d.runtimeMode) permBtn.dataset.runtimeMode = d.runtimeMode;
    list.append(setting("Environment",hostLabel,chooseHost,!state.envs.length),
      setting("Project",projectLabel,chooseProject,waiting || !catalog?.projects.length),
      setting("Model",modelLabel,() => chooseModel(),waiting || !project() || !catalog?.providers.length),
      permBtn,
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
    left.classList.toggle("receipt-settings",Boolean(d.attempt));
    const field = el("textarea","draft create-prompt");
    field.id = "first-message"; field.value = d.text; field.placeholder = "What should the agent work on?";
    field.setAttribute("aria-label","First message"); field.readOnly = locked();
    field.oninput = () => setText(field.value,[field.selectionStart,field.selectionEnd]);
    const remember = () => { if (field.isConnected) caret = [field.selectionStart,field.selectionEnd]; };
    field.onselect = remember; field.onpointerup = remember;
    const top = section("inset create-head",el("h1","",d.attempt ? "Submitted message" : "New thread"),
      el("div","meta",[host()?.name,project()?.title].filter(Boolean).join(" / ")));
    const middle = section("cell create-center",top,section("inset create-editor",field));
    let status = state.error || error;
    if (d.attempt) status = "";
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
    const actions = section("cell actions create-actions");
    if (d.attempt) {
      const receipt = section("create-receipt",icon("attention"),
        el("h2","", sending ? "Checking launch…" : "Launch unconfirmed"),
        el("p","",sending ? "Waiting for the host." : "The thread may already exist. Retry checks this same launch without starting a second thread."));
      receipt.setAttribute("role","status");
      if (!connected() && !sending) receipt.append(el("strong","","Reconnect to " + hostLabel + " to retry."));
      const diagnostic = error || d.launchError;
      if (!sending && diagnostic) {
        const details = el("details","create-receipt-detail");
        details.append(el("summary","","Launch details"),el("p","",diagnostic));
        receipt.append(details);
      }
      actions.append(receipt);
    } else {
      const inputs = line("create-inputs",
        act("Dictate","mic",voice,"",!d.environmentId),act("Keyboard","keyboard",keyboard));
      if (d.environmentId && d.instanceId) {
        inputs.append(PanelComposerHelpers.commandsButton({
          environmentId: d.environmentId,
          projectId: d.projectId || undefined,
          instanceId: d.instanceId,
          title: "New thread",
          disabled: !connected() || locked() || loading,
          beforeOpen: () => {
            const field = document.getElementById("first-message");
            if (field) caret = [field.selectionStart, field.selectionEnd];
          },
          onInsert: insertCommand,
        }));
      }
      actions.append(label("First message"), inputs);
    }
    const start = act(sending ? "Checking…" : d.attempt ? "Retry same launch" : "Start thread",
      d.attempt ? "retry" : "send",submit,"create-launch" + (d.attempt ? " create-retry" : ""),d.attempt ? sending || !connected() : !eligible());
    start.id = "start-thread";
    actions.append(start);
    if (!d.attempt) {
      const hint = el("span","create-hint",launchHint()); hint.id = "launch-hint";
      start.setAttribute("aria-describedby",hint.id); actions.append(hint);
    }
    const keep = btn(d.attempt ? "Back to threads" : hasDraft(d) ? "Keep draft" : "Back",leave,"pill create-keep","back",sending);
    const footer = line("create-footer",keep);
    if (d.attempt) footer.append(btn("Full workspace",() => native("workspace.open",{environmentId:d.environmentId}),"pill","workspace",sending || !connected()));
    else footer.append(btn("Draft actions",draftActions,"pill","detail",sending));
    actions.append(footer);
    app.append(left,middle,actions);
    if (caret) field.setSelectionRange(...caret);
  }
  return {open,render:draw,sync,railLabel};
})();
