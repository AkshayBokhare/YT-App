// Depth estimation in the browser with Depth Anything V2 Small (Apache 2.0).
// Model and runtime files are served locally from /public, so this works offline and needs no account.
import { RawImage, env, pipeline } from "@huggingface/transformers";

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = "/models/";
// Absolute URLs to the local copies in public/ort (otherwise it would fetch them from a CDN).
env.backends.onnx.wasm.wasmPaths = {
  mjs: `${location.origin}/ort/ort-wasm-simd-threaded.asyncify.mjs`,
  wasm: `${location.origin}/ort/ort-wasm-simd-threaded.asyncify.wasm`,
};

let estimatorPromise = null;

function getEstimator() {
  estimatorPromise ??= pipeline("depth-estimation", "depth-anything-v2-small", { dtype: "q8", device: "wasm" });
  return estimatorPromise;
}

/**
 * Returns a grayscale depth canvas (white = near, black = far), lightly blurred so the 3D warp stays smooth.
 * Runs on a 518px copy of the image; the result is scaled with the texture.
 */
export async function estimateDepth(source) {
  const estimator = await getEstimator();
  const scale = Math.min(1, 518 / Math.max(source.width, source.height));
  const c = new OffscreenCanvas(Math.round(source.width * scale), Math.round(source.height * scale));
  c.getContext("2d").drawImage(source, 0, 0, c.width, c.height);
  const { depth } = await estimator(RawImage.fromCanvas(c));

  // Normalise to the full 0..255 range.
  const d = depth.data;
  let lo = 255, hi = 0;
  for (let i = 0; i < d.length; i++) { if (d[i] < lo) lo = d[i]; if (d[i] > hi) hi = d[i]; }
  const range = Math.max(1, hi - lo);
  // Grow near objects by a few pixels (max filter) so edge stretching lands on the background, not the subject.
  const grown = dilate(d, depth.width, depth.height, 3);
  const rgba = new Uint8ClampedArray(depth.width * depth.height * 4);
  for (let i = 0; i < d.length; i++) {
    const v = ((grown[i] - lo) * 255) / range;
    rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = v;
    rgba[i * 4 + 3] = 255;
  }
  const raw = new OffscreenCanvas(depth.width, depth.height);
  raw.getContext("2d").putImageData(new ImageData(rgba, depth.width, depth.height), 0, 0);

  const out = document.createElement("canvas");
  out.width = depth.width;
  out.height = depth.height;
  const octx = out.getContext("2d");
  octx.filter = "blur(1px)";
  octx.drawImage(raw, 0, 0);
  return out;
}

/** Separable max filter with the given radius. */
function dilate(src, w, h, r) {
  const tmp = new Uint8Array(src.length);
  const out = new Uint8Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) m = Math.max(m, src[y * w + k]);
      tmp[y * w + x] = m;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let m = 0;
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) m = Math.max(m, tmp[k * w + x]);
      out[y * w + x] = m;
    }
  }
  return out;
}
