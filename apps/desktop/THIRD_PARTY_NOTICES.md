# Third-party notices for lecture recording

- transcribe.cpp and its Rust bindings `transcribe-cpp`, including ggml. MIT
  licence. https://github.com/handy-computer/transcribe.cpp
- cpal. Apache-2.0 licence. https://github.com/RustAudio/cpal

The speech models are not shipped with the app. They are downloaded on request
from https://huggingface.co/handy-computer as GGUF conversions of:

- Parakeet Ultra by Moondream, CC BY 4.0.
  https://huggingface.co/moondream/parakeet-ultra
- Parakeet Unified EN 0.6B by NVIDIA, NVIDIA Open Model License.
  https://huggingface.co/nvidia/parakeet-unified-en-0.6b
- Whisper large-v3-turbo by OpenAI, MIT licence.
  https://huggingface.co/openai/whisper-large-v3-turbo

The speaker separation model, downloaded with them as a GGUF conversion:

- Nemotron 3 Diarization by NVIDIA, OpenMDW License Agreement 1.1.
  https://huggingface.co/nvidia/Nemotron-3-Diarization
