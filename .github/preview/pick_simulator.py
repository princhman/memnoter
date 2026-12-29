"""Temporary. Prints the simulator to use: the newest iOS, the closest to the user's devices."""
import json
import subprocess
import sys

kind = sys.argv[1]
preferred = {"iphone": ["iPhone 17", "iPhone 16", "iPhone"], "ipad": ["iPad Air 11-inch", "iPad Air", "iPad"]}[kind]
listing = json.loads(subprocess.check_output(["xcrun", "simctl", "list", "devices", "available", "--json"]))["devices"]
runtimes = sorted((key for key in listing if ".iOS-" in key and listing[key]),
                  key=lambda key: [int(part) for part in key.rsplit("iOS-", 1)[1].split("-")], reverse=True)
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
