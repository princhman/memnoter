"""Local Labs worker. One JSON request and one base64 WAV per line."""
import base64
import io
import json
import sys
import wave

import torch
from pocket_tts import TTSModel

torch.set_num_threads(4)
model = TTSModel.load_model()
voices = {}
for line in sys.stdin:
    request = json.loads(line)
    voice = request["voice"]
    if voice not in voices:
        voices[voice] = model.get_state_for_audio_prompt(voice)
    samples = model.generate_audio(voices[voice], request["text"]).numpy()
    rate = model.sample_rate
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", ""))
        wav.writeframes((samples.clip(-1, 1) * 32767).astype("<i2").tobytes())
    print(base64.b64encode(output.getvalue()).decode("ascii"), flush=True)
