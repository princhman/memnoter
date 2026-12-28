"""Local Labs worker. One JSON request and one base64 WAV per line."""
import base64
import io
import json
import sys
import wave

from kokoro_onnx import Kokoro

model = Kokoro("kokoro-v1.0.int8.onnx", "voices-v1.0.bin")
for line in sys.stdin:
    request = json.loads(line)
    voice = request["voice"]
    samples, rate = model.create(request["text"], voice=voice,
                                 lang="en-gb" if voice.startswith("b") else "en-us")
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", ""))
        wav.writeframes((samples.clip(-1, 1) * 32767).astype("<i2").tobytes())
    print(base64.b64encode(output.getvalue()).decode("ascii"), flush=True)
