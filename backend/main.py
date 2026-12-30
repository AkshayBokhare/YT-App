"""Text-to-speech API using local Kokoro TTS (ONNX runtime). Returns MP3 audio."""

import base64
import re
import threading
from io import BytesIO
from pathlib import Path
from typing import Literal

import lameenc
import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from kokoro_onnx import Kokoro
from pydantic import BaseModel, Field

import trends

MODELS_DIR = Path(__file__).parent / "models"
MODEL_PATH = MODELS_DIR / "kokoro-v1.0.onnx"
VOICES_PATH = MODELS_DIR / "voices-v1.0.bin"
PARAGRAPH_PAUSE_SEC = 0.4  # silence inserted between paragraphs

# Voices offered in the UI. To add one, add its name to a group, or a new group with the right "lang"
# ("en-us" for ids starting a*, "en-gb" for b*, also "hi", "es", "fr-fr", "it", "ja",
# "pt-br", "cmn"). Full list: https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md
VOICE_GROUPS = [
    # (id prefix, language, gender, lang, names)
    ("af", "American English", "Female", "en-us", "heart alloy aoede bella jessica kore nicole nova river sarah sky"),
    ("am", "American English", "Male", "en-us", "michael adam echo eric fenrir liam onyx puck santa"),
    ("bf", "British English", "Female", "en-gb", "emma alice isabella lily"),
    ("bm", "British English", "Male", "en-gb", "daniel fable george lewis"),
    ("hf", "Hindi", "Female", "hi", "alpha beta"),
    ("hm", "Hindi", "Male", "hi", "omega psi"),
]
VOICES = [
    {"id": f"{prefix}_{name}", "name": name.capitalize(), "language": language, "gender": gender, "lang": lang}
    for prefix, language, gender, lang, names in VOICE_GROUPS
    for name in names.split()
]
VOICES_BY_ID = {v["id"]: v for v in VOICES}

app = FastAPI(title="Kokoro TTS")
_kokoro: Kokoro | None = None
_lock = threading.Lock()  # one synthesis at a time


def get_kokoro() -> Kokoro:
    global _kokoro
    if _kokoro is None:
        if not MODEL_PATH.exists() or not VOICES_PATH.exists():
            raise RuntimeError(f"Model files missing in {MODELS_DIR}. See README.md.")
        _kokoro = Kokoro(str(MODEL_PATH), str(VOICES_PATH))
    return _kokoro


def speak(text: str, voice: dict, speed: float) -> tuple[np.ndarray, int]:
    kokoro = get_kokoro()
    if voice["lang"] != "hi":
        return kokoro.create(text, voice=voice["id"], speed=speed, lang=voice["lang"])
    # espeak marks English words inside Hindi text with "(en)...(hi)", which would be read aloud.
    phonemes = re.sub(r"\((?:en|hi)\)", "", kokoro.tokenizer.phonemize(text, voice["lang"]))
    return kokoro.create(phonemes, voice=voice["id"], speed=speed, is_phonemes=True)


def synthesize(text: str, voice: dict, speed: float) -> tuple[np.ndarray, int]:
    # Generate paragraph by paragraph (kokoro-onnx also splits long paragraphs
    # internally), so there is no length limit.
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n|\n", text) if p.strip()]
    chunks, sample_rate = [], 24000
    for para in paragraphs:
        audio, sample_rate = speak(para, voice, speed)
        if len(audio):
            chunks.append(audio)
            chunks.append(np.zeros(int(PARAGRAPH_PAUSE_SEC * sample_rate), dtype=np.float32))
    if not chunks:
        raise HTTPException(status_code=422, detail="No speakable text found.")
    return np.concatenate(chunks[:-1]), sample_rate


SENTENCE_GAP_SEC = 0.15  # silence between sentences inside a scene
SCENE_TAIL_SEC = 0.5  # silence after the last sentence of a scene


def split_sentences(text: str) -> list[str]:
    text = re.sub(r"\s+", " ", text).strip()
    return [s for s in re.split(r"(?<=[.!?…।])\s+", text) if s.strip()]


