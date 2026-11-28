#!/usr/bin/env python3
"""Add the panel to the existing Coding macro pad without replacing the layout."""
from pathlib import Path
import copy, json, os, tempfile
folder = Path.home() / "Library/Application Support/Vardek"
config = folder / "config.json"
panel = Path("/Applications/T3 Edge Panel.app")
if not panel.is_dir():
    raise SystemExit("Install the application before the launcher.")
action_id = "t3-edge-panel"
for attempt in range(4):
    before = config.read_bytes()
    data = json.loads(before)
    action = {"id": action_id, "label": "T3 Panel", "icon": "▤", "type": "open", "command": str(panel)}
    existing = next((a for a in data["actions"] if a["id"] == action_id), None)
    if existing is not None and existing.get("command") != str(panel):
        raise SystemExit("A different action already uses the panel identifier.")
    if existing is None:
        data["actions"].append(action)
    def add_to(layout):
        pads = [w for w in layout if w["widgetId"] == "com.vardek.macro-pad"]
        pad = next((w for w in pads if w["instanceId"] == "coding-apps"), None)
        if not pad:
            return False
        settings = pad.setdefault("settings", {})
        members = [v.strip() for v in settings.get("actions", "").split(",") if v.strip()]
        if members and action_id not in members:
            settings["actions"] = ",".join([action_id, *members])
        return True
    present = add_to(data["widgets"]) if data.get("activeProfile") in (None,"Coding") else False
    for profile in data.get("profiles", []):
        if profile["name"] == "Coding":
            present = add_to(profile["widgets"]) or present
    if not present:
        raise SystemExit("Could not locate the Coding macro pad.")
    if json.loads(before) == data:
        print("Launcher already configured.")
        break
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as f:
        tmp = Path(f.name)
        f.write((json.dumps(data, ensure_ascii=False, indent=2)+"\n").encode())
        f.flush(); os.fsync(f.fileno())
    if config.read_bytes() != before:
        tmp.unlink()
        continue
    backup = Path.home() / "Library/Application Support/T3 Edge Panel/vardek-before-install.json"
    if not backup.exists():
        backup.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with open(backup, "xb", opener=lambda p, flags: os.open(p,flags,0o600)) as f:
            f.write(before)
    os.replace(tmp, config)
    print("Added T3 Panel to the Coding dashboard.")
    break
else:
    raise SystemExit("Vardek configuration is being edited; retry.")
