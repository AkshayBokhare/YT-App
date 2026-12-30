// Turns scenes (image + voice audio + sentence timings) into an MP4, entirely in the browser.
import {
  ALL_FORMATS,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
} from "mediabunny";
import { EFFECT_MODES, EffectRenderer } from "./effects.js";

export { NEEDS_DEPTH } from "./effects.js";

export const FPS = 30;
const AUDIO_RATE = 48000;
const ZOOM = 0.14; // how far the Ken Burns zoom/pan goes (14%)

// group "camera" works on images and video clips; "effect" (GPU) only on images.
export const MOTIONS = [
  { id: "auto", label: "Auto", group: "camera" },
  { id: "zoom-in", label: "Zoom in", group: "camera" },
  { id: "zoom-out", label: "Zoom out", group: "camera" },
  { id: "pan-left", label: "Pan left", group: "camera" },
  { id: "pan-right", label: "Pan right", group: "camera" },
  { id: "pan-up", label: "Pan up", group: "camera" },
  { id: "pan-down", label: "Pan down", group: "camera" },
  { id: "none", label: "Still", group: "camera" },
  { id: "parallax", label: "3D parallax (side)", group: "effect" },
  { id: "orbit", label: "3D orbit", group: "effect" },
  { id: "push", label: "3D push-in", group: "effect" },
  { id: "wind", label: "Wind sway", group: "effect" },
  { id: "breathe", label: "Breathing", group: "effect" },
];
const AUTO_CYCLE = ["zoom-in", "pan-right", "zoom-out", "pan-left", "zoom-in", "pan-up", "zoom-out", "pan-down"];
export const resolveMotion = (motion, index, isVideo = false) => {
  if (isVideo) return motion && motion !== "auto" && !EFFECT_MODES[motion] ? motion : "none"; // clips already move
  return motion && motion !== "auto" ? motion : AUTO_CYCLE[index % AUTO_CYCLE.length];
};

export function getSize(format, resolution) {
  const long = resolution === "720p" ? 1280 : 1920;
  const short = resolution === "720p" ? 720 : 1080;
  return format === "9:16" ? { width: short, height: long } : { width: long, height: short };
}

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (u) => 0.5 - 0.5 * Math.cos(Math.PI * clamp01(u));

// ---------- inputs ----------

export function decodePcm16(base64) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const ints = new Int16Array(bytes.buffer);
  const floats = new Float32Array(ints.length);
  for (let i = 0; i < ints.length; i++) floats[i] = ints[i] / 32768;
  return floats;
}

/** Decode an image file once, downscaled to what the video needs, plus a tiny blurred copy for "fit" backgrounds. */
export async function loadImage(file, width, height) {
  let img = await createImageBitmap(file);
  const needed = Math.max(width / img.width, height / img.height) * (1 + ZOOM) * 1.1;
  if (needed < 1) {
    const resized = await createImageBitmap(img, {
      resizeWidth: Math.round(img.width * needed),
      resizeHeight: Math.round(img.height * needed),
      resizeQuality: "high",
    });
    img.close();
    img = resized;
  }
  return { kind: "image", img, bg: makeBlurredBg(img) };
}

function makeBlurredBg(source) {
  const bg = document.createElement("canvas");
  bg.width = 96;
  bg.height = Math.max(1, Math.round((96 * source.height) / source.width));
  const bctx = bg.getContext("2d");
  bctx.filter = "blur(4px)";
  bctx.drawImage(source, 0, 0, bg.width, bg.height);
  return bg;
}

/** Open a video clip (MP4/WebM/MOV). Frames are decoded during rendering; the clip loops if the scene is longer. */
export async function loadVideo(file, width, height) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error(`"${file.name}" has no video track.`);
  if (!(await track.canDecode())) throw new Error(`"${file.name}": this browser can't decode that video format. Try an MP4 (H.264).`);
  const firstTs = await track.getFirstTimestamp();
  const duration = Math.max(0.1, (await track.computeDuration()) - firstTs);
  const scale = Math.min(1, Math.max(width / track.displayWidth, height / track.displayHeight) * (1 + ZOOM) * 1.1);
  const size = { width: Math.round(track.displayWidth * scale), height: Math.round(track.displayHeight * scale) };
  const first = await new CanvasSink(track, { ...size, fit: "fill" }).getCanvas(firstTs);
  const poster = document.createElement("canvas");
  Object.assign(poster, size);
  if (first) poster.getContext("2d").drawImage(first.canvas, 0, 0);
  return { kind: "video", track, size, firstTs, duration, poster, bg: makeBlurredBg(poster), name: file.name };
}

// ---------- timeline & subtitles ----------

