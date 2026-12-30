import { useEffect, useRef, useState } from "react";
import { errorMessage } from "./AudioTab.jsx";

/** Tags, description and upload time for the script, from live YouTube searches (backend/trends.py). */
export default function SeoPanel({ script, shorts }) {
  const [view, setView] = useState("tag");
  const [topic, setTopic] = useState("");
  const [audience, setAudience] = useState("both");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [data, setData] = useState(null);
  const [description, setDescription] = useState("");
  const [madeFor, setMadeFor] = useState("");

  const inputs = JSON.stringify([script.trim(), topic.trim(), audience, shorts]);

  async function analyse() {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/seo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ script, topic, audience, shorts }),
      });
      if (!res.ok) throw new Error(await errorMessage(res));
      const next = await res.json();
      setData(next);
      setDescription(next.description);
      setMadeFor(inputs);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="card">
      <span className="field-label">Tags &amp; description</span>
      <p className="muted">Finds what people are searching for on YouTube right now that matches your script.</p>

      <div className="seo-form">
        <label className="field">
          <span className="muted">Main topic (optional, gives better results)</span>
          <input className="text-input" value={topic} maxLength={100} placeholder="e.g. solar system" onChange={(e) => setTopic(e.target.value)} />
        </label>
        <label className="field">
          <span className="muted">Audience</span>
          <select value={audience} onChange={(e) => setAudience(e.target.value)}>
            <option value="both">US + Asia</option>
            <option value="us">US only</option>
            <option value="asia">Asia only</option>
          </select>
        </label>
        <button className="primary" onClick={analyse} disabled={loading || !script.trim()}>
          {loading ? "Searching…" : "Find trending tags"}
        </button>
      </div>

      {!script.trim() && <p className="muted">Write your script first.</p>}
      {error && <p className="error">{error}</p>}

      {data && (
        <>
          {madeFor !== inputs && <p className="muted">Your script or settings changed. Search again to update these.</p>}
          <p className="upload-time">🕒 {data.upload_time}</p>

          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={view === "tag"} className={view === "tag" ? "active" : ""} onClick={() => setView("tag")}>
              Tag
            </button>
            <button role="tab" aria-selected={view === "description"} className={view === "description" ? "active" : ""} onClick={() => setView("description")}>
              Description
            </button>
          </div>

          {view === "tag" && !data.tags.length && (
            <p className="empty">No popular searches match this script. Enter a main topic above, in the words people would search for.</p>
          )}
          {view === "tag" && data.tags.length > 0 && (
            <>
              <Block title="Hashtags" hint="already at the end of the description" copy={data.hashtags.join(" ")}>
                {data.hashtags.map((t) => <span key={t} className="chip">{t}</span>)}
              </Block>
              <Block title="Tags" hint="paste into the Tags box in YouTube Studio" copy={data.tags.join(", ")}>
                {data.tags.map((t) => <span key={t} className="chip">{t}</span>)}
              </Block>
              <Block title="Keywords" hint="strongest first: use the first one in your video title" copy={data.keywords.map((k) => k.text).join(", ")}>
                {data.keywords.map((k) => (
                  <span key={k.text} className="chip">
                    {k.text} {k.regions.length > 0 && <small>{k.regions.join(" · ")}</small>}
                  </span>
                ))}
              </Block>
            </>
          )}
          {view === "tag" && data.videos.length > 0 && (
            <div className="seo-block">
              <span className="field-label">Most-viewed videos on this topic (last 60 days)</span>
              <ol className="seo-videos">
                {data.videos.map((v) => (
                  <li key={v.url}>
                    <a href={v.url} target="_blank" rel="noreferrer">{v.title}</a> <span className="muted">{v.views.toLocaleString()} views</span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {view === "description" && (
            <div className="seo-block">
              <div className="row-between">
                <label htmlFor="seo-description">Description</label>
                <CopyButton text={description} />
              </div>
              <textarea id="seo-description" rows={9} value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
          )}
          {data.note && <p className="muted">{data.note}</p>}
        </>
      )}
    </section>
  );
}

function Block({ title, hint, copy, children }) {
  return (
    <div className="seo-block">
      <div className="row-between">
        <span className="field-label">
          {title} <span className="muted">{hint}</span>
        </span>
        <CopyButton text={copy} />
      </div>
      <div className="row-wrap">{children}</div>
    </div>
  );
}

function CopyButton({ text }) {
  const [label, setLabel] = useState("Copy");
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setLabel("Copied ✓");
    } catch {
      setLabel("Couldn't copy");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setLabel("Copy"), 1500);
  }
  return (
    <button type="button" className="button-secondary" onClick={copy}>
      {label}
    </button>
  );
}
