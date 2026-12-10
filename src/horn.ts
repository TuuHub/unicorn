// The horn from unicorn.tuuhub.com's hero, for the sign-in page.
//
// FRAG is the landing page's fragment shader verbatim (unicorn-site
// src/components/hero/horn-frag.ts): a raymarched spiral horn shaded as a thin film, so its
// colour slides as it turns. On the sign-in page it is set in type, on the page itself: the shader
// renders offscreen, and each character cell over the art column takes a glyph by brightness
// (RAMP) and the horn's own colour. The tip is a flashlight: its beam follows the pointer (and
// sweeps slowly, like a lighthouse, when there is none), and what is written in the dark shows up
// in it in the horn's spectrum: the name across the top in letters made of itself, lines of the
// kind of thing unicorn keeps, and dust. Out of the light the page is a faint grid of points.
// What the light finds fades out around the form and every block of text, so it never writes over
// words. A click flares the beam as the horn's colour wave runs up; the pointer leans the horn and
// a drag spins it with momentum, as on the hero. Reduced motion gets one still frame.
// Inline script only, so the pages' CSP needs nothing new.
//
// Until the first frame lands, and wherever WebGL2 is missing, HORN_FALLBACK stands in: the
// horn mark drawn large in a spectrum stroke.

const FRAG = `#version 300 es
precision highp float;

uniform vec2 uRes;
uniform float uTime;
uniform float uSpin;     // rotation about the horn's own axis
uniform vec2 uTilt;      // pointer tilt, radians: x leans the tip, y pitches it
uniform float uLine;     // 0 colour, 1 hairline
uniform float uPulse;    // seconds since the last click
uniform vec2 uCenter;    // where the horn sits, in screen units (height = 1)
uniform float uZoom;
uniform vec3 uPaper;     // the background colour

out vec4 outColor;

const float PI = 3.14159265;
const float TAU = 6.28318531;
const float RAD = 0.36;    // base radius; the horn runs y -1 .. 1
const float TWIST = 44.0;  // radians of groove phase from base to tip, about seven turns

mat3 R;       // local from world
float spin;

mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1, 0, 0, 0, c, s, 0, -s, c); }
mat3 rotZ(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0, -s, c, 0, 0, 0, 1); }

vec3 spectrum(float x) {
  return 0.5 + 0.5 * cos(TAU * (x + vec3(0.0, 0.33, 0.67)));
}

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return v;
}

/** Height along the horn, 0 at the base and 1 at the tip. */
float along(vec3 lp) { return clamp(lp.y * 0.5 + 0.5, 0.0, 1.0); }

float groovePhase(vec3 lp) {
  return 2.0 * (atan(lp.z, lp.x) + spin) - along(lp) * TWIST;
}

float horn(vec3 p) {
  vec3 lp = R * p;
  float t = along(lp);
  float r = RAD * pow(1.0 - t, 0.92) + 0.003;
  float ridge = 0.5 + 0.5 * cos(groovePhase(lp));
  float rr = r * (0.885 + 0.115 * sqrt(ridge));
  float d = length(lp.xz) - rr;
  return max(d, abs(lp.y) - 1.0);
}

vec3 normalAt(vec3 p) {
  const vec2 k = vec2(1, -1);
  const float e = 0.0012;
  return normalize(k.xyy * horn(p + k.xyy * e) + k.yyx * horn(p + k.yyx * e) +
                   k.yxy * horn(p + k.yxy * e) + k.xxx * horn(p + k.xxx * e));
}

/** A thin film of index 1.38 over a darker core: per-channel reflectance. */
vec3 thinFilm(float cosI, float nm) {
  float n = 1.38;
  float sinT = sqrt(max(0.0, 1.0 - cosI * cosI)) / n;
  float cosT = sqrt(max(0.0, 1.0 - sinT * sinT));
  vec3 phase = 4.0 * PI * n * nm * cosT / vec3(640.0, 535.0, 455.0);
  return 0.5 + 0.5 * cos(phase);
}

/** A dark studio: two soft boxes, a strip light, and a spectral horizon. */
vec3 studio(vec3 d) {
  vec3 c = vec3(0.015) + vec3(0.05) * smoothstep(-0.3, 1.0, d.y);
  c += vec3(1.6) * smoothstep(0.90, 0.985, dot(d, normalize(vec3(-0.55, 0.65, 0.5))));
  c += vec3(0.8) * smoothstep(0.88, 0.99, dot(d, normalize(vec3(0.7, 0.2, 0.6))));
  c += vec3(0.7) * smoothstep(0.06, 0.0, abs(d.x + 0.25)) * smoothstep(-0.1, 0.5, d.y);
  c += spectrum(atan(d.z, d.x) / TAU + uTime * 0.015) * 0.35 * smoothstep(0.3, 0.0, abs(d.y - 0.05));
  return c;
}

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  vec2 q = (uv - uCenter) / uZoom;

  spin = uSpin;
  // world from local: lean the tip up and to the right, then the pointer's share
  mat3 W = rotZ(-0.62 + uTilt.x) * rotX(0.42 + uTilt.y);
  R = transpose(W);

  vec3 ro = vec3(0.0, 0.0, 5.2);
  vec3 rd = normalize(vec3(q, -1.75));

  // Bounding sphere: most pixels never march.
  float b = dot(ro, rd);
  float c = dot(ro, ro) - 1.35 * 1.35;
  float h = b * b - c;

  bool hit = false;
  float t = 0.0, minD = 1e9, glow = 0.0;
  vec3 p = ro;
  if (h > 0.0) {
    t = -b - sqrt(h);
    float tFar = -b + sqrt(h);
    for (int i = 0; i < 110; i++) {
      p = ro + rd * t;
      float d = horn(p);
      minD = min(minD, d);
      glow += 0.018 / (1.0 + d * d * 900.0);
      if (d < 0.0004 * t) { hit = true; break; }
      t += d * 0.55;
      if (t > tFar) break;
    }
  }

  // ---- background ----------------------------------------------------------
  float vign = smoothstep(1.25, 0.2, length(uv * vec2(0.85, 1.0)));
  vec3 bg = vec3(0.008, 0.008, 0.012);
  float neb = fbm(q * 1.25 + vec2(uTime * 0.02, -uTime * 0.015));
  float near = smoothstep(1.6, 0.0, length(q));
  bg += spectrum(neb * 0.9 + q.x * 0.18 - uTime * 0.01) * 0.09 * near * neb;
  bg *= vign;

  // world-space size of one pixel at the horn's depth, for line widths
  float px = (5.2 / 1.75) / (uRes.y * uZoom);

  vec3 colour = bg;
  vec3 drawing = uPaper;
  float ink = 0.0;

  float pulse = uPulse * 0.85;

  if (hit) {
    vec3 n = normalAt(p);
    vec3 v = -rd;
    float cosI = clamp(dot(n, v), 0.0, 1.0);
    vec3 lp = R * p;
    float a = along(lp);
    float ph = groovePhase(lp);
    float ridge = 0.5 + 0.5 * cos(ph);

    float wave = exp(-pow((a - pulse) * 7.0, 2.0)) * step(0.0, uPulse) * step(uPulse, 2.4);
    float nm = 360.0 + 240.0 * sin(ph * 0.5 + a * 5.0 + uTime * 0.5) + 220.0 * a + 520.0 * wave;
    vec3 film = thinFilm(cosI, nm);

    vec3 r = reflect(rd, n);
    vec3 env = studio(r);
    float fres = 0.04 + 0.96 * pow(1.0 - cosI, 5.0);
    float ao = mix(0.45, 1.0, sqrt(ridge));

    float graze = pow(1.0 - cosI, 1.5);
    vec3 pearl = mix(vec3(0.82, 0.8, 0.86), film, 0.35 + 0.55 * graze);
    vec3 L = normalize(vec3(-0.5, 0.75, 0.6));
    float wrap = clamp((dot(n, L) + 0.35) / 1.35, 0.0, 1.0);
    vec3 body = pearl * (0.06 + 0.42 * wrap * wrap) * ao;
    vec3 spec = env * mix(pearl, vec3(1.0), 0.25) * mix(0.45, 1.3, fres) * mix(0.7, 1.0, ao);
    vec3 rim = spectrum(a * 1.3 + ph / TAU * 0.12 + uTime * 0.04) * pow(1.0 - cosI, 3.0) * 0.8;
    colour = body + spec + rim + film * wave * 0.8;

    // the base dissolves into the dark instead of showing a cut
    colour = mix(bg, colour, smoothstep(0.0, 0.16, a));

    // ---- hairline: the grooves and the silhouette, nothing else ----
    // derivative of the phase without atan's wrap: d(atan(z, x)) = (x dz - z dx) / (x² + z²)
    vec2 dx = vec2(dFdx(lp.x), dFdy(lp.x));
    vec2 dz = vec2(dFdx(lp.z), dFdy(lp.z));
    vec2 dy = vec2(dFdx(lp.y), dFdy(lp.y));
    vec2 dAng = (lp.x * dz - lp.z * dx) / max(dot(lp.xz, lp.xz), 1e-5);
    float w = length(2.0 * dAng - TWIST * 0.5 * dy) / TAU;
    float g = abs(fract(ph / TAU) - 0.5);
    float groove = 1.0 - smoothstep(0.0, max(w, 1e-4) * 1.3, g);
    float edge = 1.0 - smoothstep(0.0, 0.14, cosI);
    float fade = smoothstep(0.02, 0.12, a);
    ink = max(groove * 0.7, edge) * fade;
  } else {
    // a near miss is the silhouette: in colour a soft spectral edge, in line the stroke
    float edgeCov = (1.0 - smoothstep(0.0, 1.6 * px, minD)) * step(minD, 1.0);
    colour += spectrum(q.y * 0.5 + uTime * 0.04) * edgeCov * 0.35;
    ink = (1.0 - smoothstep(0.6 * px, 1.8 * px, minD)) * step(minD, 1.0);
  }

  colour += spectrum(q.y * 0.45 + q.x * 0.2 + uTime * 0.03) * glow * 0.16;
  colour = aces(colour * 1.35);
  colour = pow(colour, vec3(0.92));

  vec3 inkColour = mix(uPaper, vec3(0.93), 0.92);
  drawing = mix(uPaper, inkColour, ink);

  vec3 outC = mix(colour, drawing, uLine);
  // dither, so the dark gradients never band
  outC += (hash(gl_FragCoord.xy + fract(uTime)) - 0.5) / 255.0;
  outColor = vec4(outC, 1.0);
}
`;

