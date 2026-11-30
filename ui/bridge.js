(() => {
  "use strict";
  const pending = new Map();
  window.panelRPC = function panelRPC(method, args = {}) {
    return new Promise((resolve, reject) => {
      const channel = window.webkit?.messageHandlers?.panel;
      if (!channel) {
        reject(new Error("Open T3 Edge Panel to connect to T3."));
        return;
      }
      const id = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + "-" + Math.random().toString(36).slice(2);
      const timeout = setTimeout(() => {
        pending.delete(id);
        const writing = ["send", "approval", "answerQuestion", "dismissQuestion", "implementPlan", "launchThread", "interrupt", "triage.settle", "triage.unsettle", "triage.snooze", "triage.unsnooze", "queued.cancel", "queued.edit", "queued.resume", "queued.sendNow", "stopSubagent", "limitRecovery.set", "git.pull", "git.action", "unpair"].includes(method);
        reject(new Error(writing ? "Confirmation was interrupted. Check the thread before trying again." : "The environment did not respond in time."));
      }, method === "snapshot" ? 40000 : 60000);
      pending.set(id, { resolve, reject, timeout });
      try {
        channel.postMessage({op: "rpc", id, method, args});
      } catch (error) {
        pending.delete(id);
        clearTimeout(timeout);
        reject(error);
      }
    });
  };
  window.addEventListener("panel-native", ({detail}) => {
    if (detail?.type !== "rpc") return;
    const request = pending.get(detail.id);
    if (!request) return;
    pending.delete(detail.id);
    clearTimeout(request.timeout);
    if (detail.error) request.reject(new Error(typeof detail.error === "string" ? detail.error : detail.error.message || "T3 request failed."));
    else request.resolve(detail.result);
  });
})();
