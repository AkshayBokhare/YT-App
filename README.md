# Text to Audio (Kokoro TTS)

Type text, pick a voice, generate speech, and download it as MP3. Everything runs
locally with [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (Apache 2.0):
no API key, no character limit, no monthly bill.

```
backend/   Python FastAPI + kokoro-onnx: POST /api/tts returns MP3
  trends.py  tags, description and upload time from live YouTube searches
  models/  kokoro-v1.0.onnx + voices-v1.0.bin (downloaded once)
frontend/  React (Vite) UI with two tabs:
           Audio: text → MP3
           Video: script + your images → MP4 with motion, transitions, subtitles
  src/video/engine.js   the in-browser video renderer
  src/video/effects.js  GPU effects: 3D parallax/orbit/push-in, wind, breathing
  src/video/depth.js    AI depth maps (Depth Anything V2 Small)
start.bat  starts both and opens the browser
```

## Run it

Double-click **start.bat**. It opens two terminal windows (backend and frontend)
and then http://localhost:5173. Close both windows to stop.

Or start each part by hand:

```powershell
# terminal 1
cd backend
.\.venv\Scripts\python.exe -m uvicorn main:app --port 8000

# terminal 2
cd frontend
npm run dev
```

Speed on CPU is roughly 2x real time: a 4,750-character script (about 4.5 minutes
of audio) takes about 2 minutes to generate.


## Video tab (images + voice → MP4)

1. Write the script: **each line is one scene**.
2. Click **+ Add images** (or drag them in). Image 1 goes to scene 1, image 2 to
   scene 2, and so on. If there are fewer images than scenes, they repeat. Use ↑ ↓
   to reorder, 🖼 to replace, ✕ to remove, or drop an image straight onto a scene.
3. Per scene, pick a motion (zoom in or out, pan, still), or leave **Auto**.
4. Settings: voice, speed, 16:9 (YouTube) or 9:16 (Shorts), 1080p or 720p, image
   fit, transition, subtitles (word highlight, sentences, or off), and optional
   background music.
5. **Generate video**, watch the live preview, then **Download MP4** (H.264 + AAC,
   ready to upload to YouTube).

### Tags & description

After writing the script, click **Find trending tags** (needs internet). **Tag** shows
hashtags, tags and keywords; **Description** shows a short text to edit and copy. One line
suggests when to upload. Setting a main topic gives better results.

- Phrases come from YouTube's live search suggestions in the US, India, Pakistan, the
  Philippines, Indonesia and Singapore. Only phrases that match the script are kept. Short
  phrases from the script are sent to YouTube, never the whole script.
- Optional: to also use tags from the most-viewed videos of the last 60 days, create a free
  YouTube Data API v3 key in [Google Cloud Console](https://console.cloud.google.com/) and
  save it in `backend/youtube_api_key.txt` (ignored by git). No restart is needed.
- YouTube says tags play a minimal role in discovery. Title, thumbnail and how long people
  watch matter much more, and no tool can guarantee a viral video.

### Motions and effects (per scene, or "Motion for all scenes")

| Motion | What it does | Works on |
|---|---|---|
| Zoom in/out, Pan left/right/up/down, Still, Auto | Camera moves over the picture (Ken Burns) | Images and clips |
| 3D parallax (side), 3D orbit, 3D push-in | AI estimates depth, then near things move more than the background | Images |
| Wind sway | Gentle sway that grows toward the top (hair, clothes, trees) | Images |
| Breathing | The near subject slowly expands and sways; the background stays still | Images |

The 3D and breathing effects use **Depth Anything V2 Small** (Apache 2.0), run in the
browser by transformers.js. The model (26 MB) and runtime are stored in
`frontend/public/models` and `frontend/public/ort`, so this works offline. The first
depth analysis takes a few seconds per image, and it is cached until you reload the page.

### Video clips as scenes

**+ Add images / clips** also accepts MP4, WebM or MOV clips (for example, walking or
dancing clips made with free tools). A clip plays in its scene and loops if the voice
is longer. The clip's own sound is not used. Camera motions work on clips, but the 3D,
wind and breathing effects are for still images only.

Each image stays on screen exactly as long as its scene is spoken. Subtitles follow
each sentence's real timing, and the word highlight within a sentence is estimated
from word length. The voice for each scene is cached, so changing images or effects
and generating again only re-renders the video.

The video is rendered **in the browser** with WebCodecs (via
[mediabunny](https://mediabunny.dev)), so no ffmpeg is needed and Smart App Control
has nothing to block. Use Chrome or Edge, and keep the tab open while it renders.
A 15-second 720p test video took about 13 seconds to render. 1080p and long videos
take longer.

Image tips: use 1920×1080 or larger (1080×1920 for Shorts). Only use images you
own, AI-generated images, or free stock (Pexels, Unsplash, Pixabay) so the video
is safe to monetize.

## Why ONNX and not PyTorch

This PC has Windows **Smart App Control** turned on, and it blocks PyTorch's DLLs.
That is why the official `kokoro` package can't run here. The backend uses
[kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx), which runs the same
Kokoro v1.0 model and voices on Microsoft's ONNX Runtime, and that is allowed.

## Setting up on a new machine

1. Python 3.10 to 3.12, then in `backend/`:
   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   ```
2. Download the model files into `backend/models/`:
   - https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx
   - https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
3. Node.js 18 or newer, then in `frontend/`: `npm install`

## Voices

32 voices are enabled: 20 American English, 8 British English and 4 Hindi. Use the
language filter above the voice list to switch, and ▶ to hear a sample. Hindi voices
need a script written in Hindi (Devanagari).

To add more, edit `VOICE_GROUPS` in [backend/main.py](backend/main.py). The full list
is in [VOICES.md](https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md). All of
them are already in `voices-v1.0.bin`, so nothing extra needs to be downloaded.

## API

- `GET /api/voices` returns the voice list.
- `POST /api/scene-audio` with the same body returns JSON for one video scene:
  `sample_rate`, `duration`, `pcm16` (base64 16-bit mono PCM) and `sentences`
  (`text`, `start`, `end` in seconds).
- `POST /api/tts` with `{"text": "...", "voice": "af_heart", "speed": 1.0}` returns
  `audio/mpeg`. The `X-Audio-Duration` header gives the length in seconds.
  Speed can be 0.5 to 2.0. Line breaks become short pauses between paragraphs.