export function buildTimeline(scenes) {
  let t = 0;
  return scenes.map((s) => {
    const start = t;
    t += s.duration;
    return { ...s, start, end: t };
  });
}

/** Split each sentence into on-screen caption chunks with per-word times (estimated from word length). */
export function buildCues(timeline, mode) {
  if (mode === "off") return [];
  const maxWords = mode === "word" ? 5 : 12;
  const cues = [];
  for (const scene of timeline) {
    scene.sentences.forEach((sen, k) => {
      const speakStart = scene.start + sen.start;
      const speakLen = sen.end - sen.start;
      const showUntil = scene.start + (k < scene.sentences.length - 1 ? scene.sentences[k + 1].start : sen.end);
      const words = sen.text.split(/\s+/).filter(Boolean);
      const weights = words.map((w) => w.length + 2);
      const total = weights.reduce((a, b) => a + b, 0);
      let acc = 0;
      const timed = words.map((text, j) => {
        const start = speakStart + (speakLen * acc) / total;
        acc += weights[j];
        return { text, start, end: speakStart + (speakLen * acc) / total };
      });
      const chunks = Math.ceil(timed.length / maxWords);
      const size = Math.ceil(timed.length / chunks);
      for (let j = 0; j < timed.length; j += size) {
        const part = timed.slice(j, j + size);
        const end = j + size >= timed.length ? showUntil : timed[j + size].start;
        cues.push({ start: part[0].start, end, words: part });
      }
    });
  }
  return cues;
}

// ---------- drawing ----------

function drawImageWithMotion(ctx, W, H, img, bg, motion, u, fit) {
  const e = smooth(u);
  let s = 1, px = 0, py = 0; // px/py: image offset as a fraction of the available slack (-1..1)
  switch (motion) {
    case "parallax": case "orbit": case "push": s = 1.07; break; // small zoom hides the warped edges
    case "wind": case "breathe": s = 1.03 + 0.04 * e; break; // plus a slow push-in
    case "zoom-in": s = 1 + ZOOM * e; break;
    case "zoom-out": s = 1 + ZOOM * (1 - e); break;
    case "pan-left": s = 1 + ZOOM; px = -1 + 2 * e; break;
    case "pan-right": s = 1 + ZOOM; px = 1 - 2 * e; break;
    case "pan-up": s = 1 + ZOOM; py = -1 + 2 * e; break;
    case "pan-down": s = 1 + ZOOM; py = 1 - 2 * e; break;
    default: break;
  }
  if (fit === "fit") {
    const bs = Math.max(W / bg.width, H / bg.height) * 1.1;
    ctx.drawImage(bg, (W - bg.width * bs) / 2, (H - bg.height * bs) / 2, bg.width * bs, bg.height * bs);
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(0, 0, W, H);
  }
  const base = fit === "fit" ? Math.min(W / img.width, H / img.height) : Math.max(W / img.width, H / img.height);
  const dw = img.width * base * s;
  const dh = img.height * base * s;
  const slackX = Math.max((dw - W) / 2, fit === "fit" ? W * 0.02 : 0) * 0.95;
  const slackY = Math.max((dh - H) / 2, fit === "fit" ? H * 0.02 : 0) * 0.95;
  ctx.drawImage(img, (W - dw) / 2 + px * slackX, (H - dh) / 2 + py * slackY, dw, dh);
}

function drawScene(ctx, o, scene, t, offsetX = 0) {
  const { W, H, T } = o;
  const u = (t - (scene.start - T / 2)) / (scene.end - scene.start + T);
  ctx.save();
  ctx.beginPath();
  ctx.rect(offsetX, 0, W, H);
  ctx.clip();
  ctx.translate(offsetX, 0);
  drawImageWithMotion(ctx, W, H, sceneSource(o, scene, u, t), scene.asset.bg, scene.motion, u, o.fit);
  ctx.restore();
}

/** The picture for a scene at time t: the current clip frame, the GPU-effect render, or the plain image. */
function sceneSource(o, scene, u, t) {
  if (scene.asset.kind === "video") return scene.currentFrame || scene.asset.poster;
  if (EFFECT_MODES[scene.motion] && o.effects) return o.effects.render(scene.asset, scene.motion, u, t);
  return scene.asset.img;
}

/** Which scene(s) are on screen at time t: { a, b, p } where b/p are set during a transition. */
function framePlan(timeline, t, T) {
  let i = timeline.findIndex((s) => t < s.end);
  if (i < 0) i = timeline.length - 1;
  const cur = timeline[i];
  if (T > 0 && i < timeline.length - 1 && t > cur.end - T / 2) return { a: i, b: i + 1, p: (t - (cur.end - T / 2)) / T };
  if (T > 0 && i > 0 && t < cur.start + T / 2) return { a: i - 1, b: i, p: (t - (cur.start - T / 2)) / T };
  return { a: i, b: null, p: 0 };
}

