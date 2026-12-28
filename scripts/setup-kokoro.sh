#!/bin/bash
# Mac Labs prototype. Run once before pnpm dev:copy.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p target/kokoro
cd target/kokoro
if [ ! -x bin/python ]; then uv venv --allow-existing --python 3.12 .; fi
uv pip install --python bin/python kokoro-onnx==0.7.0
for file in kokoro-v1.0.int8.onnx voices-v1.0.bin; do
  if [ ! -f "$file" ]; then
    curl -fL "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$file" -o "$file.part"
    mv "$file.part" "$file"
  fi
done
shasum -a 256 -c <<'SUMS'
bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d  voices-v1.0.bin
6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb  kokoro-v1.0.int8.onnx
SUMS
