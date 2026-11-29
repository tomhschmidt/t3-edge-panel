// Snapshot reads never wait on a CLI or a network request. Only visible panel
// reads request quotas, with one in-flight read per provider.
export function createUsageLimits(readers, changed, clock = Date.now) {
  const records = Object.entries(readers).map(([name, read]) => ({
    name, read, value: { windows: [], updatedAt: null, loading: true }, next: 0, pending: false,
  }));

  function refresh(record) {
    record.pending = true;
    Promise.resolve().then(record.read).then(result => {
      const checked = clock();
      const windows = result.windows.filter(window =>
        Number.isFinite(window.usedPercent) && window.usedPercent >= 0 && window.usedPercent <= 100 &&
        (!window.resetsAt || Date.parse(window.resetsAt) > checked));
      if (!windows.length) throw new Error("No current windows.");
      record.value = { windows, updatedAt: result.updatedAt };
      record.next = Math.min(checked + 300_000, ...windows.filter(w => w.resetsAt).map(w => Date.parse(w.resetsAt)));
    }).catch(() => {
      record.value = { windows: [], updatedAt: null, status: "unavailable" };
      record.next = clock() + 120_000;
    }).finally(() => {
      record.pending = false;
      changed();
    });
  }

  return () => {
    const time = clock();
    return Object.fromEntries(records.map(record => {
      if (!record.pending && time >= record.next) refresh(record);
      const value = record.value;
      // Expired allowances must not survive their reset while a refresh runs.
      const windows = value.windows.filter(w => !w.resetsAt || Date.parse(w.resetsAt) > time);
      return [record.name, { ...value, windows, loading: record.pending && !windows.length }];
    }));
  };
}