function drawTransition(ctx, o, a, b, p, t) {
  const { W, H } = o;
  const e = smooth(p);
  switch (o.transition) {
    case "slide":
      drawScene(ctx, o, a, t, -e * W);
      drawScene(ctx, o, b, t, (1 - e) * W);
      break;
    case "black":
      drawScene(ctx, o, p < 0.5 ? a : b, t);
      ctx.fillStyle = `rgba(0,0,0,${p < 0.5 ? 2 * p : 2 * (1 - p)})`;
      ctx.fillRect(0, 0, W, H);
      break;
    case "zoom":
      ctx.save();
      ctx.translate(W / 2, H / 2);
      ctx.scale(1 + 0.25 * e, 1 + 0.25 * e);
      ctx.translate(-W / 2, -H / 2);
      drawScene(ctx, o, a, t);
      ctx.restore();
      ctx.globalAlpha = e;
      drawScene(ctx, o, b, t);
      ctx.globalAlpha = 1;
      break;
    default: // crossfade
      drawScene(ctx, o, a, t);
      ctx.globalAlpha = e;
      drawScene(ctx, o, b, t);
      ctx.globalAlpha = 1;
  }
}

export function drawCaption(ctx, o, cue, t) {
  const { W, H } = o;
  const portrait = H > W;
  const fs = Math.round(Math.min(W, H) * (portrait ? 0.066 : 0.05));
  ctx.font = `800 ${fs}px "Segoe UI", Arial, sans-serif`;
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  const space = ctx.measureText(" ").width;
  const maxW = W * 0.86;

  const lines = [[]];
  let lineW = 0;
  for (const word of cue.words) {
    const w = ctx.measureText(word.text).width;
    if (lines[lines.length - 1].length && lineW + space + w > maxW) {
      lines.push([]);
      lineW = 0;
    }
    lines[lines.length - 1].push({ ...word, w });
    lineW += (lineW ? space : 0) + w;
  }

  const lineH = fs * 1.25;
  const blockH = lineH * lines.length;
  let y =
    o.captionPos === "center"
      ? H / 2 - blockH / 2 + fs
      : (portrait ? H * 0.74 : H * 0.92) - blockH + fs;

  ctx.lineWidth = fs * 0.16;
  ctx.strokeStyle = "rgba(0,0,0,0.92)";
  for (const line of lines) {
    const width = line.reduce((a, w) => a + w.w, 0) + space * (line.length - 1);
    let x = (W - width) / 2;
    for (const word of line) {
      const active = o.captions === "word" && t >= word.start && t < word.end;
      ctx.strokeText(word.text, x, y);
      ctx.fillStyle = active ? "#FFD60A" : "#FFFFFF";
      ctx.fillText(word.text, x, y);
      x += word.w + space;
    }
    y += lineH;
  }
}

export function drawFrame(ctx, o, timeline, cues, t) {
  const { W, H, T } = o;
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);

  const plan = framePlan(timeline, t, T);
  if (plan.b !== null) drawTransition(ctx, o, timeline[plan.a], timeline[plan.b], plan.p, t);
  else drawScene(ctx, o, timeline[plan.a], t);

  const cue = cues.find((c) => t >= c.start && t < c.end);
  if (cue) drawCaption(ctx, o, cue, t);
}

// ---------- audio ----------

