"use strict";
const services = [
  ["Codex Desktop", "Codex in ChatGPT Desktop", "OpenAI overall", "https://status.openai.com/api/v2/summary.json"],
  ["Claude Code", "Claude Code", "Claude overall", "https://status.claude.com/api/v2/summary.json"],
  ["GitHub Actions", "Actions", "GitHub overall", "https://www.githubstatus.com/api/v2/summary.json"]
];
const readings = {
  operational: ["Operational", "operational"], degraded_performance: ["Degraded", "warning"],
  partial_outage: ["Partial outage", "warning"], major_outage: ["Major outage", "outage"],
  under_maintenance: ["Maintenance", "warning"], none: ["Operational", "operational"],
  minor: ["Degraded", "warning"], major: ["Disruption", "outage"], critical: ["Critical", "outage"],
  maintenance: ["Maintenance", "warning"]
};

// Use the release's widget SDK request protocol with a bounded response wait.
function request(method, payload) {
  const id = Math.random().toString(36).slice(2);
  return new Promise((resolve, reject) => {
    function finish(error, result) {
      clearTimeout(timeout);
      window.removeEventListener("message", receive);
      if (error) reject(new Error(error));
      else resolve(result);
    }
    function receive(event) {
      const message = event.data;
      if (event.source === window.parent && message?.type === "xemd:response" && message.id === id)
        finish(message.error, message.result);
    }
    const timeout = setTimeout(() => finish("No response"), 20000);
    window.addEventListener("message", receive);
    window.parent.postMessage({ type:"xemd:request", id, method, payload }, "*");
  });
}
const rows = Array.from(document.querySelectorAll("article"));
async function updateService([label, componentName, fallback, url], index) {
  const title = rows[index].querySelector("strong");
  const output = rows[index].querySelector("output");
  try {
    const response = await request("proxy.fetch", {url, method:"GET", headers:{}, body:null});
    if (response.status !== 200) throw new Error("Status feed unavailable");
    const feed = JSON.parse(response.body);
    const component = feed.components?.find(item => item.name === componentName);
    const status = component ? component.status : feed.status?.indicator;
    title.textContent = component ? label : fallback;
    const [text, level] = readings[status] || ["Unknown", "unknown"];
    output.textContent = text;
    output.dataset.level = level;
  } catch {
    title.textContent = label;
    output.textContent = "Unavailable";
    output.dataset.level = "unknown";
  }
}
let updating = false;
async function refresh() {
  if (updating) return;
  updating = true;
  try {
    await Promise.all(services.map(updateService));
    document.querySelector("time").textContent = "Checked " +
      new Date().toLocaleTimeString([], {hour:"numeric",minute:"2-digit"});
  } finally { updating = false; }
}
window.addEventListener("message", event => {
  if (event.source === window.parent && event.data?.type === "xemd:event" && event.data.name === "refresh") refresh();
});
request("ready", null).catch(() => {});
refresh();