def synthesize_scene(text: str, voice: dict, speed: float) -> tuple[np.ndarray, int, list[dict]]:
    """Speak one scene sentence by sentence and return the audio and each sentence's start/end time."""
    chunks, sentences, sample_rate, pos = [], [], 24000, 0
    for sentence in split_sentences(text):
        audio, sample_rate = speak(sentence, voice, speed)
        if not len(audio):
            continue
        start = pos / sample_rate
        pos += len(audio)
        sentences.append({"text": sentence, "start": round(start, 3), "end": round(pos / sample_rate, 3)})
        gap = np.zeros(int(SENTENCE_GAP_SEC * sample_rate), dtype=np.float32)
        chunks += [audio.astype(np.float32), gap]
        pos += len(gap)
    if not chunks:
        raise HTTPException(status_code=422, detail="No speakable text found in this scene.")
    chunks[-1] = np.zeros(int(SCENE_TAIL_SEC * sample_rate), dtype=np.float32)
    return np.concatenate(chunks), sample_rate, sentences


def to_mp3(audio: np.ndarray, sample_rate: int, bitrate_kbps: int = 128) -> bytes:
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype(np.int16)
    encoder = lameenc.Encoder()
    encoder.set_bit_rate(bitrate_kbps)
    encoder.set_in_sample_rate(sample_rate)
    encoder.set_channels(1)
    encoder.set_quality(2)  # 2 = high quality, 7 = fastest
    out = BytesIO()
    out.write(encoder.encode(pcm.tobytes()))
    out.write(encoder.flush())
    return out.getvalue()


class TTSRequest(BaseModel):
    text: str = Field(min_length=1)
    voice: str = "af_heart"
    speed: float = Field(default=1.0, ge=0.5, le=2.0)


@app.get("/api/voices")
def list_voices():
    return [{k: v[k] for k in ("id", "name", "language", "gender")} for v in VOICES]


@app.post("/api/tts")
def tts(req: TTSRequest):
    voice = VOICES_BY_ID.get(req.voice)
    if voice is None:
        raise HTTPException(status_code=400, detail=f"Unknown voice '{req.voice}'.")
    if not req.text.strip():
        raise HTTPException(status_code=422, detail="Text is empty.")
    with _lock:
        audio, sample_rate = synthesize(req.text, voice, req.speed)
    return Response(
        content=to_mp3(audio, sample_rate),
        media_type="audio/mpeg",
        headers={"X-Audio-Duration": f"{len(audio) / sample_rate:.2f}"},
    )


@app.post("/api/scene-audio")
def scene_audio(req: TTSRequest):
    """Voice for one video scene: 16-bit PCM (base64) plus sentence timings for subtitles."""
    voice = VOICES_BY_ID.get(req.voice)
    if voice is None:
        raise HTTPException(status_code=400, detail=f"Unknown voice '{req.voice}'.")
    if not req.text.strip():
        raise HTTPException(status_code=422, detail="Scene text is empty.")
    with _lock:
        audio, sample_rate, sentences = synthesize_scene(req.text, voice, req.speed)
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2")
    return {
        "sample_rate": sample_rate,
        "duration": round(len(audio) / sample_rate, 3),
        "pcm16": base64.b64encode(pcm.tobytes()).decode("ascii"),
        "sentences": sentences,
    }


class SeoRequest(BaseModel):
    script: str = Field(min_length=1, max_length=100_000)
    topic: str = Field(default="", max_length=100)
    audience: Literal["both", "us", "asia"] = "both"
    shorts: bool = False


@app.post("/api/seo")
def seo(req: SeoRequest):
    """Tags, hashtags, description and upload time from live YouTube searches."""
    try:
        return trends.analyse(req.script, req.topic, req.audience, req.shorts)
    except ConnectionError as e:
        raise HTTPException(status_code=502, detail=str(e))


@app.on_event("startup")
def warm_up():
    get_kokoro()  # load the model once so the first request is fast