/** musicOffset: start the music this many seconds in (long videos in parts continue the music). */
export async function mixAudio(timeline, total, music, musicVolume, { musicOffset = 0, fadeIn = true, fadeOut: doFadeOut = true } = {}) {
  const ctx = new OfflineAudioContext(2, Math.ceil(total * AUDIO_RATE), AUDIO_RATE);
  for (const s of timeline) {
    const buf = ctx.createBuffer(1, s.pcm.length, s.sampleRate);
    buf.copyToChannel(s.pcm, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(s.start);
  }
  if (music && musicVolume > 0) {
    const mbuf = await ctx.decodeAudioData(await music.arrayBuffer());
    const src = ctx.createBufferSource();
    src.buffer = mbuf;
    src.loop = true;
    const gain = ctx.createGain();
    const fadeOut = Math.max(1, total - 2.5);
    gain.gain.setValueAtTime(fadeIn ? 0 : musicVolume, 0);
    gain.gain.linearRampToValueAtTime(musicVolume, 1);
    if (doFadeOut) {
      gain.gain.setValueAtTime(musicVolume, fadeOut);
      gain.gain.linearRampToValueAtTime(0, total);
    }
    src.connect(gain).connect(ctx.destination);
    src.start(0, musicOffset % mbuf.duration);
  }
  return ctx.startRendering();
}

// ---------- render ----------

/**
 * scenes: [{ asset, motion, pcm, sampleRate, duration, sentences }]
 * opts: { width, height, transition, transitionSec, fit, captions, captionPos, music, musicVolume }
 */
export async function renderVideo({ scenes, opts, canvas, onProgress, signal }) {
  const W = opts.width, H = opts.height;
  const shortest = Math.min(...scenes.map((s) => s.duration));
  const T = opts.transition === "none" ? 0 : Math.min(opts.transitionSec, shortest * 0.5);
  const o = { W, H, T, transition: opts.transition, fit: opts.fit, captions: opts.captions, captionPos: opts.captionPos };

  const timeline = buildTimeline(scenes);
  const cues = buildCues(timeline, opts.captions);
  const total = timeline[timeline.length - 1].end;
  const frames = Math.ceil(total * FPS);

  onProgress?.({ stage: "Mixing audio", value: 0 });
  const audio = await mixAudio(timeline, total, opts.music, opts.musicVolume);

  if (timeline.some((s) => s.asset.kind === "image" && EFFECT_MODES[s.motion])) o.effects = new EffectRenderer();

  // Video clips: work out every clip timestamp each scene will need (looping), then decode them in order.
  const plans = Array.from({ length: frames }, (_, f) => framePlan(timeline, f / FPS, T));
  const clipTimes = new Map();
  plans.forEach((plan, f) => {
    for (const k of [plan.a, plan.b]) {
      const s = k === null ? null : timeline[k];
      if (s?.asset.kind !== "video") continue;
      const local = Math.max(0, f / FPS - (s.start - T / 2));
      const ts = s.asset.firstTs + (local % s.asset.duration);
      if (!clipTimes.has(k)) clipTimes.set(k, []);
      clipTimes.get(k).push(ts);
    }
  });
  for (const [k, times] of clipTimes) {
    const sink = new CanvasSink(timeline[k].asset.track, { ...timeline[k].asset.size, fit: "fill", poolSize: 3 });
    timeline[k].frameIter = sink.canvasesAtTimestamps(times);
  }

  try {
    return await encodeVideo({
      canvas, width: W, height: H, total, audio, onProgress, signal,
      drawAt: async (ctx, t, f) => {
        for (const k of [plans[f].a, plans[f].b]) {
          const s = k === null ? null : timeline[k];
          if (s?.frameIter) {
            const { value } = await s.frameIter.next();
            if (value) s.currentFrame = value.canvas;
          }
        }
        drawFrame(ctx, o, timeline, cues, t);
      },
    });
  } finally {
    o.effects?.dispose();
    for (const s of timeline) await s.frameIter?.return();
  }
}

/**
 * Shared MP4 writer: calls drawAt(ctx, t, frameIndex) for every frame, adds the mixed audio,
 * and returns { blob, duration }. Used by the Video tab and the Cartoon tab.
 */
export async function encodeVideo({ canvas, width, height, total, audio, drawAt, onProgress, signal }) {
  const videoCodec = await getFirstEncodableVideoCodec(["avc", "vp9", "av1"], { width, height });
  const audioCodec = await getFirstEncodableAudioCodec(["aac", "opus"], { numberOfChannels: 2, sampleRate: AUDIO_RATE });
  if (!videoCodec || !audioCodec) throw new Error("This browser can't encode MP4 video. Use a recent Chrome or Edge.");

  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
  const videoSource = new CanvasSource(canvas, { codec: videoCodec, quality: QUALITY_HIGH });
  const audioSource = new AudioBufferSource({ codec: audioCodec, quality: QUALITY_HIGH });
  output.addVideoTrack(videoSource, { frameRate: FPS });
  output.addAudioTrack(audioSource);
  await output.start();
  await audioSource.add(audio);
  audioSource.close();

  const frames = Math.ceil(total * FPS);
  for (let f = 0; f < frames; f++) {
    if (signal?.aborted) {
      await output.cancel();
      throw new DOMException("Cancelled", "AbortError");
    }
    const t = f / FPS;
    await drawAt(ctx, t, f);
    await videoSource.add(t, 1 / FPS);
    if (f % 15 === 0) {
      onProgress?.({ stage: "Rendering video", value: f / frames });
      await new Promise((r) => setTimeout(r)); // let the page repaint
    }
  }
  videoSource.close();
  onProgress?.({ stage: "Finishing MP4", value: 1 });
  await output.finalize();
  return { blob: new Blob([output.target.buffer], { type: "video/mp4" }), duration: total, videoCodec, audioCodec };
}
