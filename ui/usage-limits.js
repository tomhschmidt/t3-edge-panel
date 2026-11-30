"use strict";

const usageLimits = (() => {
  const providers = [["codex", "Codex"], ["claude", "Claude"], ["gemini", "Gemini"]];
  const dateFormat = new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  let readings = {};
  let dialog;

  // Readings follow the selected thread's host. With nothing selected, the
  // backend's dashboard view is this Mac.
  function view() {
    const selected = typeof current === "function" ? current()?.environmentId : null;
    const hosts = readings.environments || {};
    if (selected && Object.hasOwn(hosts, selected)) return hosts[selected];
    return readings.dashboard || readings;
  }

  function hostName(v) {
    return v.host || "This Mac";
  }

  function windows(reading) {
    return (reading?.windows || []).filter(w =>
      Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && w.usedPercent <= 100);
  }

  function remaining(used) {
    const left = 100 - used;
    if (left > 0 && left < 1) return "<1%";
    if (left < 100 && left > 99) return ">99%";
    return Math.round(left) + "%";
  }

  function stamp(value) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? dateFormat.format(ms) : "";
  }

  function stale(reading) {
    return reading?.status === "stale" || reading?.stale === true;
  }

  // Readings borrowed from this Mac while another host is selected.
  function borrowed(v, reading) {
    return !v.local && reading?.source === "mac";
  }

  function fallbackNote(v, reading, name) {
    const host = hostName(v);
    const why = reading.fallback === "offline" ? host + " is offline."
      : reading.fallback === "unavailable" ? host + " could not read " + name + " limits."
        : host + " does not report " + name + " limits.";
    return why + " Showing this Mac’s account.";
  }

  function meter(left) {
    const bar = el("span", "quota-meter");
    bar.setAttribute("aria-hidden", "true");
    const fill = el("i");
    fill.style.width = left + "%";
    if (left <= 20) fill.className = "quota-low";
    bar.append(fill);
    return bar;
  }

  function paintSummary(button) {
    const v = view();
    const cells = line("quota-summary");
    const descriptions = [];
    let hasAny = false;
    for (const [id, name] of providers) {
      const reading = v[id];
      // Overage budgets apply only once the plan windows run out.
      const limits = windows(reading).filter(w => w.summary !== false);
      const used = limits.length ? Math.max(...limits.map(w => w.usedPercent)) : null;
      if (used !== null) hasAny = true;
      const value = used === null ? "—" : remaining(used);
      const saved = used !== null && stale(reading);
      const missing = reading?.needsUsageAccess ? "needs usage access"
        : reading?.loading ? "checking" : "unavailable";
      descriptions.push(name + " " + (used === null ? missing : (saved ? "last known " : "") + value +
        (borrowed(v, reading) ? " from this Mac" : "")));
      const cell = el("span", "quota-cell");
      cell.append(line("quota-name", el("span", "", name), el("strong", "", saved ? "~" + value : value)));
      if (used !== null) cell.append(meter(100 - used));
      else cell.classList.add("quota-unknown");
      cells.append(cell);
    }
    const title = v.local === false ? "Lowest quota · " + hostName(v) : "Lowest quota remaining";
    const heading = el("span", "quota-heading");
    const chevron = el("span", "quota-chevron");
    chevron.setAttribute("aria-hidden", "true");
    button.setAttribute("aria-label", title + ". " + descriptions.join(", ") + ". Show usage limits");
    if (!hasAny) {
      const anyLoading = providers.some(([id]) => v[id]?.loading);
      const emptyLabel = anyLoading
        ? "Checking usage limits…"
        : v.local === false
          ? "Usage limits · " + hostName(v)
          : "Usage limits · tap to check";
      button.classList.add("quota-empty");
      heading.append(el("span", "quota-host quota-empty-label", emptyLabel), chevron);
      button.replaceChildren(heading);
      return;
    }
    button.classList.remove("quota-empty");
    heading.append(el("span", "quota-host", title), chevron);
    button.replaceChildren(heading, cells);
  }

  function paintDetails() {
    const v = view();
    dialog.querySelector("h2").textContent = "Usage limits · " + hostName(v);
    const body = dialog.querySelector(".quota-details");
    const sections = providers.map(([id, name]) => {
      const reading = v[id];
      const captured = stamp(reading?.updatedAt);
      const limits = windows(reading);
      const group = section("quota-provider");
      group.append(el("h3", "", id === "gemini" ? "Gemini · Antigravity" : name));
      if (captured && limits.length) group.append(el("small", "quota-stamp",
        (borrowed(v, reading) ? "This Mac · " : "") + (stale(reading) ? "Last known · " : "Updated ") + captured));
      if (borrowed(v, reading)) group.append(el("small", "quota-source", fallbackNote(v, reading, name)));
      if (!limits.length) group.append(el("p", "quota-unavailable", reading?.needsUsageAccess
        ? "Allow usage access for " + name + " in T3 on " + hostName(v) + " to show its limits."
        : reading?.loading ? "Checking…" : reading?.reason || "Usage unavailable"));
      for (const w of limits) {
        const reset = stamp(w.resetsAt);
        const row = line("quota-window", line("quota-name", el("span", "", w.label),
          el("strong", "", remaining(w.usedPercent) + " left")), meter(100 - w.usedPercent));
        if (reset) row.append(el("small", "", "Resets " + reset));
        group.append(row);
      }
      return group;
    });
    body.replaceChildren(...sections);
  }

  function showDetails() {
    if (dialog?.open) return;
    dialog = el("dialog", "project-dialog quota-dialog");
    const heading = el("h2", "", "Usage limits");
    heading.id = "quota-title";
    dialog.setAttribute("aria-labelledby", heading.id);
    dialog.append(line("project-head", heading, btn("Close", () => dialog.close())),
      line("quota-details scroll"));
    paintDetails();
    dialog.addEventListener("close", () => {
      dialog.remove();
      dialog = null;
      document.querySelector(".quota-button")?.focus({preventScroll:true});
    }, {once:true});
    document.body.append(dialog);
    dialog.showModal();
  }

  function button() {
    const b = el("button", "quota-button");
    b.type = "button";
    b.setAttribute("aria-haspopup", "dialog");
    b.onclick = showDetails;
    paintSummary(b);
    return b;
  }

  function update(data) {
    const next = data || {};
    if (JSON.stringify(next) === JSON.stringify(readings)) return;
    readings = next;
    const b = document.querySelector(".quota-button");
    if (b) paintSummary(b);
    if (dialog?.open) paintDetails();
  }

  return {button, update};
})();
