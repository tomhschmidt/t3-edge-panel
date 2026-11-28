// Keep authenticated SSH routes local to the panel's lifetime.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const configuration = path.join(os.homedir(), 'Library', 'Application Support', 'T3 Edge Panel', 'ssh-routes.json');
const children = new Set();
let closing = false;

function stop() {
  closing = true;
  for (const child of children) child.kill('SIGTERM');
}
process.on('exit', stop);
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => { stop(); process.exit(0); });
// When WK's process exits unexpectedly, stdio closes and so should the tunnel.
process.stdin.once('end', () => { stop(); });
function run(route) {
  if (closing) return;
  const child = spawn('/usr/bin/ssh', [
    '-NT', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ExitOnForwardFailure=yes', '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
    '-o', 'ConnectTimeout=6', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2',
    '-L', '127.0.0.1:' + route.localPort + ':127.0.0.1:' + route.remotePort,
    route.target
  ], {stdio:'ignore'});
  children.add(child);
  child.on('error', () => {});
  child.once('close', () => {
    children.delete(child);
    if (!closing) setTimeout(() => run(route), 12000).unref();
  });
}
function valid(route) {
  const port = n => Number.isInteger(n) && n >= 1024 && n <= 65535;
  return typeof route?.target === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._@-]*$/.test(route.target) &&
    port(route.localPort) && port(route.remotePort);
}
function available(port) {
  return new Promise(resolve => {
    const sock = net.connect({host:'127.0.0.1',port});
    sock.setTimeout(250);
    function finish(ok) {sock.destroy();resolve(ok);}
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}
let routes = [];
try { routes = JSON.parse(await readFile(configuration, 'utf8')).filter(valid); }
catch { /* No SSH environments configured on this Mac. */ }
for (const route of routes) run(route);
await Promise.all(routes.map(async route => {
  for (let n=0; n<12 && !closing; n++) {
    if (await available(route.localPort)) return;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}));
await import('./backend.mjs');
