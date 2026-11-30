"use strict";

// Live thread settings: model/provider, model options, Plan vs Default interaction mode,
// and runtime permissions. Mirrors T3 Code's composer settings on existing threads.
const PanelThreadSettings = (() => {
  const settleMs = 400;
  const fullModeNames = {
    "approval-required": "Approval required",
    "auto-accept-edits": "Auto-accept edits",
    auto: "Auto",
    "full-access": "Full access",
  };
  const compactModeNames = {
    "approval-required": "Approval required",
    "auto-accept-edits": "Auto-accept",
    auto: "Auto",
    "full-access": "Full access",
  };

  let requestSeq = 0;
  let active = null; // { thread, wrap, opened, catalog, draft, loading, saving, error, close }

  function available(t) {
    return Boolean(t && !t.readOnly && online(t));
  }

  function normalizeOptions(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
      if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id || seen.has(item.id))
        continue;
      if (typeof item.value !== "string" && typeof item.value !== "boolean") continue;
      seen.add(item.id);
      out.push({ id: item.id, value: item.value });
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  function optionsEqual(a, b) {
    const left = normalizeOptions(a);
    const right = normalizeOptions(b);
    return (
      left.length === right.length &&
      left.every((item, i) => item.id === right[i]?.id && item.value === right[i]?.value)
    );
  }

  function modelText(t) {
    return (
      [t.providerLabel, t.modelLabel]
        .filter((v, i, a) => v && a.indexOf(v) === i)
        .join(" · ") || "Model unknown"
    );
  }

  function optionTags(t) {
    const list = Array.isArray(t?.modelOptions) ? t.modelOptions : [];
    const tags = [];
    for (const opt of list) {
      if (!opt || typeof opt.id !== "string") continue;
      if (typeof opt.value === "boolean") {
        if (opt.value) tags.push(opt.id);
      } else if (typeof opt.value === "string" && opt.value.trim() && opt.value !== "default") {
        tags.push(opt.value.trim());
      }
      if (tags.length >= 2) break;
    }
    return tags;
  }

  function badgesFor(t) {
    const nodes = [];
    for (const tag of optionTags(t)) {
      nodes.push(el("span", "ts-badge ts-badge-opt", tag));
    }
    if (t.interactionMode === "plan") {
      nodes.push(el("span", "ts-badge ts-badge-plan", "Plan"));
    }
    const modeLabel = t.runtimeMode ? compactModeNames[t.runtimeMode] || t.runtimeMode : "";
    if (modeLabel) {
      const badge = el("span", "ts-badge ts-badge-mode", modeLabel);
      badge.dataset.mode = t.runtimeMode;
      nodes.push(badge);
    }
    return nodes;
  }

  function summaryDescription(t) {
    const parts = [modelText(t), ...optionTags(t)];
    if (t.interactionMode === "plan") parts.push("Plan mode");
    if (t.runtimeMode && fullModeNames[t.runtimeMode]) parts.push(fullModeNames[t.runtimeMode]);
    return parts.join(", ");
  }

  // Trigger in titleCard(t)'s .title-meta row. Keeps .title-model class for layout/tests.
  function control(t) {
    const interactive = available(t);
    const node = el(
      interactive ? "button" : "div",
      "title-model " + (interactive ? "thread-settings-chip" : "thread-settings-inert"),
    );
    const name = el("span", "ts-model-name", modelText(t));
    node.append(T3Identity.modelIcon(t), name, ...badgesFor(t));
    if (interactive) {
      node.type = "button";
      node.id = "thread-settings-chip";
      node.setAttribute("aria-haspopup", "dialog");
      node.setAttribute("aria-label", "Thread settings: " + summaryDescription(t));
      node.onclick = () => open(t);
    }
    return node;
  }

  // Compact trigger/summary on the review screen's side pane.
  function reviewControl(t) {
    if (!t) return null;
    const interactive = available(t);
    const node = el(
      interactive ? "button" : "div",
      "review-settings-chip" + (interactive ? "" : " review-settings-inert"),
    );
    const shortModel = t.modelLabel || t.providerLabel || "Model unknown";
    const top = line("review-settings-top", T3Identity.modelIcon(t), el("span", "ts-model-name", shortModel));
    node.append(top);
    const badges = badgesFor(t);
    if (badges.length) node.append(line("review-settings-badges", ...badges));
    if (interactive) {
      node.type = "button";
      node.id = "review-settings-chip";
      node.disabled = Boolean(state.busy);
      node.setAttribute("aria-haspopup", "dialog");
      node.setAttribute("aria-label", "Thread settings: " + summaryDescription(t));
      node.onclick = () => open(t);
    }
    return node;
  }

  function findProvider(catalog, instanceId) {
    return catalog?.providers?.find((p) => p.id === instanceId) || null;
  }

  function findModel(provider, modelId) {
    return provider?.models?.find((m) => m.id === modelId) || null;
  }

  function filterValidOptions(rawOptions, descriptors) {
    const out = [];
    const seen = new Set();
    for (const o of normalizeOptions(rawOptions)) {
      const d = (descriptors || []).find((item) => item.id === o.id);
      if (!d || seen.has(o.id)) continue;
      if (d.type === "boolean" && typeof o.value === "boolean") {
        seen.add(o.id);
        out.push(o);
      } else if (d.type === "select" && d.options?.some((v) => v.id === o.value)) {
        seen.add(o.id);
        out.push(o);
      }
    }
    return out;
  }

  function initDraft(catalog) {
    const cur = catalog.current || {};
    return {
      instanceId: cur.instanceId || catalog.providers[0]?.id || "",
      model: cur.model || "",
      options: normalizeOptions(cur.options),
      interactionMode: cur.interactionMode === "plan" ? "plan" : "default",
      runtimeMode: cur.runtimeMode || "",
    };
  }

  function diffState(catalog, draft) {
    if (!catalog || !draft) return { dirty: false, modelChanged: false, interactionChanged: false, runtimeChanged: false };
    const cur = catalog.current || {};
    const curOptions = normalizeOptions(cur.options);
    const draftOptions = normalizeOptions(draft.options);
    const modelChanged =
      draft.instanceId !== (cur.instanceId || "") ||
      draft.model !== (cur.model || "") ||
      !optionsEqual(draftOptions, curOptions);
    const interactionChanged = draft.interactionMode !== (cur.interactionMode === "plan" ? "plan" : "default");
    const runtimeChanged = draft.runtimeMode !== (cur.runtimeMode || "");
    return {
      dirty: modelChanged || interactionChanged || runtimeChanged,
      modelChanged,
      interactionChanged,
      runtimeChanged,
    };
  }

  function isValidSelection(catalog, draft) {
    if (!catalog || !draft) return false;
    const diff = diffState(catalog, draft);
    if (!diff.dirty) return false;
    const provider = findProvider(catalog, draft.instanceId);
    if (diff.modelChanged) {
      if (!provider) return false;
      const model = findModel(provider, draft.model);
      if (!model) return false;
      const valid = filterValidOptions(draft.options, model.options);
      if (valid.length !== normalizeOptions(draft.options).length) return false;
    }
    if (diff.interactionChanged && draft.interactionMode === "plan" && !provider?.plan) return false;
    if (diff.runtimeChanged && (!provider || !provider.runtimeModes.includes(draft.runtimeMode))) return false;
    return true;
  }

  function selectProvider(session, providerId) {
    const { catalog, draft } = session;
    const provider = findProvider(catalog, providerId);
    if (!provider || draft.instanceId === provider.id) return;
    const cur = catalog.current || {};
    draft.instanceId = provider.id;
    const restoreOriginal = provider.id === cur.instanceId && findModel(provider, cur.model);
    const nextModel = restoreOriginal || provider.models.find((m) => m.isDefault) || provider.models[0];
    draft.model = nextModel?.id || "";
    draft.options = restoreOriginal
      ? filterValidOptions(cur.options, nextModel?.options)
      : [];
    if (!provider.plan && draft.interactionMode === "plan") draft.interactionMode = "default";
    if (!provider.runtimeModes.includes(draft.runtimeMode)) {
      draft.runtimeMode = provider.runtimeModes.includes(cur.runtimeMode)
        ? cur.runtimeMode
        : provider.runtimeModes[0] || "";
    }
    session.error = "";
    drawSheet(session);
  }

  function selectModel(session, modelId) {
    const { catalog, draft } = session;
    const provider = findProvider(catalog, draft.instanceId);
    const model = findModel(provider, modelId);
    if (!model || draft.model === model.id) return;
    const cur = catalog.current || {};
    draft.model = model.id;
    if (draft.instanceId === cur.instanceId && model.id === cur.model) {
      draft.options = filterValidOptions(cur.options, model.options);
    } else {
      draft.options = filterValidOptions(draft.options, model.options);
    }
    session.error = "";
    drawSheet(session);
  }

  function setOptionValue(session, id, value) {
    const { draft } = session;
    const next = normalizeOptions(draft.options).filter((o) => o.id !== id);
    if (value !== undefined) next.push({ id, value });
    draft.options = normalizeOptions(next);
    session.error = "";
    drawSheet(session);
  }

  function applyRowLocally(updated) {
    if (!updated?.id || !updated?.environmentId) return;
    const idx = state.threads.findIndex(
      (item) => item.id === updated.id && item.environmentId === updated.environmentId,
    );
    if (idx >= 0) {
      state.threads[idx] = updated;
    }
  }

  async function save(session) {
    if (session.saving || !session.catalog) return;
    const diff = diffState(session.catalog, session.draft);
    if (!diff.dirty || !isValidSelection(session.catalog, session.draft)) return;
    const payload = { ...target(session.thread) };
    if (diff.modelChanged) {
      payload.instanceId = session.draft.instanceId;
      payload.model = session.draft.model;
      payload.options = normalizeOptions(session.draft.options);
    }
    if (diff.interactionChanged) payload.interactionMode = session.draft.interactionMode;
    if (diff.runtimeChanged) payload.runtimeMode = session.draft.runtimeMode;

    session.saving = true;
    session.error = "";
    drawSheet(session);
    try {
      const reply = await rpc("threadSettings.update", payload);
      if (active !== session) return;
      if (reply?.thread) applyRowLocally(reply.thread);
      if (reply?.status === "updated") {
        session.close();
        notification("Thread settings updated.", 4000, key(session.thread));
        if (state.page === "live") render();
        else if (state.page === "review") refreshReview();
        scheduleRefresh();
        refreshDetail(reply.thread || session.thread);
        return;
      }
      const message =
        reply?.status === "rejected"
          ? reply.error || "Could not update thread settings."
          : "Settings change unconfirmed. Check the thread before trying again.";
      session.error = message;
      notification(message, 5000, key(session.thread));
      if (reply?.thread) {
        if (state.page === "live") render();
        else if (state.page === "review") refreshReview();
      }
      scheduleRefresh();
    } catch (e) {
      if (active !== session) return;
      const message = err(e);
      session.error = message;
      notification(message, 5000, key(session.thread));
      scheduleRefresh();
    } finally {
      if (active === session) {
        session.saving = false;
        drawSheet(session);
      }
    }
  }

  async function loadOptions(session) {
    const seq = ++requestSeq;
    session.loading = true;
    session.error = "";
    drawSheet(session);
    try {
      const catalog = await rpc("threadSettings.options", target(session.thread));
      if (seq !== requestSeq || active !== session) return;
      session.catalog = catalog;
      session.draft = initDraft(catalog);
      session.loading = false;
      drawSheet(session);
    } catch (e) {
      if (seq !== requestSeq || active !== session) return;
      session.loading = false;
      session.catalog = null;
      session.error = err(e);
      drawSheet(session);
    }
  }

  function renderOptionControls(session, model) {
    const descriptors = model?.options || [];
    if (!descriptors.length) return null;
    const singleSelect = descriptors.length === 1 && descriptors[0].type === "select";
    const box = el("div", "ts-group");
    box.append(label(singleSelect ? (descriptors[0].label || descriptors[0].id) : "Model options"));
    const list = el("div", "ts-options");
    for (const d of descriptors) {
      const row = el("div", "ts-option-row");
      const override = session.draft.options.find((o) => o.id === d.id);
      if (d.type === "boolean") {
        const inherited = typeof d.currentValue === "boolean" ? d.currentValue : false;
        const effective = override !== undefined ? Boolean(override.value) : inherited;
        const toggle = el("button", "pill ts-choice ts-toggle");
        toggle.type = "button";
        toggle.disabled = session.saving;
        toggle.dataset.optionId = d.id;
        toggle.setAttribute("aria-pressed", String(effective));
        toggle.append(el("span", "", d.label || d.id), el("small", "", effective ? "On" : "Off"));
        toggle.onclick = () => {
          const next = !effective;
          setOptionValue(session, d.id, next === inherited ? undefined : next);
        };
        row.append(toggle);
      } else if (d.type === "select") {
        if (!singleSelect) row.append(el("span", "ts-option-label", d.label || d.id));
        const choices = line("ts-choices");
        const inherited = d.currentValue ?? d.options?.find((v) => v.isDefault)?.id;
        const inheritedLabel = d.options?.find((v) => v.id === inherited)?.label;
        const defBtn = btn(
          inheritedLabel ? "Inherit (" + inheritedLabel + ")" : "Inherit default",
          () => setOptionValue(session, d.id, undefined),
          "pill ts-choice",
          null,
          session.saving,
        );
        defBtn.dataset.optionId = d.id;
        defBtn.dataset.optionValue = "";
        defBtn.setAttribute("aria-pressed", String(override === undefined));
        choices.append(defBtn);
        for (const opt of d.options || []) {
          const b = btn(
            opt.label || opt.id,
            () => setOptionValue(session, d.id, opt.id),
            "pill ts-choice",
            null,
            session.saving,
          );
          b.dataset.optionId = d.id;
          b.dataset.optionValue = opt.id;
          b.setAttribute("aria-pressed", String(override?.value === opt.id));
          choices.append(b);
        }
        row.append(choices);
      }
      list.append(row);
    }
    box.append(list);
    return box;
  }

  function drawSheet(session) {
    const { wrap, thread, catalog, draft, loading, saving, error } = session;
    const guarded = (fn) => () => {
      if (performance.now() - session.opened < settleMs) return;
      fn?.();
    };
    const prevBody = wrap.querySelector(".ts-body");
    const scrollTop = prevBody ? prevBody.scrollTop : 0;

    const head = line(
      "ts-head",
      el("h2", "", "Thread settings"),
      el("span", "ts-subtitle", thread.title || "Untitled thread"),
    );

    const body = el("div", "ts-body scroll");
    if (loading) {
      body.classList.add("ts-body-single");
      body.append(el("p", "ts-status", "Loading host models and settings…"));
    } else if (!catalog) {
      body.classList.add("ts-body-single");
      body.append(
        el("p", "error ts-error", error || "Could not load thread settings."),
        line(
          "ts-retry-row",
          btn("Retry", () => loadOptions(session), "pill primary", "retry"),
        ),
      );
    } else if (!catalog.providers.length) {
      body.classList.add("ts-body-single");
      body.append(
        el("p", "ts-status", "No available providers or models on this host."),
        line(
          "ts-retry-row",
          btn("Retry", () => loadOptions(session), "pill", "retry"),
        ),
      );
    } else {
      const left = el("div", "ts-col");
      const right = el("div", "ts-col");
      const provider = findProvider(catalog, draft.instanceId);
      const model = findModel(provider, draft.model);

      // Provider selector
      const provGroup = el("div", "ts-group");
      provGroup.append(label("Provider"));
      const provChoices = line("ts-choices");
      for (const p of catalog.providers) {
        const b = btn(
          p.label || p.id,
          () => selectProvider(session, p.id),
          "pill ts-choice",
          null,
          saving,
        );
        b.dataset.providerId = p.id;
        b.setAttribute("aria-pressed", String(p.id === draft.instanceId));
        provChoices.append(b);
      }
      provGroup.append(provChoices);
      // Provider + Interaction mode side-by-side on row 1 of left column for balanced 2-row symmetry
      const leftTop = line("ts-left-top");
      leftTop.append(provGroup);

      // Interaction mode (Default / Plan) when provider supports plan
      if (provider?.plan) {
        const modeGroup = el("div", "ts-group");
        modeGroup.append(label("Interaction mode"));
        const modeChoices = line("ts-choices");
        for (const [id, text] of [
          ["default", "Default"],
          ["plan", "Plan"],
        ]) {
          const b = btn(
            text,
            () => {
              if (draft.interactionMode === id) return;
              draft.interactionMode = id;
              session.error = "";
              drawSheet(session);
            },
            "pill ts-choice",
            null,
            saving,
          );
          b.dataset.interactionMode = id;
          b.setAttribute("aria-pressed", String(draft.interactionMode === id));
          modeChoices.append(b);
        }
        modeGroup.append(modeChoices);
        leftTop.append(modeGroup);
      }
      left.append(leftTop);

      // Model selector
      const modelGroup = el("div", "ts-group");
      modelGroup.append(label("Model"));
      const modelChoices = line("ts-choices");
      for (const m of provider?.models || []) {
        const b = btn(
          m.label || m.id,
          () => selectModel(session, m.id),
          "pill ts-choice",
          null,
          saving,
        );
        b.dataset.modelId = m.id;
        b.setAttribute("aria-pressed", String(m.id === draft.model));
        modelChoices.append(b);
      }
      if (!provider?.models?.length) {
        modelChoices.append(el("span", "ts-muted", "No available models for this provider."));
      }
      modelGroup.append(modelChoices);
      left.append(modelGroup);

      // Model options
      const optBox = renderOptionControls(session, model);
      if (optBox) right.append(optBox);

      // Runtime permissions
      if (provider?.runtimeModes?.length) {
        const permGroup = el("div", "ts-group");
        permGroup.append(label("Permissions"));
        const permChoices = line("ts-choices");
        for (const modeId of provider.runtimeModes) {
          const b = btn(
            fullModeNames[modeId] || modeId,
            () => {
              if (draft.runtimeMode === modeId) return;
              draft.runtimeMode = modeId;
              session.error = "";
              drawSheet(session);
            },
            "pill ts-choice",
            null,
            saving,
          );
          b.dataset.runtimeMode = modeId;
          b.setAttribute("aria-pressed", String(draft.runtimeMode === modeId));
          permChoices.append(b);
        }
        permGroup.append(permChoices);
        right.append(permGroup);
      }

      body.append(left, right);
    }

    const cancel = btn("Cancel", guarded(() => session.close()), "pill", null, saving);
    const canSave = !loading && !saving && isValidSelection(catalog, draft);
    const saveBtn = btn(
      saving ? "Saving…" : "Save settings",
      guarded(() => save(session)),
      "pill primary ts-save",
      "ok",
      !canSave,
    );
    saveBtn.id = "thread-settings-save";
    const foot = line("modal-foot", cancel, saveBtn);

    const dialog = section(
      "dialog ts-dialog",
      head,
      ...(error && catalog ? [el("p", "error ts-error", error)] : []),
      body,
      foot,
    );
    wrap.replaceChildren(dialog);
    if (scrollTop) body.scrollTop = scrollTop;
  }

  function open(t) {
    if (!available(t)) return;
    if (active) active.close();
    document.getElementById("thread-settings-sheet")?.remove();
    const wrap = el("div", "dialog-wrap");
    wrap.id = "thread-settings-sheet";
    wrap.role = "dialog";
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", "Thread settings");
    const session = {
      thread: t,
      wrap,
      opened: performance.now(),
      catalog: null,
      draft: null,
      loading: true,
      saving: false,
      error: "",
      close: null,
    };
    const onEscape = (event) => {
      if (event.key === "Escape" && !session.saving) session.close();
    };
    session.close = () => {
      if (active === session) active = null;
      requestSeq++;
      wrap.remove();
      document.removeEventListener("keydown", onEscape, true);
    };
    wrap.onclick = (event) => {
      if (event.target === wrap && !session.saving && performance.now() - session.opened >= settleMs)
        session.close();
    };
    active = session;
    document.body.append(wrap);
    document.addEventListener("keydown", onEscape, true);
    drawSheet(session);
    void loadOptions(session);
  }

  return {
    available,
    control,
    reviewControl,
    open,
    fullModeNames,
    compactModeNames,
  };
})();
