#!/usr/bin/env python3
"""Generate pinned runtime metadata from a frozen upstream texlive.tlpdb."""
import argparse, gzip, json, pathlib
parser = argparse.ArgumentParser()
parser.add_argument('database', type=pathlib.Path)
args = parser.parse_args()
root = pathlib.Path(__file__).resolve().parents[1]
previous = json.loads((root/'manifest.json').read_text())
packages, files, maps = {}, {}, {}
for block in args.database.read_text().split('\n\n'):
    lines = block.splitlines()
    if not lines or not lines[0].startswith('name '):
        continue
    name = lines[0][5:]
    package = dict(revision=0, size=0, sha512='', dependencies=[], maps=[], relocate=False)
    active = False
    for line in lines:
        key, _, value = line.partition(' ')
        if key == 'revision': package['revision'] = int(value)
        if key == 'containersize': package['size'] = int(value)
        if key == 'containerchecksum': package['sha512'] = value
        if key == 'depend' and not value.startswith(('setting_', 'opt_', 'container_', 'release/', 'revision/', 'frozen/', 'minrelease/')): package['dependencies'].append(value)
        if key == 'relocated': package['relocate'] = value == '1'
        if line.startswith(('execute addMap ', 'execute addMixedMap ')): package['maps'].append(line.split()[-1])
        if key in ('runfiles', 'binfiles'): active = True
        elif not line.startswith(' '): active = False
        elif active: files.setdefault(line.strip().split('/')[-1], []).append(name)
    if not name.startswith('00'): packages[name] = package
manifest = dict(snapshot='TeX Live 2025 frozen final', mirrors=['https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final','https://ftp.tu-chemnitz.de/pub/tug/historic/systems/texlive/2025/tlnet-final'], starter=previous['starter'], packages=packages)
assert all(n in packages for n in manifest['starter'])
header = {key: value for key, value in manifest.items() if key != 'packages'}
lines = [json.dumps(header, indent=2)[:-2] + ',\n  "packages": {']
lines += ['    '+json.dumps(name)+':'+json.dumps(value, separators=(',', ':')) for name, value in packages.items()]
(root/'manifest.json').write_text(lines[0]+'\n'+',\n'.join(lines[1:])+'\n  }\n}\n')
with (root/'file-index.json.gz').open('wb') as out:
    with gzip.GzipFile(fileobj=out, mode='wb', mtime=0) as stream:
        stream.write(json.dumps(files, separators=(',', ':')).encode())
