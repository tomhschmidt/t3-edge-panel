"""Enroll this installed panel as its own T3 client. Tokens stay in process pipes."""
import json, os, subprocess, time, sys, shlex
from pathlib import Path

panel="/Applications/T3 Edge Panel.app/Contents/MacOS/T3Panel"
cli=str(Path.home()/".t3/bin/t3")
scopes=["orchestration:read","orchestration:operate","settings:write","providers:manage","terminal:read","terminal:operate","preview:operate","filesystem:read","filesystem:write","source-control:write","diagnostics:read"]
issue=["auth","pairing","create","--label","T3 Edge Panel","--ttl","5m","--json"]
for scope in scopes: issue.extend(["--scope",scope])
def once(method,args):
    proc=subprocess.run([panel,"--rpc-once"],input=json.dumps(dict(op=method,args=args)),text=True,capture_output=True,timeout=65)
    try: obj=json.loads(proc.stdout)
    except ValueError: raise SystemExit(f"Panel {method} returned an invalid response (exit {proc.returncode}).")
    if proc.returncode or obj.get("error"):
        # Display only the panel's known operation result; intentionally omit raw handshake data.
        raise SystemExit(f"Panel {method} failed: "+str(obj.get("error","unavailable"))[:180])
    return obj.get("result")
specs=[("MacBook","http://127.0.0.1:3773",[cli])]
ssh_target=os.environ.get("T3_EDGE_SSH_TARGET")
if ssh_target:
    if ssh_target.startswith("-") or any(c.isspace() for c in ssh_target):
        raise SystemExit("Use an SSH hostname or host alias for T3_EDGE_SSH_TARGET.")
    remote_port=int(os.environ.get("T3_EDGE_FORWARD_PORT","39773"))
    if not 1024 <= remote_port <= 65535:
        raise SystemExit("Use a local forwarded port between 1024 and 65535.")
    specs.append(("Mac mini",f"http://localhost:{remote_port}",["ssh","-o","BatchMode=yes","-o","ConnectTimeout=5",ssh_target,'~/.t3/bin/t3']))
if len(sys.argv)>1:
    specs=[s for s in specs if s[0]==sys.argv[1]]
    if not specs: raise SystemExit("Select MacBook, or set T3_EDGE_SSH_TARGET and select 'Mac mini'.")
for label,origin,command in specs:
    call=command+issue if command[0]!="ssh" else command[:-1]+['"$HOME/.t3/bin/t3" '+shlex.join(issue)]
    token_json=subprocess.run(call,capture_output=True,timeout=18,check=True)
    token=json.loads(token_json.stdout)["credential"]
    result=once("pair",dict(url=origin,token=token,name=label))
    print(label, "paired via authorized T3 API.", flush=True)
    time.sleep(.6)