export const HORN_SCRIPT = `<script>var FRAG = ${JSON.stringify(FRAG)};\n(function () {
  var art = document.querySelector("[data-horn]");
  var root = art && art.closest(".door");
  var view = root && root.querySelector(".door-field");
  var ctx = view && view.getContext("2d");
  if (!ctx) return;
  var glc = document.createElement("canvas");
  var gl = glc.getContext("webgl2", { antialias: false, alpha: false, depth: false, stencil: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
  if (!gl) return;
  function compile(type, text) {
    var s = gl.createShader(type);
    gl.shaderSource(s, text);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  var prog = gl.createProgram();
  try {
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, "#version 300 es\\nin vec2 p;\\nvoid main(){gl_Position=vec4(p,0.0,1.0);}"));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  } catch (err) { return; }
  var buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  var loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.useProgram(prog);
  var cache = {};
  function u(n) { if (!(n in cache)) cache[n] = gl.getUniformLocation(prog, n); return cache[n]; }
  gl.uniform3f(u("uPaper"), 0, 0, 0);
  gl.uniform1f(u("uLine"), 0);

  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  var FONT = 'ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace';
  var RAMP = " .\`-:;=+*ox%#&@";               // the horn, dark to bright
  var SS = 2;                                    // shader texels per character, each way
  var HA = [0.22, 0.42, 0.68, 1];                // horn opacity steps
  var LA = [0.16, 0.3, 0.5, 0.75, 1];            // opacity steps for what the light finds
  var SPEC = ["#ffc35c", "#ff7a70", "#ff8fc8", "#6dbbff", "#8be39a"];  // the horn's film, tip to far end
  var SPEC_PAPER = ["#d97a00", "#e5484d", "#d6409f", "#0b84e5", "#2b9a66"];  // the same, deep enough to read on white
  var TH = 0.27;                                 // brightness where the horn begins
  var DUST = ".:·'*+";
  // What is written in the dark, for the light to find: the kind of thing unicorn keeps for you.
  var HIDDEN = ["FIT2004 Assignment 2 · due Sat 23:55", "Claude read your upcoming deadlines", "3 new posts in Ed since yesterday",
    "memory: prefers short answers", "A2 marks are out · 74%", "Quiz 9 covers weeks 8 and 9 only",
    "your agents remember, so you don't have to", "Lab 10 exercises · due tomorrow", "nothing gets lost in the dark",
    "you found the light", "every call your agents made, kept"].join("     ·     ");
  // and, across the top, the name in letters made of itself
  var WORD = "unicorn";
  var LETTERS = {
    u: ["#...#", "#...#", "#...#", "#...#", ".###."], n: ["#...#", "##..#", "#.#.#", "#..##", "#...#"],
    i: ["#####", "..#..", "..#..", "..#..", "#####"], c: [".####", "#....", "#....", "#....", ".####"],
    o: [".###.", "#...#", "#...#", "#...#", ".###."], r: ["####.", "#...#", "####.", "#..#.", "#...#"]
  };

  function spring(x, k, c) { return { x: x, v: 0, t: x, step: function (dt) {
    var a = -k * (this.x - this.t) - c * this.v; this.v += a * dt; this.x += this.v * dt;
    var m = Math.abs(this.v) > 1e-4 || Math.abs(this.x - this.t) > 1e-4; if (!m) this.x = this.t; return m; } }; }
  function hash(i) { var x = Math.sin(i * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); }
  var tiltX = spring(0, 100, 18), tiltY = spring(0, 100, 18);
  var spin = 0.6, spinV = 0, pulse = -1, time = 0, drag = null, first = true, flare = 0;
  var dpr = 1, fs = 12, lh = 14, cw = 7, cols = 1, rows = 1, W = 1, H = 1;
  var hc = 1, hr = 1, gw = 1, gh = 1, px = new Uint8Array(4);
  var lum, sign;                                 // horn brightness per cell; the big word's cells
  var hornLayer = document.createElement("canvas"), hctx = hornLayer.getContext("2d");
  var litLayer = document.createElement("canvas"), lctx = litLayer.getContext("2d");
  var dotBuf = [], hornBuf = [], litBuf = [];
  var ptr = { x: -1e4, y: -1e4, on: false }, tip = { x: -1, y: -1 }, beam = { a: 0.4, on: 0 };

  function layout() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    view.width = Math.round(W * dpr); view.height = Math.round(H * dpr);
    hornLayer.width = litLayer.width = view.width; hornLayer.height = litLayer.height = view.height;
    fs = W < 700 ? 10 : 12;
    lh = Math.round(fs * 1.25);
    ctx.font = fs + "px " + FONT;
    cw = ctx.measureText("M").width || fs * 0.6;
    cols = Math.ceil(W / cw); rows = Math.ceil(H / lh);
    lum = new Float32Array(cols * rows); sign = new Uint8Array(cols * rows);
    dotBuf = new Array(cols);
    hornBuf = HA.map(function () { return new Array(cols); });
    litBuf = LA.map(function () { return new Array(cols); });
    // the word: each letter pixel is sx columns by sy rows, low under the form, where the light
    // falls most often (on a phone, across the top)
    var wide = W > 900, form = root.querySelector(".door-form"), fr = form ? form.getBoundingClientRect() : null;
    var span = wide && fr ? fr.width / cw : cols;
    var px5 = WORD.length * 6 - 1, sx = Math.max(1, Math.min(2, Math.floor(span * 0.98 / px5))), sy = 2;
    var mid = wide && fr ? (fr.left + fr.width / 2) / cw : cols / 2;
    var x0 = Math.floor(mid - px5 * sx / 2), y0 = wide ? rows - 5 * sy - 4 : 2;
    for (var li = 0; li < WORD.length; li++) {
      var g = LETTERS[WORD.charAt(li)];
      for (var gy = 0; gy < 5; gy++) for (var gx = 0; gx < 5; gx++) if (g[gy].charAt(gx) === "#")
        for (var yy = 0; yy < sy; yy++) for (var xx = 0; xx < sx; xx++) {
          var cx = x0 + (li * 6 + gx) * sx + xx, cy = y0 + gy * sy + yy;
          if (cx >= 0 && cx < cols && cy < rows) sign[cy * cols + cx] = 1;
        }
    }
    // keep the word's block clear of everything else, so it reads
    for (var by = y0 - 1; by <= y0 + 5 * sy; by++) for (var bx = x0 - 2; bx <= x0 + px5 * sx + 1; bx++)
      if (by >= 0 && by < rows && bx >= 0 && bx < cols && !sign[by * cols + bx]) sign[by * cols + bx] = 2;
    // the horn's own canvas covers the art column; a cell is taller than wide, so the texture is too
    var r = art.getBoundingClientRect();
    hc = Math.max(1, Math.ceil(r.width / cw)); hr = Math.max(1, Math.ceil(Math.min(r.height, H) / lh));
    gw = hc * SS; gh = Math.round(hr * (lh / cw) * SS);
    glc.width = gw; glc.height = gh; gl.viewport(0, 0, gw, gh);
    px = new Uint8Array(gw * gh * 4);
    gl.uniform2f(u("uRes"), gw, gh);
    var aspect = r.width / Math.min(r.height, H);
    gl.uniform2f(u("uCenter"), 0.035 * Math.min(1, aspect), 0.06);
    gl.uniform1f(u("uZoom"), Math.min(1.2, aspect * 1.45));
  }

  // The light never writes over words: what it finds fades out around every block of text.
  function shelters() {
    var out = [], els = root.querySelectorAll(".door-form .inner, .door-foot");
    for (var i = 0; i < els.length; i++) { var r = els[i].getBoundingClientRect(); if (r.width) out.push(r); }
    return out;
  }
  function shelter(x, y, list) {
    var f = 1;
    for (var i = 0; i < list.length; i++) {
      var r = list[i], dx = Math.max(r.left - x, 0, x - r.right), dy = Math.max(r.top - y, 0, y - r.bottom);
      f = Math.min(f, Math.max(0, Math.min(1, (Math.sqrt(dx * dx + dy * dy) - 10) / 60)));
    }
    return f;
  }

  function readHorn() {
    var r = art.getBoundingClientRect();
    var c0 = Math.round(r.left / cw), r0 = Math.round(r.top / lh);
    gl.readPixels(0, 0, gw, gh, gl.RGBA, gl.UNSIGNED_BYTE, px);
    lum.fill(0);
    for (var y = 0; y < hr; y++) {
      var gy = y + r0; if (gy < 0 || gy >= rows) continue;
      var y0 = gh - 1 - Math.floor((y * lh / cw) * SS);
      for (var x = 0; x < hc; x++) {
        var gx = x + c0; if (gx < 0 || gx >= cols) continue;
        var sum = 0;
        for (var j = 0; j < SS; j++) {
          var yy = Math.max(0, Math.min(gh - 1, y0 - j));
          for (var k = 0; k < SS; k++) { var o = (yy * gw + x * SS + k) * 4; sum += 0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2]; }
        }
        lum[gy * cols + gx] = Math.min(1, Math.pow(sum / (SS * SS * 255), 0.6) * 1.3);
      }
    }
    // the tip: the horn cell farthest from the middle of its base
    var minR = rows, maxR = -1, n = lum.length, t1;
    for (t1 = 0; t1 < n; t1++) if (lum[t1] >= TH) { var rr = (t1 / cols) | 0; if (rr < minR) minR = rr; if (rr > maxR) maxR = rr; }
    if (maxR < 0) return;
    var cut = maxR - Math.max(1, (maxR - minR) * 0.15), bx = 0, by = 0, bn = 0;
    for (t1 = 0; t1 < n; t1++) if (lum[t1] >= TH && ((t1 / cols) | 0) >= cut) { bx += t1 % cols; by += (t1 / cols) | 0; bn++; }
    bx /= bn; by /= bn;
    var far = -1, fx = 0, fy = 0;
    for (t1 = 0; t1 < n; t1++) if (lum[t1] >= TH) {
      var tx = t1 % cols, ty = (t1 / cols) | 0, d2 = (tx - bx) * (tx - bx) * cw * cw + (ty - by) * (ty - by) * lh * lh;
      if (d2 > far) { far = d2; fx = tx; fy = ty; }
    }
    var k2 = tip.x < 0 ? 1 : 0.35;
    tip.x += ((fx + 0.5) * cw - tip.x) * k2; tip.y += ((fy + 0.5) * lh - tip.y) * k2;
  }

  function aim(dt) {
    // the light follows the pointer; with none it sweeps slowly, like a lighthouse
    var want = ptr.on ? Math.atan2(ptr.y - tip.y, ptr.x - tip.x) : 0.25 + Math.sin(time * 0.33) * 0.9;
    var da = Math.atan2(Math.sin(want - beam.a), Math.cos(want - beam.a));
    beam.a += da * Math.min(1, dt * (ptr.on ? 10 : 2));
    beam.on += ((tip.x >= 0 && time > 0.5 ? 1 : 0) - beam.on) * Math.min(1, dt * 1.6);
    flare *= Math.exp(-dt * 2.5);
  }

  function paint() {
    var dark = darkQuery.matches, ink = dark ? "#fafafa" : "#0a0a0a";
    var list = shelters(), r = art.getBoundingClientRect();
    var tick = Math.floor(time * 4);
    var half = 0.17 + flare * 0.12, COS_IN = Math.cos(half), COS_OUT = Math.cos(half + 0.11);
    var bdx = Math.cos(beam.a), bdy = Math.sin(beam.a), REACH = Math.hypot(W, H), on = beam.on;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, view.width, view.height);
    hctx.setTransform(1, 0, 0, 1, 0, 0); hctx.globalCompositeOperation = "source-over"; hctx.clearRect(0, 0, hornLayer.width, hornLayer.height);
    lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.globalCompositeOperation = "source-over"; lctx.clearRect(0, 0, litLayer.width, litLayer.height);
    [ctx, hctx, lctx].forEach(function (c) { c.setTransform(dpr, 0, 0, dpr, 0, 0); c.font = fs + "px " + FONT; c.textBaseline = "top"; c.fillStyle = ink; });
    var dotA = dark ? 0.12 : 0.09;
    for (var y = 0; y < rows; y++) {
      var b, x;
      dotBuf.fill(" ");
      for (b = 0; b < HA.length; b++) hornBuf[b].fill(" ");
      for (b = 0; b < LA.length; b++) litBuf[b].fill(" ");
      var anyD = false, anyH = false, anyL = false, py = (y + 0.5) * lh;
      var hiddenRow = y % 3 === 1, hOff = (y * 41) % HIDDEN.length;
      for (x = 0; x < cols; x++) {
        var i = y * cols + x, l = lum[i];
        if (l >= TH) {
          var lv = (l - TH) / (1 - TH), hb = Math.min(HA.length - 1, 1 + Math.floor(lv * (HA.length - 1)));
          hornBuf[hb][x] = RAMP.charAt(Math.min(RAMP.length - 1, 1 + Math.floor(lv * (RAMP.length - 1))));
          anyH = true;
          continue;
        }
        var pxx = (x + 0.5) * cw, near = 1 - Math.min(1, l / TH);
        // how much of the light reaches this cell
        var I = 0;
        if (on > 0.01) {
          var vx = pxx - tip.x, vy = py - tip.y, vd = Math.sqrt(vx * vx + vy * vy) + 1e-3, ca = (vx * bdx + vy * bdy) / vd;
          if (ca > COS_OUT) {
            I = Math.min(1, (ca - COS_OUT) / (COS_IN - COS_OUT));
            I = I * I * (3 - 2 * I) * Math.min(1, vd / 40) * Math.pow(Math.max(0, 1 - vd / REACH), 0.5) * on;
          }
        }
        var sh = (I > 0.02 || (x % 4 === 0 && y % 2 === 0)) ? shelter(pxx, py, list) * near : 0;
        if (I > 0.02 && sh > 0.03) {
          var ch = " ", a = I * sh;
          if (sign[i] === 1) { ch = WORD.charAt((x + y * 3) % WORD.length); a = Math.min(1, a * 1.25); }
          else if (sign[i] === 2) ch = " ";
          else if (hiddenRow) ch = HIDDEN.charAt((x + hOff) % HIDDEN.length);
          if (ch === " " && !sign[i] && hash(i * 1.37 + tick) < 0.06 + 0.1 * I) { ch = DUST.charAt(Math.floor(hash(i + tick) * DUST.length)); a *= 0.6; }
          if (ch !== " " && a > 0.08) {
            var lb = 0; while (lb < LA.length - 1 && LA[lb + 1] <= a) lb++;
            litBuf[lb][x] = ch; anyL = true; continue;
          }
        }
        // in the dark: a faint grid of points, so the page reads as a surface waiting to be lit
        if (x % 4 === 0 && y % 2 === 0 && sh > 0.2) { dotBuf[x] = "·"; anyD = true; }
      }
      if (anyD) { ctx.globalAlpha = dotA; ctx.fillText(dotBuf.join(""), 0, y * lh); }
      if (anyH) for (b = 0; b < HA.length; b++) { hctx.globalAlpha = HA[b]; hctx.fillText(hornBuf[b].join(""), 0, y * lh); }
      if (anyL) for (b = 0; b < LA.length; b++) { lctx.globalAlpha = LA[b]; lctx.fillText(litBuf[b].join(""), 0, y * lh); }
    }
    if (on > 0.01 && tip.x >= 0) {
      var grad = function (c, reach, spec) { spec = spec || SPEC; var g = c.createLinearGradient(tip.x, tip.y, tip.x + bdx * reach, tip.y + bdy * reach); spec.forEach(function (s, k) { g.addColorStop(k / (spec.length - 1), s); }); return g; };
      // what the light finds takes the horn's colours along its length
      lctx.globalCompositeOperation = "source-atop"; lctx.globalAlpha = 1;
      lctx.fillStyle = grad(lctx, REACH * 0.7, dark ? SPEC : SPEC_PAPER); lctx.fillRect(0, 0, W, H);
      // the cone itself: two soft fills, wide and narrow, so its edge is soft
      ctx.save();
      ctx.fillStyle = grad(ctx, REACH * 0.8);
      [[half + 0.12, dark ? 0.05 : 0.04], [half, dark ? 0.06 : 0.05]].forEach(function (cone) {
        ctx.globalAlpha = cone[1] * on;
        ctx.beginPath(); ctx.moveTo(tip.x, tip.y);
        ctx.arc(tip.x, tip.y, REACH, beam.a - cone[0], beam.a + cone[0]); ctx.closePath(); ctx.fill();
      });
      ctx.restore();
    }
    // the horn's glyphs take its own colour: lifted on the night, deepened on paper
    hctx.globalAlpha = dark ? 0.85 : 0.62;
    hctx.globalCompositeOperation = "source-atop";
    hctx.filter = dark ? "brightness(2.1) saturate(1.3)" : "brightness(1.25) saturate(2.4)";
    var c0 = Math.round(r.left / cw), r0 = Math.round(r.top / lh);
    hctx.drawImage(glc, 0, 0, gw, gh, c0 * cw, r0 * lh, hc * cw, gh / SS * cw);
    hctx.filter = "none";
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(litLayer, 0, 0);
    ctx.drawImage(hornLayer, 0, 0);
    if (on > 0.01 && tip.x >= 0) {
      // the tip itself glows, breathing
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var br = 0.75 + 0.25 * Math.sin(time * 2.4) + flare;
      var glow = ctx.createRadialGradient(tip.x, tip.y, 0, tip.x, tip.y, 34);
      glow.addColorStop(0, dark ? "rgba(255,255,255,0.95)" : "rgba(255,214,140,0.95)");
      glow.addColorStop(0.35, dark ? "rgba(255,214,150,0.45)" : "rgba(255,140,110,0.35)");
      glow.addColorStop(1, "rgba(255,160,120,0)");
      ctx.globalAlpha = Math.min(1, on * br);
      ctx.fillStyle = glow; ctx.fillRect(tip.x - 40, tip.y - 40, 80, 80);
      ctx.globalAlpha = 1;
    }
  }

  var raf = 0, last = 0;
  function frame(now) {
    raf = 0;
    var dt = last ? Math.min((now - last) / 1000, 1 / 20) : 1 / 60;
    last = now;
    if (!reduced) time += dt;
    var moving = tiltX.step(dt); moving = tiltY.step(dt) || moving;
    if (!drag) { spinV *= Math.exp(-dt * 2.2); if (Math.abs(spinV) < 1e-3) spinV = 0; }
    spin += (reduced ? 0 : 0.3 * dt) + spinV * dt;
    if (pulse >= 0) { pulse += dt; if (pulse > 2.6) pulse = -1; }
    gl.uniform1f(u("uTime"), time);
    gl.uniform1f(u("uSpin"), spin);
    gl.uniform2f(u("uTilt"), tiltX.x, tiltY.x);
    gl.uniform1f(u("uPulse"), pulse);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    readHorn();
    aim(reduced ? 1 : dt);
    paint();
    if (first) { first = false; root.classList.add("is-live"); }
    if (!reduced || moving || spinV !== 0 || pulse >= 0 || flare > 0.01) schedule();
  }
  function schedule() { if (!raf && !document.hidden) raf = requestAnimationFrame(frame); }
  function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; last = 0; }
  document.addEventListener("visibilitychange", function () { if (document.hidden) stop(); else schedule(); });
  var resizeTimer = 0;
  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", function () { clearTimeout(resizeTimer); resizeTimer = setTimeout(function () { layout(); schedule(); }, 80); });
  darkQuery.addEventListener("change", schedule);
  layout();
  if (reduced) { time = 1; beam.on = 1; }

  window.addEventListener("pointermove", function (e) {
    if (e.pointerType === "mouse" || drag) { ptr.x = e.clientX; ptr.y = e.clientY; ptr.on = true; }
    var r = art.getBoundingClientRect();
    var nx = ((e.clientX - r.left) / r.width) * 2 - 1, ny = ((e.clientY - r.top) / r.height) * 2 - 1;
    if (drag && e.pointerId === drag.id) {
      var now = performance.now(), dx = e.clientX - drag.x, dts = Math.max(1, now - drag.t) / 1000;
      spinV = spinV * 0.4 + ((dx / r.width) * 9 / dts) * 0.6; spin += (dx / r.width) * 9;
      drag.x = e.clientX; drag.t = now;
    }
    tiltX.t = -Math.max(-1.4, Math.min(1.4, nx)) * 0.32;
    tiltY.t = Math.max(-1.2, Math.min(1.2, ny)) * 0.22;
    schedule();
  }, { passive: true });
  function away() { ptr.on = false; schedule(); }
  document.documentElement.addEventListener("mouseleave", away);
  window.addEventListener("blur", away);
  art.addEventListener("pointerdown", function (e) {
    if (e.target.closest("a,button,input")) return;
    drag = { x: e.clientX, t: performance.now(), id: e.pointerId }; pulse = 0; flare = 1;
    ptr.x = e.clientX; ptr.y = e.clientY; ptr.on = true;
    schedule();
  });
  window.addEventListener("pointerup", function (e) { drag = null; if (e.pointerType !== "mouse") ptr.on = false; });
  window.addEventListener("pointercancel", function () { drag = null; });
  glc.addEventListener("webglcontextlost", function (e) { e.preventDefault(); root.classList.remove("is-live"); stop(); });
  schedule();
})();</script>`;

export const HORN_FALLBACK = `<svg class="horn-mark" viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <defs>
    <linearGradient id="horn-ink" x1="6" y1="22" x2="18" y2="2" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#ff7a70"/><stop offset=".25" stop-color="#ffc35c"/><stop offset=".5" stop-color="#8be39a"/><stop offset=".75" stop-color="#6dbbff"/><stop offset="1" stop-color="#b896ff"/>
    </linearGradient>
    <filter id="horn-glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation=".8"/></filter>
  </defs>
  <g stroke="url(#horn-ink)" stroke-width=".55" filter="url(#horn-glow)" opacity=".7"><path d="M12 2.5 17.5 20a5.5 2 0 0 1-11 0Z"/><path d="M8.4 14.4q3.6 1.9 7.4-.6M10.1 9q2.2 1.2 4.3-.4"/></g>
  <g stroke="url(#horn-ink)" stroke-width=".32"><path class="draw" pathLength="1" d="M12 2.5 17.5 20a5.5 2 0 0 1-11 0Z"/><path class="draw" pathLength="1" d="M8.4 14.4q3.6 1.9 7.4-.6M10.1 9q2.2 1.2 4.3-.4"/></g>
</svg>`;
