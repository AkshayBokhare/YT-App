// GPU (WebGL) image effects: 3D parallax / orbit / push-in from a depth map, wind sway, and breathing.
// Each call renders one image at one moment into a shared canvas, which the caller draws right away.

export const EFFECT_MODES = { parallax: 1, orbit: 2, push: 3, wind: 4, breathe: 5 };
export const NEEDS_DEPTH = new Set(["parallax", "orbit", "push", "breathe"]);

const VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = vec2((aPos.x + 1.0) * 0.5, (1.0 - aPos.y) * 0.5); // (0,0) = top-left
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG = `
precision highp float;
uniform sampler2D uImg;
uniform sampler2D uDepth;
uniform int uMode;
uniform float uU;     // scene progress 0..1
uniform float uTime;  // seconds
varying vec2 vUv;
const float PI = 3.14159265;

float D(vec2 p) { return texture2D(uDepth, clamp(p, 0.0, 1.0)).r; }

// Where a surface at depth h (1 = near, 0 = far) seen at screen point uv comes from in the source image.
vec2 srcAt(vec2 uv, float h, vec2 off, float push) {
  if (uMode == 3) {
    vec2 c = vec2(0.5, 0.55);
    return c + (uv - c) / (1.0 + push * h);
  }
  return uv - off * (h - 0.5);
}

// Ray-march from near to far and take the FIRST (nearest) surface the ray hits, then refine.
// This keeps thin foreground objects (poles, hair, edges) solid instead of smeared or doubled.
vec2 parallax(vec2 uv, vec2 off, float push) {
  const int STEPS = 48;
  float prevH = 1.0;
  float h = 1.0;
  bool hit = false;
  for (int i = 0; i <= STEPS; i++) {
    h = 1.0 - float(i) / float(STEPS);
    if (D(srcAt(uv, h, off, push)) >= h) { hit = true; break; }
    prevH = h;
  }
  if (!hit) return srcAt(uv, 0.0, off, push);
  float lo = h, hi = prevH; // surface lies between these heights
  for (int j = 0; j < 6; j++) {
    float mid = 0.5 * (lo + hi);
    if (D(srcAt(uv, mid, off, push)) >= mid) lo = mid; else hi = mid;
  }
  return srcAt(uv, lo, off, push);
}

void main() {
  vec2 uv = vUv;
  vec2 p = uv;
  float e = 0.5 - 0.5 * cos(PI * clamp(uU, 0.0, 1.0));

  if (uMode == 1) {
    // Side parallax: slow slide from left to right.
    p = parallax(uv, vec2(mix(-1.0, 1.0, e) * 0.022, 0.0), 0.0);
  } else if (uMode == 2) {
    // Orbit: small circle, eased so it starts and ends smoothly.
    float a = 2.0 * PI * e;
    p = parallax(uv, vec2(sin(a) * 0.018, (1.0 - cos(a)) * 0.006), 0.0);
  } else if (uMode == 3) {
    // Push-in (dolly): near things grow faster than the background.
    p = parallax(uv, vec2(0.0), e * 0.08);
  } else if (uMode == 4) {
    // Wind: sway that grows toward the top, like plants, hair or cloth anchored lower down.
    float w = pow(1.0 - uv.y, 1.3);
    float s = sin(uTime * 1.7 + uv.y * 5.0 + uv.x * 2.3) * 0.006
            + sin(uTime * 3.9 + uv.y * 17.0 + uv.x * 9.0) * 0.0022;
    p = uv + vec2(s * w, s * 0.35 * w);
  } else if (uMode == 5) {
    // Breathing: the near subject gently expands upward and sways; the background stays still.
    float m = smoothstep(0.45, 0.8, D(uv));
    float b = 0.5 - 0.5 * cos(2.0 * PI * uTime / 3.8);
    vec2 anchor = vec2(0.5, 1.0);
    vec2 q = anchor + (uv - anchor) / vec2(1.0 + 0.004 * b, 1.0 + 0.014 * b);
    q.x += sin(2.0 * PI * uTime / 5.5) * 0.004 * (1.0 - uv.y);
    p = mix(uv, q, m);
  }
  gl_FragColor = texture2D(uImg, clamp(p, 0.0, 1.0));
}`;

export class EffectRenderer {
  constructor() {
    this.canvas = document.createElement("canvas");
    const gl = this.canvas.getContext("webgl", { preserveDrawingBuffer: true, premultipliedAlpha: false, antialias: false });
    if (!gl) throw new Error("WebGL is not available in this browser, so 3D/wind/breathing effects can't run.");
    this.gl = gl;
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.u = Object.fromEntries(["uImg", "uDepth", "uMode", "uU", "uTime"].map((n) => [n, gl.getUniformLocation(prog, n)]));
    gl.uniform1i(this.u.uImg, 0);
    gl.uniform1i(this.u.uDepth, 1);
    this.textures = new Map(); // asset -> { img, depth }
    this.blank = this.makeTexture(Object.assign(document.createElement("canvas"), { width: 1, height: 1 }));
  }

  makeTexture(source) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /** Render `asset.img` with an effect at scene progress u (0..1) and time (seconds). Returns the canvas. */
  render(asset, effect, u, time) {
    const gl = this.gl;
    let tex = this.textures.get(asset);
    if (!tex) {
      tex = { img: this.makeTexture(asset.img), depth: asset.depth ? this.makeTexture(asset.depth) : this.blank };
      this.textures.set(asset, tex);
    }
    if (this.canvas.width !== asset.img.width || this.canvas.height !== asset.img.height) {
      this.canvas.width = asset.img.width;
      this.canvas.height = asset.img.height;
    }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex.img);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tex.depth);
    gl.uniform1i(this.u.uMode, EFFECT_MODES[effect]);
    gl.uniform1f(this.u.uU, u);
    gl.uniform1f(this.u.uTime, time);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }

  dispose() {
    for (const t of this.textures.values()) {
      this.gl.deleteTexture(t.img);
      if (t.depth !== this.blank) this.gl.deleteTexture(t.depth);
    }
    this.textures.clear();
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
