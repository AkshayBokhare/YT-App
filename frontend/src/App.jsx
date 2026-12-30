import { useEffect, useState } from "react";
import AudioTab from "./AudioTab.jsx";
import VideoTab from "./VideoTab.jsx";

const TABS = [
  { id: "audio", label: "🎙 Audio", title: "Text to Audio" },
  { id: "video", label: "🎬 Video", title: "Text to Video" },
];

export default function App() {
  const [tab, setTab] = useState("audio");
  const [voices, setVoices] = useState([]);
  const [voicesError, setVoicesError] = useState("");

  useEffect(() => {
    fetch("/api/voices")
      .then((r) => (r.ok ? r.json() : Promise.reject(r)))
      .then(setVoices)
      .catch(() => setVoicesError("Can't reach the backend. Is it running on port 8000? (Use start.bat)"));
  }, []);

  return (
    <main className={`app ${tab !== "audio" ? "wide" : ""}`}>
      <header>
        <h1>{TABS.find((t) => t.id === tab).title}</h1>
        <p>Runs locally with Kokoro TTS. No API key and no character limit.</p>
      </header>

      <nav className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "active" : ""} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </nav>

      {voicesError && <p className="error">{voicesError}</p>}

      {/* All tabs stay mounted so switching doesn't lose your work. */}
      <div hidden={tab !== "audio"}>
        <AudioTab voices={voices} />
      </div>
      <div hidden={tab !== "video"}>
        <VideoTab voices={voices} />
      </div>
    </main>
  );
}
