import { useEffect, useState } from "react";
import VoicePicker from "./VoicePicker.jsx";

export default function AudioTab({ voices }) {
  const [voice, setVoice] = useState("af_heart");
  const [speed, setSpeed] = useState(1);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [audio, setAudio] = useState(null); // { url, voice, duration }

  // Free the previous audio blob when a new one replaces it.
  useEffect(() => () => audio && URL.revokeObjectURL(audio.url), [audio]);

  async function generate() {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, voice, speed }),
      });
      if (!res.ok) throw new Error(await errorMessage(res));
      const blob = await res.blob();
      setAudio({
        url: URL.createObjectURL(blob),
        voice,
        duration: Number(res.headers.get("X-Audio-Duration")) || null,
      });
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  function download() {
    const a = document.createElement("a");
    a.href = audio.url;
    a.download = `kokoro-${audio.voice}-${timestamp()}.mp3`;
    a.click();
  }

  const words = text.trim() ? text.trim().split(/\s+/).length : 0;

  return (
    <>
      <section className="card">
        <label htmlFor="text">Your text</label>
        <textarea
          id="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Paste or type your script here. Line breaks become short pauses."
          rows={12}
        />
        <div className="counter">
          {text.length.toLocaleString()} characters · {words.toLocaleString()} words
        </div>

        <div className="controls">
          <div className="field">
            <span className="field-label">Voice</span>
            <VoicePicker voices={voices} value={voice} onChange={setVoice} speed={speed} />
          </div>
          <SpeedSlider speed={speed} setSpeed={setSpeed} id="speed-audio" />
        </div>

        <button className="primary" onClick={generate} disabled={loading || !text.trim() || !voices.length}>
          {loading ? "Generating…" : "Generate audio"}
        </button>

        {loading && <p className="muted">Long scripts can take a while on CPU.</p>}
        {error && <p className="error">{error}</p>}
      </section>

      {audio && (
        <section className="card result">
          <audio controls src={audio.url} />
          <div className="result-row">
            <span className="muted">
              {audio.voice}
              {audio.duration ? ` · ${formatTime(audio.duration)}` : ""}
            </span>
            <button className="primary" onClick={download}>
              Download MP3
            </button>
          </div>
        </section>
      )}
    </>
  );
}

export function SpeedSlider({ speed, setSpeed, id }) {
  return (
    <div className="field">
      <label htmlFor={id} className="field-label">
        Speed <span className="muted">{speed.toFixed(1)}×</span>
      </label>
      <input id={id} type="range" min="0.5" max="2" step="0.1" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} />
    </div>
  );
}

export async function errorMessage(res) {
  const body = await res.json().catch(() => ({}));
  const detail = Array.isArray(body.detail) ? body.detail[0]?.msg : body.detail;
  return detail || `Request failed (${res.status})`;
}

export function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function timestamp() {
  return new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
}
