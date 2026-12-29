"""Temporary. Prints the simulator to use: the newest iOS, the closest to the user's devices."""
import json
import re
import subprocess
import sys

kind = sys.argv[1]
preferred = {"iphone": ["iPhone 17", "iPhone 16", "iPhone"], "ipad": ["iPad Air 11-inch", "iPad Air", "iPad"]}[kind]
listing = json.loads(subprocess.check_output(["xcrun", "simctl", "list", "devices", "available", "--json"]))["devices"]
for key in listing:
    print(key, [device["name"] for device in listing[key]], file=sys.stderr)


def version(key):
    """(27, 2) for ...SimRuntime.iOS-27-2; names without a version come last."""
    found = re.search(r"\.iOS-(\d+)(?:-(\d+))?", key)
    return (int(found[1]), int(found[2] or 0)) if found else (0, 0)


runtimes = sorted((key for key in listing if ".iOS-" in key and listing[key]), key=version, reverse=True)
devices = [(runtime, device) for runtime in runtimes for device in listing[runtime]]
for name in preferred:
    matches = [item for item in devices if item[1]["name"] == name] or \
        [item for item in devices if item[1]["name"].startswith(name)]
    if matches:
        runtime, device = matches[0]
        print(device["name"], runtime.rsplit(".", 1)[1], file=sys.stderr)
        print(device["udid"])
        break
else:
    sys.exit(f"No {kind} simulator")
