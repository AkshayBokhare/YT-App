import { useEffect, useMemo, useRef, useState } from "react";
import SeoPanel from "./SeoPanel.jsx";
import VoicePicker from "./VoicePicker.jsx";
import { SpeedSlider, errorMessage, formatTime, timestamp } from "./AudioTab.jsx";
import { MOTIONS, NEEDS_DEPTH, decodePcm16, getSize, loadImage, loadVideo, renderVideo, resolveMotion } from "./video/engine.js";

const EXAMPLE = `Welcome! Today we'll explore the solar system in under a minute.
The Sun is a giant ball of hot gas. It holds more than ninety-nine percent of the solar system's mass.
Mercury is the closest planet to the Sun. A year there lasts just eighty-eight days.
Thanks for watching! Subscribe for more space facts.`;

let nextId = 1;
const isMedia = (f) => f?.type.startsWith("image/") || f?.type.startsWith("video/");
const toItem = (file) => ({
  id: nextId++,
  file,
  url: URL.createObjectURL(file),
  kind: file.type.startsWith("video/") ? "video" : "image",
});
const canEncode = typeof window !== "undefined" && "VideoEncoder" in window && "AudioEncoder" in window;

export default function VideoTab({ voices }) {
  const [script, setScript] = useState("");
  const [images, setImages] = useState([]); // [{ id, file, url }]; scene i uses images[i], repeating if there are fewer
  const [motions, setMotions] = useState({}); // scene index -> motion id
  const [voice, setVoice] = useState("af_heart");
  const [speed, setSpeed] = useState(1);
  const [format, setFormat] = useState("16:9");
  const [resolution, setResolution] = useState("1080p");
  const [fit, setFit] = useState("cover");
  const [transition, setTransition] = useState("fade");
  const [transitionSec, setTransitionSec] = useState(0.8);
  const [captions, setCaptions] = useState("word");
  const [captionPos, setCaptionPos] = useState("bottom");
  const [music, setMusic] = useState(null);
  const [musicVolume, setMusicVolume] = useState(0.12);

  const [status, setStatus] = useState(null); // { stage, value }
  const [error, setError] = useState("");
  const [result, setResult] = useState(null); // { url, size, duration }
  const canvasRef = useRef(null);
  const abortRef = useRef(null);
  const voiceCache = useRef(new Map());
  const depthCache = useRef(new Map()); // image id -> depth canvas (the AI step takes a few seconds per image)
  const renderStart = useRef(0);

  const scenes = useMemo(() => script.split(/\n+/).map((s) => s.trim()).filter(Boolean), [script]);
  const words = scenes.join(" ").split(/\s+/).filter(Boolean).length;
  const estimate = words / (2.6 * speed) + scenes.length * 0.5;
  const busy = status !== null;

  useEffect(() => () => result && URL.revokeObjectURL(result.url), [result]);

  // ---------- images ----------
  function addImages(fileList) {
    const files = [...fileList].filter(isMedia);
    if (!files.length) return;
    setImages((imgs) => [...imgs, ...files.map(toItem)]);
  }
  function setImageAt(i, file) {
    if (!isMedia(file)) return;
    setImages((imgs) => {
      if (!imgs.length) return [toItem(file)];
      const next = [...imgs];
      for (let k = next.length; k < i; k++) next.push(next[k % imgs.length]); // fill repeats up to i
      next[i] = toItem(file);
      return next;
    });
  }
  function setAllMotions(motion) {
    setMotions(Object.fromEntries(scenes.map((_, i) => [i, motion])));
  }
  function moveImage(i, dir) {
    setImages((imgs) => {
      const j = i + dir;
      if (i >= imgs.length || j < 0 || j >= imgs.length) return imgs;
      const next = [...imgs];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }
  function removeImage(i) {
    setImages((imgs) => imgs.filter((_, k) => k !== i));
  }
  const imageFor = (i) => (images.length ? images[i % images.length] : null);

  // ---------- generate ----------
  async function generate() {
    setError("");
    setResult(null);
    const ac = new AbortController();
    abortRef.current = ac;
    const bitmaps = [];
    try {
      // 1. Voice for each scene (cached, so re-rendering with new images/effects is fast)
      const voiced = [];
      for (let i = 0; i < scenes.length; i++) {
        setStatus({ stage: `Generating voice: scene ${i + 1} of ${scenes.length}`, value: i / scenes.length });
        const key = `${voice}|${speed}|${scenes[i]}`;
        if (!voiceCache.current.has(key)) {
          const res = await fetch("/api/scene-audio", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: scenes[i], voice, speed }),
            signal: ac.signal,
          });
          if (!res.ok) throw new Error(`Scene ${i + 1}: ${await errorMessage(res)}`);
          const data = await res.json();
          voiceCache.current.set(key, {
            pcm: decodePcm16(data.pcm16),
            sampleRate: data.sample_rate,
            duration: data.duration,
            sentences: data.sentences,
          });
        }
        voiced.push(voiceCache.current.get(key));
      }

      // 2. Decode images/clips once each
      setStatus({ stage: "Preparing images and clips", value: 0 });
      const size = getSize(format, resolution);
      const assets = new Map();
      const sceneMotion = (i) => resolveMotion(motions[i], i, imageFor(i).kind === "video");
      for (let i = 0; i < scenes.length; i++) {
        const item = imageFor(i);
        if (assets.has(item.id)) continue;
        const asset = item.kind === "video" ? await loadVideo(item.file, size.width, size.height) : await loadImage(item.file, size.width, size.height);
        assets.set(item.id, asset);
        if (asset.img) bitmaps.push(asset.img);
      }

      // 3. Depth maps (AI, runs in the browser) for images that use 3D or breathing effects
      const needDepth = [...new Set(scenes.map((_, i) => i).filter((i) => NEEDS_DEPTH.has(sceneMotion(i))).map((i) => imageFor(i).id))];
      for (let k = 0; k < needDepth.length; k++) {
        if (ac.signal.aborted) throw new DOMException("Cancelled", "AbortError");
        const id = needDepth[k];
        setStatus({ stage: `Analyzing depth (AI): image ${k + 1} of ${needDepth.length}`, value: k / needDepth.length });
        if (!depthCache.current.has(id)) {
          const { estimateDepth } = await import("./video/depth.js");
          depthCache.current.set(id, await estimateDepth(assets.get(id).img));
        }
        assets.get(id).depth = depthCache.current.get(id);
      }

      // 4. Render frames + encode MP4
      renderStart.current = 0;
      const out = await renderVideo({
        scenes: scenes.map((_, i) => ({
          ...voiced[i],
          asset: assets.get(imageFor(i).id),
          motion: sceneMotion(i),
        })),
        opts: { ...size, transition, transitionSec, fit, captions, captionPos, music, musicVolume },
        canvas: canvasRef.current,
        signal: ac.signal,
        onProgress: (p) => {
          if (p.stage === "Rendering video" && !renderStart.current) renderStart.current = performance.now();
          setStatus(p);
        },
      });
      setResult({ url: URL.createObjectURL(out.blob), size: out.blob.size, duration: out.duration });
    } catch (e) {
      if (e.name !== "AbortError") setError(e.message || String(e));
    } finally {
      bitmaps.forEach((b) => b.close());
      setStatus(null);
    }
  }

  function download() {
    const a = document.createElement("a");
    a.href = result.url;
    a.download = `video-${format === "9:16" ? "short" : "youtube"}-${timestamp()}.mp4`;
    a.click();
  }

  let eta = "";
  if (status?.stage === "Rendering video" && renderStart.current && status.value > 0.03) {
    const elapsed = (performance.now() - renderStart.current) / 1000;
    eta = ` · about ${formatTime((elapsed / status.value) * (1 - status.value))} left`;
  }

  const missing = !images.length ? "Add at least one image." : !scenes.length ? "Write your script first." : "";

  return (
    <div className="video-layout">
      <div className="video-main">
        <section className="card">
          <div className="row-between">
            <label htmlFor="script">Script: each line is one scene</label>
            {!script && (
              <button className="link" onClick={() => setScript(EXAMPLE)}>
                Use example
              </button>
            )}
          </div>
          <textarea
            id="script"
            value={script}
            onChange={(e) => setScript(e.target.value)}
            rows={8}
            placeholder={"Scene 1 narration…\nScene 2 narration…\nScene 3 narration…"}
          />
          <div className="counter">
            {scenes.length} scene{scenes.length === 1 ? "" : "s"} · {words} words · ≈ {formatTime(estimate)} of video
          </div>
        </section>

        <section
          className="card"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            addImages(e.dataTransfer.files);
          }}
        >
          <div className="row-between">
            <span className="field-label">Scenes &amp; images</span>
            <label className="button-secondary">
              + Add images / clips
              <input type="file" accept="image/*,video/*" multiple hidden onChange={(e) => (addImages(e.target.files), (e.target.value = ""))} />
            </label>
          </div>
          <p className="muted">
            Images (or video clips) go to scenes in order. Drop files here, use ↑ ↓ to reorder, or drop a file on a scene to replace it.
            Clips loop if the scene is longer, and their own sound is not used.
            {images.length > 0 && images.length < scenes.length && " Fewer images than scenes: they repeat."}
          </p>
          {scenes.length > 1 && images.length > 0 && (
            <label className="set-all">
              <span className="muted">Motion for all scenes:</span>
              <MotionSelect value="" onChange={setAllMotions} placeholder="Choose…" />
            </label>
          )}

          {scenes.length === 0 && <p className="empty">Write your script above. Each line becomes a scene.</p>}

          <ol className="scenes">
            {scenes.map((text, i) => {
              const img = imageFor(i);
              const own = i < images.length;
              return (
                <li
                  key={i}
                  className="scene"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setImageAt(i, e.dataTransfer.files[0]);
                  }}
                >
                  <div className={`thumb ${format === "9:16" ? "portrait" : ""}`}>
                    {!img && <span>No image</span>}
                    {img?.kind === "image" && <img src={img.url} alt="" className={own ? "" : "repeat"} />}
                    {img?.kind === "video" && <video src={img.url} muted preload="metadata" className={own ? "" : "repeat"} />}
                    {img && !own && <em>repeat</em>}
                    {img?.kind === "video" && own && <em>clip</em>}
                  </div>
                  <div className="scene-body">
                    <div className="scene-title">Scene {i + 1}</div>
                    <p className="scene-text">{text}</p>
                    <div className="scene-actions">
                      <MotionSelect
                        value={motions[i] || "auto"}
                        onChange={(m) => setMotions({ ...motions, [i]: m })}
                        isVideo={img?.kind === "video"}
                        autoLabel={MOTIONS.find((x) => x.id === resolveMotion("auto", i, img?.kind === "video")).label}
                      />
                      <button className="icon" title="Move image up" disabled={!own || i === 0} onClick={() => moveImage(i, -1)}>↑</button>
                      <button className="icon" title="Move image down" disabled={!own || i >= images.length - 1} onClick={() => moveImage(i, 1)}>↓</button>
                      <label className="icon" title="Replace image or clip">
                        🖼
                        <input type="file" accept="image/*,video/*" hidden onChange={(e) => (setImageAt(i, e.target.files[0]), (e.target.value = ""))} />
                      </label>
                      {own && (
                        <button className="icon" title="Remove image" onClick={() => removeImage(i)}>✕</button>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>

          {images.length > scenes.length && (
            <div className="extras">
              <span className="muted">
                {scenes.length === 0
                  ? `✓ ${images.length} file${images.length === 1 ? "" : "s"} added. Now write your script: each line gets the next one.`
                  : "Extra files (not used, click to remove):"}
              </span>
              {images.slice(scenes.length).map((img, k) => (
                <button key={`${img.id}-${k}`} className="extra" title="Remove" onClick={() => removeImage(scenes.length + k)}>
                  {img.kind === "video" ? <video src={img.url} muted preload="metadata" /> : <img src={img.url} alt="" />}
                </button>
              ))}
            </div>
          )}
        </section>

        <SeoPanel script={script} shorts={format === "9:16"} />

        {(busy || result) && (
          <section className="card result">
            {busy && (
              <>
                <div className="progress">
                  <div style={{ width: `${Math.round((status.value || 0) * 100)}%` }} />
                </div>
                <div className="row-between">
                  <span className="muted">
                    {status.stage}
                    {status.stage === "Rendering video" ? ` ${Math.round(status.value * 100)}%` : ""}
                    {eta}
                  </span>
                  <button className="button-secondary" onClick={() => abortRef.current?.abort()}>
                    Cancel
                  </button>
                </div>
                <p className="muted">Keep this tab open while it renders.</p>
              </>
            )}
            {result && !busy && (
              <>
                <video controls src={result.url} className={format === "9:16" ? "portrait" : ""} />
                <div className="result-row">
                  <span className="muted">
                    {formatTime(result.duration)} · {(result.size / 1024 / 1024).toFixed(1)} MB · MP4
                  </span>
                  <button className="primary" onClick={download}>
                    Download MP4
                  </button>
                </div>
              </>
            )}
          </section>
        )}
        {/* Always mounted so it exists when rendering starts; shown as a live preview while rendering. */}
        <canvas ref={canvasRef} className={`preview ${format === "9:16" ? "portrait" : ""}`} hidden={!busy} />
      </div>

      <aside className="card settings">
        <div className="field">
          <span className="field-label">Voice</span>
          <VoicePicker voices={voices} value={voice} onChange={setVoice} speed={speed} />
        </div>
        <SpeedSlider speed={speed} setSpeed={setSpeed} id="speed-video" />

        <Select label="Format" value={format} onChange={setFormat} options={[["16:9", "YouTube 16:9 (landscape)"], ["9:16", "Shorts / Reels 9:16 (vertical)"]]} />
        <Select label="Quality" value={resolution} onChange={setResolution} options={[["1080p", "1080p (best)"], ["720p", "720p (faster)"]]} />
        <Select label="Image fit" value={fit} onChange={setFit} options={[["cover", "Fill the frame (crop edges)"], ["fit", "Show whole image (blurred background)"]]} />
        <Select
          label="Transition"
          value={transition}
          onChange={setTransition}
          options={[["fade", "Crossfade"], ["slide", "Slide"], ["zoom", "Zoom"], ["black", "Fade through black"], ["none", "Cut (none)"]]}
        />
        {transition !== "none" && (
          <div className="field">
            <label htmlFor="tdur" className="field-label">
              Transition length <span className="muted">{transitionSec.toFixed(1)}s</span>
            </label>
            <input id="tdur" type="range" min="0.3" max="1.5" step="0.1" value={transitionSec} onChange={(e) => setTransitionSec(Number(e.target.value))} />
          </div>
        )}
        <Select
          label="Subtitles"
          value={captions}
          onChange={setCaptions}
          options={[["word", "Word highlight (Shorts style)"], ["sentence", "Full sentences"], ["off", "Off"]]}
        />
        {captions !== "off" && (
          <Select label="Subtitle position" value={captionPos} onChange={setCaptionPos} options={[["bottom", "Bottom"], ["center", "Center"]]} />
        )}

        <div className="field">
          <span className="field-label">Background music (optional)</span>
          <label className="button-secondary file">
            {music ? `🎵 ${music.name}` : "Choose MP3/WAV…"}
            <input type="file" accept="audio/*" hidden onChange={(e) => setMusic(e.target.files[0] || null)} />
          </label>
          {music && (
            <>
              <label htmlFor="mvol" className="muted">
                Music volume {Math.round(musicVolume * 100)}%
              </label>
              <input id="mvol" type="range" min="0" max="0.5" step="0.01" value={musicVolume} onChange={(e) => setMusicVolume(Number(e.target.value))} />
              <button className="link" onClick={() => setMusic(null)}>
                Remove music
              </button>
            </>
          )}
        </div>

        <button className="primary" onClick={generate} disabled={busy || !!missing || !voices.length || !canEncode}>
          {busy ? "Working…" : "Generate video"}
        </button>
        {missing && <p className="muted">{missing}</p>}
        {!canEncode && <p className="error">This browser can't encode video. Use a recent Chrome or Edge.</p>}
        {error && <p className="error">{error}</p>}
      </aside>
    </div>
  );
}

function MotionSelect({ value, onChange, isVideo = false, autoLabel, placeholder }) {
  const camera = MOTIONS.filter((m) => m.group === "camera");
  const effects = MOTIONS.filter((m) => m.group === "effect");
  return (
    <select value={value} onChange={(e) => e.target.value && onChange(e.target.value)} aria-label="Motion">
      {placeholder && <option value="">{placeholder}</option>}
      <optgroup label="Camera">
        {camera.map((m) => (
          <option key={m.id} value={m.id}>
            {m.id === "auto" && autoLabel ? `Auto (${autoLabel})` : m.label}
          </option>
        ))}
      </optgroup>
      {!isVideo && (
        <optgroup label="Animation effects (images)">
          {effects.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

function Select({ label, value, onChange, options }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}
