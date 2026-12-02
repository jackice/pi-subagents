#!/usr/bin/env python3
"""Verify top-level pi-ui 0.5.0 and pi-tool-ui's nested pi-ui 0.9.3 coexist."""
import json
import os
import shutil
import subprocess
import tempfile

ROOT = tempfile.mkdtemp(prefix="mixed-pi-ui-")
try:
    subprocess.run(["npm", "install", "--silent", "--prefix", ROOT, "@jackice/pi-ui@0.5.0", "@jackice/pi-tool-ui@1.2.6"], check=True)
    top = os.path.join(ROOT, "node_modules", "@jackice", "pi-ui", "package.json")
    nested = os.path.join(ROOT, "node_modules", "@jackice", "pi-tool-ui", "node_modules", "@jackice", "pi-ui", "package.json")
    with open(top, encoding="utf8") as handle:
        top_version = json.load(handle)["version"]
    with open(nested, encoding="utf8") as handle:
        nested_version = json.load(handle)["version"]
    report = {"topVersion": top_version, "nestedVersion": nested_version}
    print(json.dumps(report, indent=2))
    assert top_version == "0.5.0", report
    assert nested_version == "0.9.3", report
    print("mixed pi-ui PASS")
finally:
    shutil.rmtree(ROOT, ignore_errors=True)
