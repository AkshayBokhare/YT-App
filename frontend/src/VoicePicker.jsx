import { useEffect, useRef, useState } from "react";
import { errorMessage } from "./AudioTab.jsx";

const sampleText = (v) =>
  v.language === "Hindi"
    ? "नमस्ते! आपकी स्क्रिप्ट पढ़ते समय मेरी आवाज़ ऐसी सुनाई देगी।"
    : `Hi, I'm ${v.name}. This is how I sound when I read your script.`;

// Shared by the pickers in all tabs: samples are generated once per voice and speed,
// and only one plays at a time.
const sampleCache = new Map(); // "voice|speed" -> blob URL
let stopCurrent = null;

export default function VoicePicker({ voices, value, onChange, speed = 1 }) {
  const [sample, setSample] = useState(null); // { id, loading }
  const [error, setError] = useState("");
  const [pickedLanguage, setPickedLanguage] = useState(null);
  const stopMine = useRef(null);

  const languages = [...new Set(voices.map((v) => v.language))];
  const selected = voices.find((v) => v.id === value);
  const language = pickedLanguage ?? selected?.language ?? languages[0];

  useEffect(() => () => stopMine.current?.(), []);

  async function toggleSample(v) {
    const wasActive = sample?.id === v.id;
    stopCurrent?.();
    if (wasActive) return;

    const audio = new Audio();
    const request = new AbortController();
    const stop = () => {
      request.abort();
      audio.pause();
      if (stopCurrent === stop) stopCurrent = null;
      if (stopMine.current === stop) stopMine.current = null;
      setSample(null);
    };
    stopCurrent = stopMine.current = stop;
    setError("");
    setSample({ id: v.id, loading: true });

    try {
      const key = `${v.id}|${speed}`;
      if (!sampleCache.has(key)) {
        const res = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: sampleText(v), voice: v.id, speed }),
          signal: request.signal,
        });
        if (!res.ok) throw new Error(await errorMessage(res));
        sampleCache.set(key, URL.createObjectURL(await res.blob()));
      }
      if (request.signal.aborted) return;
      audio.src = sampleCache.get(key);
      audio.onended = stop;
      await audio.play();
      if (!request.signal.aborted) setSample({ id: v.id, loading: false });
    } catch (e) {
      if (request.signal.aborted) return; // stopped by the user, not a failure
      stop();
      setError(`Couldn't play the sample: ${e.message}`);
    }
  }

  return (
    <>
      {languages.length > 1 && (
        <select
          aria-label="Voice language"
          value={language}
          onChange={(e) => {
            stopMine.current?.();
            setPickedLanguage(e.target.value);
          }}
        >
          {languages.map((l) => (
            <option key={l} value={l}>
              {l} ({voices.filter((v) => v.language === l).length})
            </option>
          ))}
        </select>
      )}
      {selected && selected.language !== language && (
        <p className="muted">
          Selected: {selected.name} ({selected.language})
        </p>
      )}
      <div className="voices">
        {voices.filter((v) => v.language === language).map((v) => {
          const active = sample?.id === v.id;
          const label = active ? `Stop ${v.name} sample` : `Play ${v.name} sample`;
          return (
            <div key={v.id} className="voice-row">
              <button
                type="button"
                className={`voice ${value === v.id ? "selected" : ""}`}
                onClick={() => onChange(v.id)}
                aria-pressed={value === v.id}
              >
                <strong>{v.name}</strong>
                <span>
                  {v.gender} · {v.language}
                </span>
              </button>
              <button
                type="button"
                className={`voice-play ${active ? "active" : ""}`}
                onClick={() => toggleSample(v)}
                aria-label={label}
                title={label}
              >
                {active ? (sample.loading ? "…" : "■") : "▶"}
              </button>
            </div>
          );
        })}
      </div>
      {error && <p className="error">{error}</p>}
    </>
  );
}
