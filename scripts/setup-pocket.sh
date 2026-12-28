#!/bin/bash
# Mac Labs prototype. Download the model and preset voices before pnpm dev:copy.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ ! -x target/pocket/bin/python ]; then uv venv --python 3.12 target/pocket; fi
uv pip install --python target/pocket/bin/python pocket-tts==4.0.1 tokenizers==0.22.2
HF_HOME="$PWD/target/pocket/hf" HF_HUB_DISABLE_XET=1 target/pocket/bin/python -I - <<'PY'
from pocket_tts import TTSModel
model = TTSModel.load_model()
for voice in ("alba", "charles"):
    model.get_state_for_audio_prompt(voice)
PY
