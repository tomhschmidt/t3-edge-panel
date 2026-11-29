"use strict";

const usageLimits = (() => {
  const providers = [["codex", "Codex"], ["claude", "Claude"], ["gemini", "Gemini"]];
  const dateFormat = new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  let readings = {};
  let dialog;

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
    const cells = line("quota-summary");
    const descriptions = [];
    for (const [id, name] of providers) {
      const reading = readings[id];
      const limits = windows(reading);
      const used = limits.length ? Math.max(...limits.map(w => w.usedPercent)) : null;
      const value = used === null ? "—" : remaining(used);
      const saved = used !== null && stale(reading);
      descriptions.push(name + " " + (used === null ? (reading?.loading ? "checking" : "unavailable") : (saved ? "last known " : "") + value));
      const cell = el("span", "quota-cell");
      cell.append(line("quota-name", el("span", "", name), el("strong", "", saved ? "~" + value : value)));
      if (used !== null) cell.append(meter(100 - used));
      else cell.classList.add("quota-unknown");
      cells.append(cell);
    }
    const heading = el("span", "quota-heading", "Lowest quota remaining");
    const chevron = el("span", "quota-chevron");
    chevron.setAttribute("aria-hidden", "true");
    heading.append(chevron);
    button.setAttribute("aria-label", "Lowest quota remaining. " + descriptions.join(", ") + ". Show usage limits");
    button.replaceChildren(heading, cells);
  }

  function paintDetails() {
    const body = dialog.querySelector(".quota-details");
    const sections = providers.map(([id, name]) => {
      const reading = readings[id];
      const captured = stamp(reading?.updatedAt);
      const limits = windows(reading);
      const group = section("quota-provider");
      group.append(el("h3", "", id === "gemini" ? "Gemini · Antigravity" : name));
      if (captured && limits.length) group.append(el("small", "quota-stamp",
        (stale(reading) ? "Last known · " : "Updated ") + captured));
      if (!limits.length) group.append(el("p", "quota-unavailable", reading?.loading ? "Checking…" : reading?.reason || "Usage unavailable"));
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
    const heading = el("h2", "", "Usage limits · This Mac");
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
