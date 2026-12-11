// Builds the 3D city around one ride from the preprocessed data (window.TORONTO):
// City of Toronto 3D massing, street trees and cycling network + OpenStreetMap streets/water/parks.
// Two looks: 'city' (realistic daylight, default) and 'neon' (the original synthwave style).
import * as THREE from 'three';
import { decode16 } from './routegen.js';

export const D = window.TORONTO;
// road lines are [class (+8 if one-way carriageway), x, z, ...]; split the flag off once
for (const r of D.roads) { r.ow = r[0] >= 8 ? 1 : 0; r[0] &= 7; }
export const THEME = (() => { try { return JSON.parse(localStorage.getItem('tsim.settings') || '{}').look || 'city'; } catch (e) { return 'city'; } })();
export const NEON = THEME === 'neon';
export const FOG = new THREE.Color(NEON ? 0x060b1c : 0xbfd0de);
const SUN = new THREE.Vector3(-0.62, 0.52, 0.58).normalize(); // late afternoon, from the south-west

// Shared uniforms every city shader reads (updated per frame by the game)
export const U = {
  uTime: { value: 0 },
  uPlayer: { value: new THREE.Vector3() },
  uWave: { value: 0 },
  uFogColor: { value: FOG },
  uFogNear: { value: NEON ? 250 : 320 },
  uFogFar: { value: NEON ? 1700 : 2600 },
  uSun: { value: SUN },
  uSunCol: { value: new THREE.Color(1.0, 0.93, 0.82) },
  uAmb: { value: new THREE.Color(0.50, 0.55, 0.62) },
  uSkyTop: { value: new THREE.Color(0.30, 0.52, 0.82) },
  uSkyHor: { value: new THREE.Color(0.80, 0.86, 0.92) },
};

const FOG_GLSL = `
  uniform vec3 uFogColor; uniform float uFogNear, uFogFar;
  uniform vec3 uPlayer; uniform float uWave, uTime;
  uniform vec3 uSun, uSunCol, uAmb, uSkyTop, uSkyHor;
  vec3 applyFog(vec3 c, vec3 wp) { float d = length(wp - cameraPosition); return mix(c, uFogColor, smoothstep(uFogNear, uFogFar, d)); }
  float scanRing(vec3 wp) { float d = length(wp.xz - uPlayer.xz); return (1.0 - smoothstep(0.0, 7.0, abs(d - uWave))) * (1.0 - smoothstep(250.0, 900.0, d)); }
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
`;
const VS = (attrs, vary, body = '') => `${attrs} varying vec3 vW; ${vary}
  void main(){ ${body} vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

// ---------------- Route (arc-length parameterised polyline) ----------------
export class Route {
  constructor(flat) {
    const n = flat.length / 2;
    this.x = new Float32Array(n); this.z = new Float32Array(n); this.s = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      this.x[i] = flat[2 * i]; this.z[i] = flat[2 * i + 1];
      if (i) this.s[i] = this.s[i - 1] + Math.hypot(this.x[i] - this.x[i - 1], this.z[i] - this.z[i - 1]);
    }
    this.len = this.s[n - 1]; this.n = n;
  }
  idx(s) { let lo = 0, hi = this.n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (this.s[m] <= s) lo = m; else hi = m; } return lo; }
  pos(s, out = { x: 0, z: 0 }) {
    s = Math.max(0, Math.min(this.len, s)); const i = this.idx(s), j = Math.min(i + 1, this.n - 1);
    const t = (s - this.s[i]) / Math.max(1e-6, this.s[j] - this.s[i]);
    out.x = this.x[i] + (this.x[j] - this.x[i]) * t; out.z = this.z[i] + (this.z[j] - this.z[i]) * t; return out;
  }
  dir(s, out = { x: 0, z: 0 }) {
    const a = this.pos(s - 6), b = this.pos(s + 6); const L = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    out.x = (b.x - a.x) / L; out.z = (b.z - a.z) / L; return out;
  }
  at(s, side = 0, y = 0, v = new THREE.Vector3()) {
    const p = this.pos(s), d = this.dir(s); return v.set(p.x - d.z * side, y, p.z + d.x * side);
  }
  lane(s) { // how far right of the street centreline the rider is at arc length s
    if (!this.side) return 2;
    const i = this.idx(Math.max(0, Math.min(this.len, s))), j = Math.min(i + 1, this.n - 1), t = (s - this.s[i]) / Math.max(1e-6, this.s[j] - this.s[i]);
    return this.side[i] + (this.side[j] - this.side[i]) * Math.max(0, Math.min(1, t));
  }
  closest(x, z) { // nearest arc length + distance for a world point (coarse)
    let bs = 0, bd = Infinity;
    for (let i = 0; i < this.n; i += 2) { const d = (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2; if (d < bd) { bd = d; bs = this.s[i]; } }
    return [bs, Math.sqrt(bd)];
  }
}

// ---------------- Which street is the route on? -> ride at the curb, or in the painted bike lane ----------------
export const ROAD_W = { 3: 14, 2: 11, 1: 8, 4: 3.6, 0: 5, 5: 2.2 };
export function computeLanes(route) {
  const hash = new Map(), C = 20;
  const add = (kind, cls, r) => { for (let k = 3; k < r.length; k += 2) {
    const a = [r[k - 2] / 2, r[k - 1] / 2], b = [r[k] / 2, r[k + 1] / 2];
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / C) + 1;
    for (let i = 0; i <= n; i++) { const key = `${Math.floor((a[0] + (b[0] - a[0]) * i / n) / C)},${Math.floor((a[1] + (b[1] - a[1]) * i / n) / C)}`; if (!hash.has(key)) hash.set(key, []); hash.get(key).push([kind, cls, a, b]); }
  } };
  for (const r of D.roads) if (r[0] !== 5) add('road', r[0], r);
  for (const r of D.bike) if (r[0] === 2 || r[0] === 3) add('bike', r[0], r);
  const raw = new Float32Array(route.n), d = {};
  for (let i = 0; i < route.n; i++) {
    const x = route.x[i], z = route.z[i]; route.dir(route.s[i], d);
    let best = null, bd = 7, bike = false;
    for (let gx = -1; gx <= 1; gx++) for (let gz = -1; gz <= 1; gz++) for (const [kind, cls, a, b] of hash.get(`${Math.floor(x / C) + gx},${Math.floor(z / C) + gz}`) || []) {
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; if (Math.abs(((b[0] - a[0]) * d.x + (b[1] - a[1]) * d.z) / L) < 0.75) continue;
      const dd = segD(x, z, a, b);
      if (kind === 'bike') { if (dd < 9) bike = true; } else if (dd < bd) { bd = dd; best = cls; }
    }
    const w = ROAD_W[best ?? 4] ?? 6;
    raw[i] = best == null || best === 4 || best === 0 ? 0.9 : bike ? Math.min(w / 2 - 1.4, 4.2) : Math.max(1.6, w / 2 - (best >= 2 ? 1.45 : 1.7)); // middle of the curb lane, clear of the lane line
  }
  // through right turns the curb side is the inside of the corner: ease toward the lane centre so we don't clip it
  const a = {}, b = {};
  for (let i = 0; i < route.n; i++) {
    route.dir(route.s[i] - 10, a); route.dir(route.s[i] + 10, b);
    const turn = a.x * b.z - a.z * b.x;                 // > 0: turning right (x east, z south)
    if (turn > 0.08) raw[i] = Math.max(0.6, raw[i] * (1 - Math.min(0.85, turn * 1.4)));
  }
  const side = new Float32Array(route.n), K = 6; // smooth over ~80 m so lane changes are gentle
  for (let i = 0; i < route.n; i++) { let sum = 0, n = 0; for (let j = Math.max(0, i - K); j <= Math.min(route.n - 1, i + K); j++) { sum += raw[j]; n++; } side[i] = sum / n; }
  route.side = side;
}

// ---------------- Distance-to-route field (25 m cells, chamfer transform) ----------------
let FIELD = null;
export function prepare(route) {
  const [minX, minZ, maxX, maxZ] = D.bounds, C = 25;
  const w = Math.ceil((maxX - minX) / C) + 1, h = Math.ceil((maxZ - minZ) / C) + 1, f = new Float32Array(w * h).fill(1e9);
  for (let i = 0; i < route.n; i++) { const gx = Math.floor((route.x[i] - minX) / C), gz = Math.floor((route.z[i] - minZ) / C); if (gx >= 0 && gz >= 0 && gx < w && gz < h) f[gz * w + gx] = 0; }
  const D1 = C, D2 = C * Math.SQRT2;
  for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) { const i = z * w + x; let v = f[i];
    if (x > 0) v = Math.min(v, f[i - 1] + D1); if (z > 0) { v = Math.min(v, f[i - w] + D1); if (x > 0) v = Math.min(v, f[i - w - 1] + D2); if (x < w - 1) v = Math.min(v, f[i - w + 1] + D2); } f[i] = v; }
  for (let z = h - 1; z >= 0; z--) for (let x = w - 1; x >= 0; x--) { const i = z * w + x; let v = f[i];
    if (x < w - 1) v = Math.min(v, f[i + 1] + D1); if (z < h - 1) { v = Math.min(v, f[i + w] + D1); if (x < w - 1) v = Math.min(v, f[i + w + 1] + D2); if (x > 0) v = Math.min(v, f[i + w - 1] + D2); } f[i] = v; }
  const lane = new Map(), v = new THREE.Vector3(); // rider-lane points hashed in 20 m cells, for clearance tests
  for (let s = 0; s <= route.len; s += 3) {
    route.at(s, route.lane(s), 0, v); const k = `${Math.floor(v.x / 20)},${Math.floor(v.z / 20)}`;
    if (!lane.has(k)) lane.set(k, []); lane.get(k).push(v.x, v.z);
  }
  FIELD = { w, h, f, minX, minZ, C, lane };
}
export function routeDist(x, z) {
  const F = FIELD, gx = Math.floor((x - F.minX) / F.C), gz = Math.floor((z - F.minZ) / F.C);
  if (gx < 0 || gz < 0 || gx >= F.w || gz >= F.h) return 1e9; return F.f[gz * F.w + gx];
}
function lanePointsIn(x0, z0, x1, z1) {
  const out = [];
  for (let gx = Math.floor(x0 / 20); gx <= Math.floor(x1 / 20); gx++) for (let gz = Math.floor(z0 / 20); gz <= Math.floor(z1 / 20); gz++) { const a = FIELD.lane.get(`${gx},${gz}`); if (a) out.push(a); }
  return out;
}
const inPoly = (x, z, pts) => { let c = false; for (let a = 0, j = pts.length - 1; a < pts.length; j = a++) { const [xi, zi] = pts[a], [xj, zj] = pts[j]; if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c; } return c; };
const segD = (px, pz, a, b) => { const dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1e-9; const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / L2)); return Math.hypot(px - a[0] - t * dx, pz - a[1] - t * dz); };

function simplifyRing(pts, tol) { // Douglas-Peucker on a closed ring, anchored at the two farthest-apart points
  const n = pts.length; if (n <= 4) return pts;
  let far = 0, fd = 0; for (let i = 1; i < n; i++) { const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2; if (d > fd) { fd = d; far = i; } }
  const keep = new Uint8Array(n); keep[0] = keep[far] = 1;
  const rec = (a, b) => { // indices along the ring from a to b
    let md = 0, mi = -1; const A = pts[a], B = pts[b % n];
    for (let i = a + 1; i < b; i++) { const d = segD(pts[i % n][0], pts[i % n][1], A, B); if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi % n] = 1; rec(a, mi); rec(mi, b); }
  };
  rec(0, far); rec(far, n);
  return pts.filter((_, i) => keep[i]);
}

// meshes are split into 300 m tiles so the GPU only draws what the camera can see
function tiled(buildFn, items, keyOf) {
  const tiles = new Map();
  for (const it of items) { const k = keyOf(it); if (!tiles.has(k)) tiles.set(k, []); tiles.get(k).push(it); }
  const g = new THREE.Group();
  for (const list of tiles.values()) { const m = buildFn(list); if (m) { m.geometry.computeBoundingSphere(); g.add(m); } }
  return g;
}
const tileKey = (x, z) => `${Math.floor(x / 300)},${Math.floor(z / 300)}`;

// ---------------- Ground: land / water / parks from the mask raster ----------------
export function makeGround() {
  const { w, h, res, rle } = D.grid; const px = new Uint8Array(w * h * 4); let i = 0;
  for (let k = 0; k < rle.length; k += 2) {
    const v = rle[k], n = rle[k + 1];
    for (let j = 0; j < n; j++, i++) { const o = i * 4; px[o] = v === 1 ? 255 : 0; px[o + 1] = v === 2 ? 255 : 0; px[o + 2] = v === 3 ? 255 : 0; px[o + 3] = 255; }
  }
  const tex = new THREE.DataTexture(px, w, h, THREE.RGBAFormat);
  tex.magFilter = tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false; tex.needsUpdate = true;
  const [minX, minZ] = D.bounds, sx = w * res, sz = h * res, pad = 6000;
  const geo = new THREE.PlaneGeometry(sx + pad * 2, sz + pad * 2, 1, 1); geo.rotateX(-Math.PI / 2);
  const body = NEON ? `
        vec3 col = mix(vec3(0.045, 0.05, 0.08), vec3(0.025, 0.085, 0.065), park);
        vec2 g = abs(fract(vW.xz / 25.0) - 0.5);
        float gl = smoothstep(0.46, 0.5, max(g.x, g.y)) * (1.0 - smoothstep(80.0, 500.0, dc));
        col += gl * vec3(0.0, 0.35, 0.5) * 0.22;
        float wv = sin(vW.x * 0.045 + uTime * 0.7 + sin(vW.z * 0.02)) * sin(vW.z * 0.06 - uTime * 0.5);
        vec3 wc = vec3(0.008, 0.02, 0.055) + vec3(0.0, 0.12, 0.22) * smoothstep(0.82, 1.0, wv) * (1.0 - smoothstep(100.0, 900.0, dc));
        col = mix(col, wc, smoothstep(0.35, 0.65, water));
        col += shore * vec3(0.15, 0.75, 1.0) * 0.9;
        col += scanRing(vW) * vec3(0.15, 0.6, 0.9) * 0.55;` : `
        float n1 = vnoise(vW.xz * 0.08), n2 = vnoise(vW.xz * 0.6);
        vec3 land = vec3(0.50, 0.50, 0.48) * (0.9 + 0.12 * n1 + 0.05 * n2);
        vec3 grass = mix(vec3(0.26, 0.40, 0.17), vec3(0.36, 0.50, 0.22), n1) * (0.9 + 0.15 * n2);
        vec3 col = mix(land, grass, smoothstep(0.3, 0.7, park));
        col *= uAmb + uSunCol * uSun.y;
        vec3 V = normalize(cameraPosition - vW);
        float fres = pow(1.0 - max(V.y, 0.0), 4.0);
        float wv = vnoise(vW.xz * 0.05 + vec2(uTime * 0.05, uTime * 0.03)) + 0.5 * vnoise(vW.xz * 0.21 - uTime * 0.1);
        vec3 wc = mix(vec3(0.10, 0.25, 0.36), uSkyHor * 0.85, 0.25 + 0.6 * fres) * (0.92 + 0.12 * wv);
        vec3 R = reflect(-V, normalize(vec3(0.0, 1.0, 0.0) + vec3(wv - 0.75, 0.0, vnoise(vW.zx * 0.13 + uTime * 0.07) - 0.5) * 0.12));
        wc += uSunCol * pow(max(dot(R, uSun), 0.0), 60.0) * 1.2;
        col = mix(col, wc, smoothstep(0.35, 0.65, water));
        col = mix(col, vec3(0.72, 0.69, 0.62) * (uAmb + uSunCol * uSun.y), shore * 0.8);`;
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U, uMask: { value: tex }, uMin: { value: new THREE.Vector2(minX, minZ) }, uSize: { value: new THREE.Vector2(sx, sz) } },
    vertexShader: VS('', ''),
    fragmentShader: `${FOG_GLSL}
      uniform sampler2D uMask; uniform vec2 uMin, uSize; varying vec3 vW;
      void main(){
        vec2 uv = (vW.xz - uMin) / uSize;
        vec4 m = texture2D(uMask, clamp(uv, 0.0, 1.0));
        float outside = step(1.0, max(abs(uv.x - 0.5), abs(uv.y - 0.5)) * 2.0);
        float water = mix(m.r, uv.y > 1.0 ? 1.0 : 0.0, outside), park = m.g * (1.0 - outside), shore = m.b * (1.0 - outside);
        float dc = length(vW - cameraPosition);
        ${body}
        gl_FragColor = vec4(applyFog(col, vW), 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(minX + sx / 2, 0, minZ + sz / 2); mesh.renderOrder = -2;
  return mesh;
}

// ---------------- Buildings: City of Toronto 3D massing, extruded per height level ----------------
const BUILDING_FRAG = NEON ? `
      vec3 pal(float s){ return s < 0.45 ? vec3(0.35, 0.95, 1.0) : s < 0.7 ? vec3(1.0, 0.78, 0.45) : s < 0.88 ? vec3(1.0, 0.35, 0.85) : vec3(0.6, 1.0, 0.7); }
      void main(){
        float seed = vInfo.x, H = vInfo.y, L = vInfo.z, roof = vInfo.w;
        float dc = length(vW - cameraPosition);
        float light = 0.55 + 0.45 * abs(dot(normalize(vN), normalize(vec3(0.4, 0.6, -0.7))));
        vec3 col = vec3(0.05, 0.065, 0.11) * light;
        vec3 edgeC = mix(vec3(0.2, 0.85, 1.0), vec3(1.0, 0.3, 0.85), step(0.82, seed));
        if (roof < 0.5) {
          vec2 cs = vec2(3.4, 3.5);
          vec2 cell = floor(vUV / cs), f = fract(vUV / cs);
          float win = step(0.2, f.x) * step(f.x, 0.8) * step(0.28, f.y) * step(f.y, 0.78);
          float r = hash(cell + seed * 91.7);
          float flick = step(0.985, hash(cell + floor(uTime * 0.25 + seed * 9.0)));
          float lit = clamp(step(0.58, r) + flick, 0.0, 1.0) * win * step(vUV.y, H - 1.2) * step(1.0, vUV.y);
          float far = smoothstep(150.0, 600.0, dc);
          col += lit * pal(fract(seed * 7.3 + r * 0.2)) * (0.55 + 0.45 * r) * (1.0 - far * 0.5);
          col += far * vec3(0.03, 0.06, 0.1) * step(0.5, r) * win;
          float e = max(1.0 - smoothstep(0.0, 0.45, vUV.x), 1.0 - smoothstep(0.0, 0.45, L - vUV.x));
          e = max(e * 0.6, 1.0 - smoothstep(0.0, 0.7, H - vUV.y));
          col += e * edgeC * (0.85 + 0.6 * far);
        } else col = vec3(0.035, 0.045, 0.08);
        col += scanRing(vW) * edgeC * 0.9;
        gl_FragColor = vec4(applyFog(col, vW), 1.0);
      }` : `
      // Realistic facades. Every repeating pattern is filtered with fwidth(): once a window (or brick course)
      // is smaller than ~1.5 pixels it fades to its average colour, which removes the shimmer/moire.
      float aaRect(vec2 f, vec2 lo, vec2 hi, vec2 e) {
        vec2 a = smoothstep(lo - e, lo + e, f) * (1.0 - smoothstep(hi - e, hi + e, f));
        return a.x * a.y;
      }
      void main(){
        float seed = vInfo.x, H = vInfo.y, L = vInfo.z, roof = vInfo.w;
        vec3 N = normalize(vN);
        vec3 lit = uAmb * (0.78 + 0.22 * N.y) + uSunCol * max(dot(N, uSun), 0.0) * 0.9;
        float s1 = fract(seed * 3.7), s2 = fract(seed * 7.7), s3 = fract(seed * 13.1), s4 = fract(seed * 5.3), s5 = fract(seed * 17.9);
        float glassy = H >= 40.0 ? step(s1, 0.68) : (H >= 18.0 ? step(0.62, s1) : 0.0);
        vec3 redBrick = mix(vec3(0.44, 0.21, 0.15), vec3(0.56, 0.29, 0.21), s3);
        vec3 buffBrick = mix(vec3(0.70, 0.58, 0.41), vec3(0.79, 0.69, 0.52), s3);
        vec3 brownBrick = mix(vec3(0.32, 0.22, 0.17), vec3(0.40, 0.28, 0.21), s3);
        vec3 stone = mix(vec3(0.66, 0.64, 0.60), vec3(0.80, 0.77, 0.71), s3);
        vec3 concrete = mix(vec3(0.55, 0.55, 0.54), vec3(0.68, 0.68, 0.66), s3);
        vec3 darkClad = vec3(0.17, 0.18, 0.20);
        float isBrick = 0.0; vec3 base;
        if (H < 18.0) { base = s2 < 0.42 ? redBrick : s2 < 0.62 ? buffBrick : s2 < 0.78 ? brownBrick : stone; isBrick = step(s2, 0.78); }
        else { base = s2 < 0.38 ? concrete : s2 < 0.66 ? stone : s2 < 0.84 ? buffBrick : darkClad; isBrick = step(0.66, s2) * step(s2, 0.84); }
        vec3 col;
        if (roof > 0.5) {
          vec3 r = mix(vec3(0.40, 0.40, 0.41), vec3(0.52, 0.51, 0.49), s4);
          col = r * lit * (0.94 + 0.06 * vnoise(vUV * 0.7));
        } else {
          vec3 V = normalize(cameraPosition - vW);
          float ndv = abs(dot(N, V));
          vec3 R = reflect(-V, N);
          vec3 skyR = mix(uSkyHor * 0.95, uSkyTop, clamp(R.y * 1.4, 0.0, 1.0));
          vec3 tint = s4 < 0.4 ? vec3(0.16, 0.24, 0.28) : s4 < 0.75 ? vec3(0.20, 0.27, 0.27) : vec3(0.14, 0.15, 0.17);
          float fres = 0.08 + 0.6 * pow(1.0 - ndv, 4.0);
          vec3 glass = mix(tint * (0.6 + 0.4 * lit), skyR, fres + 0.18) + uSunCol * pow(max(dot(R, uSun), 0.0), 32.0) * 0.45;
          // facade grid: real-ish floor heights + bay widths per building
          float floorH = H < 18.0 ? mix(2.9, 3.4, s4) : mix(3.1, 3.9, s4);
          float bayW = glassy > 0.5 ? mix(1.4, 1.9, s5) : mix(2.2, 3.4, s5);
          vec2 q = vec2(vUV.x / bayW, (vUV.y - 0.3) / floorH);
          vec2 f = fract(q), cell = floor(q), fw = fwidth(q), e = max(fw, vec2(0.002));
          float aa = clamp(1.6 - 1.6 * max(fw.x, fw.y) * 2.5, 0.0, 1.0);
          vec2 lo = glassy > 0.5 ? vec2(0.035, 0.0) : vec2(mix(0.16, 0.3, s3), 0.30);
          vec2 hi = glassy > 0.5 ? vec2(0.965, 0.80) : vec2(1.0 - lo.x, 0.84);
          float cover = (hi.x - lo.x) * (hi.y - lo.y);
          float win = mix(cover, aaRect(f, lo, hi, e), aa);
          float band = smoothstep(3.6, 4.4, vUV.y) * (1.0 - smoothstep(H - 1.4, H - 0.8, vUV.y));
          win *= band;
          float r = hash(cell + seed * 91.7);
          vec3 pane = glassy > 0.5 ? glass * mix(1.0, 0.94 + 0.12 * r, aa)
                                   : mix(vec3(0.07, 0.08, 0.10), glass, 0.7) * mix(1.0, 0.9 + 0.2 * r, aa);
          // brick coursing, filtered
          float bq = vUV.y / 0.32, bfw = fwidth(bq);
          float mortar = (1.0 - smoothstep(0.0, 0.14 + bfw, fract(bq))) * clamp(1.0 - 2.5 * bfw, 0.0, 1.0);
          vec3 wall = base * (1.0 - 0.10 * mortar * isBrick) * lit;
          // spandrels between glass floors
          vec3 spandrel = mix(tint * 0.8, base * 0.6, 0.3) * lit;
          vec3 facade = glassy > 0.5 ? mix(spandrel, pane, win) : mix(wall, pane, win);
          // ground floor: shop fronts or lobby glass
          float hasShop = step(6.0, H) * step(0.3, s5);
          vec2 sq = vec2(vUV.x / 5.5, 0.0); float sfw = fwidth(sq.x);
          float mull = 1.0 - 0.7 * (1.0 - smoothstep(0.0, 0.04 + sfw, fract(sq.x))) * clamp(1.0 - 3.0 * sfw, 0.0, 1.0);
          float ey = fwidth(vUV.y) + 0.02;
          float shop = hasShop * smoothstep(0.35 - ey, 0.35 + ey, vUV.y) * (1.0 - smoothstep(3.5 - ey, 3.5 + ey, vUV.y));
          vec3 shopGlass = mix(vec3(0.09, 0.10, 0.11), glass, 0.5) + vec3(0.30, 0.22, 0.12) * step(0.4, hash(vec2(floor(vUV.x / 5.5), seed))) * 0.45;
          facade = mix(facade, shopGlass * mull, shop);
          float awn = hasShop * step(0.55, s3) * smoothstep(3.55 - ey, 3.55 + ey, vUV.y) * (1.0 - smoothstep(4.05 - ey, 4.05 + ey, vUV.y));
          vec3 awnC = s4 < 0.33 ? vec3(0.55, 0.12, 0.12) : s4 < 0.66 ? vec3(0.10, 0.28, 0.22) : vec3(0.12, 0.14, 0.30);
          facade = mix(facade, awnC * lit, awn);
          // cornice / parapet band
          float cor = smoothstep(H - 0.75 - ey, H - 0.75 + ey, vUV.y);
          facade = mix(facade, (glassy > 0.5 ? darkClad : base * 1.12) * lit, cor * 0.9);
          col = facade;
          col *= mix(0.68, 1.0, smoothstep(0.0, 5.0, vUV.y));                          // ground contact
          col *= 1.0 - 0.14 * (1.0 - smoothstep(0.0, 0.5, min(vUV.x, L - vUV.x)));        // corner edges
        }
        gl_FragColor = vec4(applyFog(col, vW), 1.0);
      }`;
let buildingMat = null;
export function makeBuildings() {
  const b = decode16(D.buildings), lv = [];
  let i = 0, idx = 0, cleared = 0;
  while (i < b.length) {
    const h = b[i] / 4, n = b[i + 1]; const pts = new Array(n);
    let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9, cx = 0, cz = 0;
    for (let k = 0; k < n; k++) { const x = b[i + 2 + 2 * k] / 2, z = b[i + 3 + 2 * k] / 2; pts[k] = [x, z]; cx += x / n; cz += z / n; x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    i += 2 + 2 * n; idx++;
    const d = routeDist(cx, cz);
    if (!(d < 150 || (h >= 20 && d < 500) || (h >= 45 && d < 1100) || (h >= 90 && d < 3200))) continue;
    if (d > 90 && (x1 - x0) * (z1 - z0) < 80) continue; // small sheds / garages only matter right beside the road
    if (d < 80) { // keep the rider's lane clear (bridges / overpasses would be extruded down to the road)
      let hit = false;
      for (const arr of lanePointsIn(x0 - 3, z0 - 3, x1 + 3, z1 + 3)) for (let k = 0; k < arr.length && !hit; k += 2) {
        const px = arr[k], pz = arr[k + 1]; if (inPoly(px, pz, pts)) hit = true;
        else for (let e = 0; e < n && !hit; e++) if (segD(px, pz, pts[e], pts[(e + 1) % n]) < 2.2) hit = true;
      }
      if (hit) { cleared++; continue; }
    }
    const tol = d < 60 ? 0 : d < 200 ? 1.2 : d < 600 ? 2.5 : 4;      // simpler outlines further away
    const sp = tol ? simplifyRing(pts, tol) : pts;
    if (sp.length < 3) continue;
    lv.push({ h, pts: sp, cx, cz, seed: (idx * 0.6180339) % 1 });
  }
  if (!buildingMat) buildingMat = new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: VS('attribute vec2 aUV; attribute vec4 aInfo;', 'varying vec2 vUV; varying vec4 vInfo; varying vec3 vN;', 'vUV = aUV; vInfo = aInfo; vN = normal;'),
    fragmentShader: `${FOG_GLSL} varying vec2 vUV; varying vec4 vInfo; varying vec3 vW; varying vec3 vN; ${BUILDING_FRAG}`,
  });
  // Walls that sit exactly on the wall of an equal-or-taller part (podium under a tower, party walls between
  // row houses) are hidden anyway; drawing both makes them z-fight into a blocky patchwork, so drop them.
  const eh = new Map(), C = 4;
  lv.forEach((l, li) => { const n = l.pts.length; for (let k = 0; k < n; k++) { const a = l.pts[k], c = l.pts[(k + 1) % n], key = `${Math.floor((a[0] + c[0]) / 2 / C)},${Math.floor((a[1] + c[1]) / 2 / C)}`; if (!eh.has(key)) eh.set(key, []); eh.get(key).push([a, c, l.h, li, k]); } });
  let dropped = 0;
  lv.forEach((l, li) => {
    const n = l.pts.length; l.hide = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      const a = l.pts[k], c = l.pts[(k + 1) % n], mx = (a[0] + c[0]) / 2, mz = (a[1] + c[1]) / 2, L = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
      const ux = (c[0] - a[0]) / L, uz = (c[1] - a[1]) / L;
      outer: for (let gx = -1; gx <= 1; gx++) for (let gz = -1; gz <= 1; gz++) for (const [b0, b1, h2, lj] of eh.get(`${Math.floor(mx / C) + gx},${Math.floor(mz / C) + gz}`) || []) {
        if (lj === li || h2 < l.h - 0.01 || (h2 === l.h && lj > li)) continue;
        const L2 = Math.hypot(b1[0] - b0[0], b1[1] - b0[1]) || 1;
        if (Math.abs(ux * (b1[1] - b0[1]) / L2 - uz * (b1[0] - b0[0]) / L2) > 0.05) continue;   // not parallel
        if (segD(mx, mz, b0, b1) < 0.35 && segD(a[0], a[1], b0, b1) < 0.6 && segD(c[0], c[1], b0, b1) < 0.6) { l.hide[k] = 1; dropped++; break outer; }
      }
    }
  });
  const build = list => {
    const pos = [], uv = [], info = [], nrm = [];
    for (const { h, pts, seed, hide } of list) {
      const n = pts.length;
      for (let k = 0; k < n; k++) {
        const a = pts[k], c = pts[(k + 1) % n], L = Math.hypot(c[0] - a[0], c[1] - a[1]);
        if (L < 0.05 || hide[k]) continue;
        const nx = (c[1] - a[1]) / L, nz = -(c[0] - a[0]) / L;
        for (const [p, y, uu] of [[a, 0, 0], [c, h, L], [c, 0, L], [a, 0, 0], [a, h, 0], [c, h, L]]) { pos.push(p[0], y, p[1]); nrm.push(nx, 0, nz); uv.push(uu, y); info.push(seed, h, L, 0); }
      }
      const tris = THREE.ShapeUtils.triangulateShape(pts.map(p => new THREE.Vector2(p[0], p[1])), []);
      for (const t of tris) {
        let [p0, p1, p2] = t.map(k => pts[k]);
        if ((p1[1] - p0[1]) * (p2[0] - p0[0]) - (p1[0] - p0[0]) * (p2[1] - p0[1]) < 0) [p1, p2] = [p2, p1];
        for (const p of [p0, p1, p2]) { pos.push(p[0], h, p[1]); nrm.push(0, 1, 0); uv.push(p[0], p[1]); info.push(seed, h, 0, 1); }
      }
    }
    if (!pos.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setAttribute('aUV', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 4));
    return new THREE.Mesh(geo, buildingMat);
  };
  const g = tiled(build, lv, l => (l.h >= 90 ? 'S' : '') + tileKey(l.cx, l.cz));
  g.userData = { levels: lv.length, cleared, dropped, lv, edges: eh, edgeCell: C };
  // ordinary blocks beyond ~1.5 km are hidden (fog covers them anyway); 90 m+ towers stay as the skyline
  g.children.forEach(m => { m.userData.skyline = m.geometry.attributes.aInfo.array[1] >= 90; });
  g.userData.cull = cam => { for (const m of g.children) if (!m.userData.skyline) m.visible = m.geometry.boundingSphere.center.distanceTo(cam.position) < 1500 + m.geometry.boundingSphere.radius; };
  return g;
}

// ---------------- Roads: flat ribbons with markings ----------------
function ribbonGeo(lines, widthOf, yOf, offsetOf = () => 0) {
  const pos = [], attr = [], attr2 = [];
  for (const r of lines) {
    const cls = r[0], w = widthOf(cls), off = offsetOf(cls), n = (r.length - 1) / 2, y = yOf(cls);
    let total = 0; for (let k = 1; k < n; k++) total += Math.hypot(r[2 * k + 1] / 2 - r[2 * k - 1] / 2, r[2 * k + 2] / 2 - r[2 * k] / 2);
    let s = 0;
    for (let k = 1; k < n; k++) {
      const ax = r[2 * k - 1] / 2, az = r[2 * k] / 2, bx = r[2 * k + 1] / 2, bz = r[2 * k + 2] / 2;
      const L = Math.hypot(bx - ax, bz - az); if (L < 0.1) continue;
      const dx = (bx - ax) / L, dz = (bz - az) / L, px = -dz, pz = dx;
      const ext = off ? 0 : w * 0.25;
      for (const sideOff of off ? [-off, off] : [0]) {
        const cx = px * sideOff, cz = pz * sideOff, ox = px * w / 2, oz = pz * w / 2;
        const A = [ax - dx * ext + cx - ox, az - dz * ext + cz - oz], B = [ax - dx * ext + cx + ox, az - dz * ext + cz + oz];
        const C = [bx + dx * ext + cx + ox, bz + dz * ext + cz + oz], E = [bx + dx * ext + cx - ox, bz + dz * ext + cz - oz];
        for (const [p, across, along] of [[A, -1, s], [B, 1, s], [C, 1, s + L], [A, -1, s], [C, 1, s + L], [E, -1, s + L]]) { pos.push(p[0], y, p[1]); attr.push(cls, across, along); attr2.push(r.ow || 0, total - along); }
      }
      s += L;
    }
  }
  if (!pos.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aRoad', new THREE.Float32BufferAttribute(attr, 3));
  geo.setAttribute('aEnd', new THREE.Float32BufferAttribute(attr2, 2));
  return geo;
}
const ROAD_FRAG = NEON ? `
        vec3 col = vec3(0.03, 0.035, 0.06);
        vec3 kerb = cls > 3.5 ? vec3(0.2, 1.0, 0.6) : vec3(0.15, 0.55, 0.9);
        float edge = smoothstep(0.86, 0.97, ac) * (1.0 - smoothstep(0.97, 1.0, ac));
        col += edge * kerb * (cls > 1.5 ? 0.75 : 0.45);
        float dash = step(0.5, fract(vR.z / 7.0)) * (1.0 - smoothstep(0.03, 0.06, ac)) * step(1.5, cls) * step(cls, 3.5);
        col += dash * vec3(0.9, 0.75, 0.3) * 0.6 * (1.0 - smoothstep(60.0, 300.0, dc));
        col += scanRing(vW) * kerb * 0.6;` : `
        // asphalt only: curbs are a separate layer underneath, so overlapping carriageways merge without seams
        float n1 = vnoise(vW.xz * 0.35), fade = (1.0 - smoothstep(80.0, 420.0, dc)) * smoothstep(5.0, 11.0, min(vR.z, vE.y)); // no markings across junctions
        vec3 col = mix(vec3(0.17, 0.17, 0.19), vec3(0.24, 0.24, 0.25), n1);
        if (cls > 3.5) col = mix(vec3(0.25, 0.22, 0.21), vec3(0.30, 0.27, 0.25), n1);
        float isMajor = step(1.5, cls) * step(cls, 3.5), ow = vE.x;
        float centre = (1.0 - smoothstep(0.018, 0.03, abs(ac - 0.035))) * isMajor * (1.0 - ow);       // double yellow: two-way roads only
        col = mix(col, vec3(0.85, 0.68, 0.18), centre * fade);
        float dash = step(0.5, fract(vR.z / 6.0));
        float laneLine = (1.0 - smoothstep(0.012, 0.022, abs(ac - mix(0.5, 0.0, ow)))) * dash * isMajor; // one-way: single white dashed divider
        col = mix(col, vec3(0.88), laneLine * fade);
        float trailDash = (1.0 - smoothstep(0.03, 0.06, ac)) * step(0.5, fract(vR.z / 4.0)) * step(3.5, cls);
        col = mix(col, vec3(0.85, 0.72, 0.25), trailDash * fade);
        col = mix(col, vec3(0.62, 0.62, 0.60), smoothstep(0.84, 0.9, ac) * step(3.5, cls));   // trail edging
        col *= uAmb + uSunCol * uSun.y;`;
let roadMat = null, kerbMat = null;
export function makeRoads() {
  if (!roadMat) roadMat = new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: VS('attribute vec3 aRoad; attribute vec2 aEnd;', 'varying vec3 vR; varying vec2 vE;', 'vR = aRoad; vE = aEnd;'),
    fragmentShader: `${FOG_GLSL} varying vec3 vR; varying vec2 vE; varying vec3 vW;
      void main(){ float cls = vR.x, ac = abs(vR.y), dc = length(vW - cameraPosition); ${ROAD_FRAG}
        gl_FragColor = vec4(applyFog(col, vW), 1.0); }`,
    // no depth writes: overlapping ribbons simply paint in order (no z-fighting flicker between them)
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
  });
  if (!kerbMat) kerbMat = new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: VS('', ''),
    fragmentShader: `${FOG_GLSL} varying vec3 vW;
      void main(){ vec3 col = vec3(0.60, 0.60, 0.58) * (uAmb + uSunCol * uSun.y); gl_FragColor = vec4(applyFog(col, vW), 1.0); }`,
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  const lines = D.roads.filter(r => r[0] !== 5 && routeDist(r[1] / 2, r[2] / 2) < 650);
  const g = new THREE.Group();
  if (!NEON) g.add(tiled(list => { const geo = ribbonGeo(list.filter(r => r[0] !== 4), c => (ROAD_W[c] ?? 6) + 1.2, () => 0.03); if (!geo) return null; const m = new THREE.Mesh(geo, kerbMat); m.renderOrder = -1.5; return m; },
    lines, r => tileKey(r[1] / 2, r[2] / 2)));
  g.add(tiled(list => { const geo = ribbonGeo(list.filter(r => r[0] !== 4), c => ROAD_W[c] ?? 6, () => 0.05); if (!geo) return null; const m = new THREE.Mesh(geo, roadMat); m.renderOrder = -1; return m; },
    lines, r => tileKey(r[1] / 2, r[2] / 2)));
  // multi-use trails drawn last so they stay visible where they run right beside a road
  g.add(tiled(list => { const geo = ribbonGeo(list.filter(r => r[0] === 4), c => ROAD_W[c] ?? 6, () => 0.06); if (!geo) return null; const m = new THREE.Mesh(geo, roadMat); m.renderOrder = -0.9; return m; },
    lines, r => tileKey(r[1] / 2, r[2] / 2)));
  return g;
}

// City of Toronto cycling network: painted green lanes on both sides of the street
export function makeBikeLanes() {
  const lines = D.bike.filter(r => (r[0] === 2 || r[0] === 3) && routeDist(r[1] / 2, r[2] / 2) < 650);
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U },
    vertexShader: VS('attribute vec3 aRoad;', 'varying vec3 vR;', 'vR = aRoad;'),
    fragmentShader: `${FOG_GLSL} varying vec3 vR; varying vec3 vW;
      void main(){ float ac = abs(vR.y); float dc = length(vW - cameraPosition);
        vec3 col = ${NEON ? 'vec3(0.1, 0.9, 0.5) * 0.5' : 'mix(vec3(0.22, 0.52, 0.30), vec3(0.85), smoothstep(0.78, 0.86, ac)) * (uAmb + uSunCol * uSun.y)'};
        float a = ${NEON ? '0.6' : '0.95'} * (1.0 - smoothstep(250.0, 650.0, dc));
        if (vR.x > 2.5) { a *= step(0.35, fract(vR.z / 3.0)); }
        gl_FragColor = vec4(applyFog(col, vW), a); }`,
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  });
  return tiled(list => { const geo = ribbonGeo(list, () => 1.7, () => 0.09, () => 4.4); if (!geo) return null; const m = new THREE.Mesh(geo, mat); m.renderOrder = 0; return m; },
    lines, r => tileKey(r[1] / 2, r[2] / 2));
}

// Rail lines + streetcar tracks. Returns { mesh, tram: [polylines near the route] }
export function makeRail() {
  const pos = [], tram = [];
  for (const r of D.rail) {
    const t = r[0], pts = []; for (let k = 1; k < r.length; k += 2) pts.push([r[k] / 2, r[k + 1] / 2]);
    if (!pts.some(p => routeDist(p[0], p[1]) < 700)) continue;
    if (t === 1) tram.push(pts);
    for (let k = 1; k < pts.length; k++) {
      const [ax, az] = pts[k - 1], [bx, bz] = pts[k], L = Math.hypot(bx - ax, bz - az) || 1, px = -(bz - az) / L * 0.72, pz = (bx - ax) / L * 0.72;
      for (const sd of [-1, 1]) pos.push(ax + px * sd, 0.12, az + pz * sd, bx + px * sd, 0.12, bz + pz * sd);
    }
  }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const mesh = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: NEON ? 0xffa040 : 0x6d6a66, transparent: NEON, opacity: NEON ? 0.45 : 1, fog: true }));
  return { mesh, tram };
}

// ---------------- Street trees (City of Toronto street tree inventory) ----------------
export function makeTrees() {
  const t = decode16(D.trees), list = [];
  for (let i = 0; i < t.length; i += 3) {
    const x = t[i] / 2, z = t[i + 1] / 2; if (routeDist(x, z) > 110) continue;
    let near = false; for (const arr of lanePointsIn(x - 4, z - 4, x + 4, z + 4)) for (let k = 0; k < arr.length && !near; k += 2) if (Math.hypot(arr[k] - x, arr[k + 1] - z) < 3.6) near = true;
    if (!near) list.push([x, z, t[i + 2]]);
  }
  const n = list.length, g = new THREE.Group(); if (!n) return g;
  const crownGeo = new THREE.IcosahedronGeometry(1, 0), trunkGeo = new THREE.CylinderGeometry(0.12, 0.2, 1, 5); trunkGeo.translate(0, 0.5, 0);
  const crowns = new THREE.InstancedMesh(crownGeo, NEON ? new THREE.MeshBasicMaterial({ color: 0x0f5040 }) : new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), n);
  const trunks = new THREE.InstancedMesh(trunkGeo, NEON ? new THREE.MeshBasicMaterial({ color: 0x1a2a3a }) : new THREE.MeshLambertMaterial({ color: 0x5a4330 }), n);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color(), up = new THREE.Vector3(0, 1, 0);
  list.forEach(([x, z, dbh], k) => {
    const r = Math.min(5.5, 1.2 + dbh * 0.055), th = Math.min(7, 1.8 + dbh * 0.05), rnd = Math.sin(x * 12.9898 + z * 78.233) * 0.5 + 0.5;
    q.setFromAxisAngle(up, rnd * 6.28);
    m.compose(p.set(x, th + r * 0.7, z), q, s.set(r, r * (0.9 + rnd * 0.35), r)); crowns.setMatrixAt(k, m);
    m.compose(p.set(x, 0, z), q, s.set(1 + dbh * 0.01, th + r * 0.3, 1 + dbh * 0.01)); trunks.setMatrixAt(k, m);
    if (!NEON) crowns.setColorAt(k, c.setHSL(0.22 + rnd * 0.08, 0.45 + rnd * 0.15, 0.24 + rnd * 0.1));
  });
  crowns.computeBoundingSphere(); trunks.computeBoundingSphere();
  g.add(crowns, trunks); g.userData.count = n;
  return g;
}

// ---------------- The route guide on the road ----------------
export function makeRoutePath(route) {
  const pos = [], at = [], W = 1.7;
  for (let i = 1; i < route.n; i++) {
    const s0 = route.s[i - 1], s1 = route.s[i];
    const l0 = route.lane(s0), l1 = route.lane(s1);
    const a0 = route.at(s0, l0 - W), b0 = route.at(s0, l0 + W), a1 = route.at(s1, l1 - W), b1 = route.at(s1, l1 + W);
    for (const [p, ac, s] of [[a0, -1, s0], [b0, 1, s0], [b1, 1, s1], [a0, -1, s0], [b1, 1, s1], [a1, -1, s1]]) { pos.push(p.x, 0.16, p.z); at.push(ac, s); }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aP', new THREE.Float32BufferAttribute(at, 2));
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U, uS: { value: 0 }, uLen: { value: route.len } },
    vertexShader: VS('attribute vec2 aP;', 'varying vec2 vP;', 'vP = aP;'),
    fragmentShader: `${FOG_GLSL}
      uniform float uS, uLen; varying vec2 vP; varying vec3 vW;
      void main(){
        float ac = abs(vP.x), ahead = vP.y - uS;
        float chev = fract((vP.y + ac * 2.2) / 5.0 - uTime * 1.4);  // tip leads: arrows point the way you ride
        float c = smoothstep(0.0, 0.08, chev) * (1.0 - smoothstep(0.18, 0.32, chev));
        float edge = smoothstep(0.8, 0.95, ac);
        ${NEON ? `vec3 col = mix(vec3(1.0, 0.24, 0.78), vec3(0.24, 0.94, 1.0), vP.y / uLen);
        float a = (c * 0.75 + edge * 0.9 + 0.08) * mix(0.25, 1.0, smoothstep(-9.0, 5.0, ahead)) * (1.0 - smoothstep(350.0, 900.0, abs(ahead)));
        gl_FragColor = vec4(col * a, 1.0);` : `
        vec3 col = vec3(0.35, 0.80, 1.0);
        float a = (c * 0.55 + edge * 0.35 + 0.06) * smoothstep(-9.0, 5.0, ahead) * (1.0 - smoothstep(120.0, 300.0, ahead));  // fades in from behind the rider
        gl_FragColor = vec4(col, a);`}
      }`,
    transparent: true, blending: NEON ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat); mesh.renderOrder = 1; return mesh;
}

// ---------------- Landmarks ----------------
function glowMat(color) {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uColor: { value: new THREE.Color(color) } },
    vertexShader: `varying vec3 vW; varying vec3 vN; varying vec3 vL; void main(){ vL = position; vN = normalMatrix * normal; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `${FOG_GLSL}
      uniform vec3 uColor; varying vec3 vN; varying vec3 vL; varying vec3 vW;
      void main(){
        float rim = 1.0 - abs(dot(normalize(vN), vec3(0.0, 0.0, 1.0)));
        float bands = smoothstep(0.85, 1.0, fract(vL.y / 9.0 - uTime * 0.15));
        vec3 col = uColor * (0.18 + rim * 0.9 + bands * 0.5);
        float d = length(vW - cameraPosition);
        col = mix(col, uFogColor, smoothstep(2500.0, 6000.0, d) * 0.7);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}
const lam = c => new THREE.MeshLambertMaterial({ color: c });

export function makeCNTower() {
  const g = new THREE.Group();
  const prof = [[0, 0], [16, 0], [13, 40], [7.5, 300], [7, 330], [19, 338], [21, 346], [19, 356], [7, 362], [5.5, 440], [9, 446], [9, 452], [4.5, 456], [2.2, 470], [1.2, 553], [0, 553]];
  const geo = new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 24);
  g.add(new THREE.Mesh(geo, NEON ? glowMat(0x9ff6ff) : lam(0xc9c5bd)));
  for (let k = 0; k < 3; k++) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 9, 120, 6), NEON ? glowMat(0x3ef0ff) : lam(0xc0bcb4));
    const a = k * Math.PI * 2 / 3; leg.position.set(Math.cos(a) * 14, 60, Math.sin(a) * 14); leg.rotation.set(Math.sin(a) * 0.08, 0, -Math.cos(a) * 0.08);
    g.add(leg);
  }
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(21.6, 21.6, 9, 32, 1, true), NEON ? new THREE.MeshBasicMaterial({ color: 0xff3ec8, fog: false }) : lam(0x2e3a44));
  ring.position.y = 344; g.add(ring);
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(3, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff2040, fog: false }));
  beacon.position.y = 556; g.add(beacon); g.userData.beacon = beacon;
  g.position.set(D.cn[0], 0, D.cn[1]);
  return g;
}

export function makeRogersCentre() {
  const geo = new THREE.SphereGeometry(105, 28, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  geo.scale(1, 0.72, 1);
  const g = new THREE.Group();
  g.add(new THREE.Mesh(geo, NEON ? new THREE.MeshBasicMaterial({ color: 0x07122a }) : lam(0xd8d8d4)));
  g.add(new THREE.LineSegments(new THREE.WireframeGeometry(geo), new THREE.LineBasicMaterial({ color: NEON ? 0x3ef0ff : 0x8a8f96, transparent: true, opacity: NEON ? 0.55 : 0.6 })));
  const base = new THREE.Mesh(new THREE.CylinderGeometry(108, 110, 18, 28, 1, true), NEON ? new THREE.MeshBasicMaterial({ color: 0x0b1a38, side: THREE.DoubleSide }) : lam(0x9a9890));
  base.position.y = -2; g.add(base);
  g.position.set(D.rogers[0], 14, D.rogers[1]);
  return g;
}

export function textSprite(text, { color = NEON ? '#3ef0ff' : '#ffffff', size = 64, width = 1024, scale = 30, sub = '' } = {}) {
  const c = document.createElement('canvas'); c.width = width; c.height = sub ? 200 : 128;
  const x = c.getContext('2d');
  x.font = `800 ${size}px ui-monospace, monospace`; x.textAlign = 'center'; x.textBaseline = 'middle';
  if (NEON) { x.shadowColor = color; x.shadowBlur = 18; x.fillStyle = '#ffffff'; }
  else { x.lineWidth = size * 0.16; x.strokeStyle = 'rgba(15,22,30,0.85)'; x.strokeText(text, width / 2, 64); x.fillStyle = color; }
  x.fillText(text, width / 2, 64);
  if (sub) { x.font = `600 ${size * 0.55}px ui-monospace, monospace`; x.fillStyle = color; x.fillText(sub, width / 2, 150); }
  const tex = new THREE.CanvasTexture(c); tex.minFilter = THREE.LinearFilter;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  sp.scale.set(scale, scale * c.height / width, 1);
  return sp;
}

export function makeUmbrellas(lm, color = 0xff5fc8, count = 26) {
  const cone = new THREE.ConeGeometry(2.2, 1.0, 10); cone.translate(0, 3.2, 0);
  const pole = new THREE.CylinderGeometry(0.08, 0.08, 3.2, 4); pole.translate(0, 1.6, 0);
  const m1 = new THREE.InstancedMesh(cone, NEON ? new THREE.MeshBasicMaterial({ color }) : lam(color), count);
  const m2 = new THREE.InstancedMesh(pole, new THREE.MeshBasicMaterial({ color: 0xffffff }), count);
  const mtx = new THREE.Matrix4();
  for (let k = 0; k < count; k++) {
    const a = k * 2.399, r = 4 + Math.sqrt(k) * 6;
    mtx.makeTranslation(lm.x + Math.cos(a) * r, 0, lm.z + Math.sin(a) * r * 0.6);
    m1.setMatrixAt(k, mtx); m2.setMatrixAt(k, mtx);
  }
  const g = new THREE.Group(); g.add(m1, m2); return g;
}

// ---------------- Sky + lights ----------------
export function makeSky() {
  const geo = new THREE.SphereGeometry(9000, 24, 12);
  const frag = NEON ? `
        float y = vD.y;
        vec3 col = mix(vec3(0.03, 0.05, 0.12), vec3(0.008, 0.01, 0.035), smoothstep(0.0, 0.55, y));
        col += vec3(0.55, 0.12, 0.45) * pow(1.0 - abs(y), 9.0) * 0.55;
        col += vec3(0.1, 0.5, 0.7) * pow(1.0 - abs(y - 0.02), 40.0) * 0.4;
        float au = sin(vD.x * 6.0 + uTime * 0.05) * sin(vD.z * 4.0 - uTime * 0.04);
        col += vec3(0.05, 0.35, 0.3) * smoothstep(0.6, 1.0, au) * smoothstep(0.15, 0.35, y) * (1.0 - smoothstep(0.45, 0.7, y)) * 0.6;
        vec3 q = floor(vD * 420.0); float st = step(0.9965, h(q)) * smoothstep(0.05, 0.25, y);
        col += st * (0.6 + 0.4 * sin(uTime * 2.0 + h(q + 1.0) * 30.0));` : `
        float y = max(vD.y, 0.0);
        vec3 col = mix(uSkyHor, uSkyTop, pow(smoothstep(0.0, 0.6, y), 0.8));
        float sd = max(dot(vD, uSun), 0.0);
        col += uSunCol * (pow(sd, 900.0) * 6.0 + pow(sd, 12.0) * 0.25);
        vec2 cp = vD.xz / (vD.y + 0.12) * 1.4 + vec2(uTime * 0.004, 0.0);
        float cl = vn(cp * 1.3) * 0.6 + vn(cp * 3.1) * 0.3 + vn(cp * 7.0) * 0.1;
        col = mix(col, vec3(0.96, 0.95, 0.94), smoothstep(0.55, 0.85, cl) * smoothstep(0.03, 0.25, y) * 0.8);
        col = mix(uFogColor, col, smoothstep(-0.02, 0.10, vD.y));`;
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uSun: U.uSun, uSunCol: U.uSunCol, uSkyTop: U.uSkyTop, uSkyHor: U.uSkyHor, uFogColor: U.uFogColor },
    vertexShader: `varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform float uTime; uniform vec3 uSun, uSunCol, uSkyTop, uSkyHor, uFogColor; varying vec3 vD;
      float h(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,45.164))) * 43758.5453); }
      float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h2(i), h2(i+vec2(1,0)), f.x), mix(h2(i+vec2(0,1)), h2(i+vec2(1,1)), f.x), f.y); }
      void main(){ ${frag} gl_FragColor = vec4(col, 1.0); }`,
    side: THREE.BackSide, depthWrite: false, fog: false,
  });
  const m = new THREE.Mesh(geo, mat); m.renderOrder = -10; return m;
}
export function addLights(scene) {
  scene.add(new THREE.HemisphereLight(0xcfe2ff, 0x6b665e, NEON ? 0.4 : 1.35));
  const sun = new THREE.DirectionalLight(0xfff0dc, NEON ? 0.3 : 1.9); sun.position.copy(SUN).multiplyScalar(100); scene.add(sun);
}

// ---------------- Rider model ----------------
export function makeRider(kind = 'player') {
  const g = new THREE.Group();
  const ghost = kind === 'ghost', holo = ghost || NEON;
  const hc = ghost ? 0x7fdcff : 0x3ef0ff;
  const M = c => holo ? new THREE.MeshBasicMaterial({ color: ghost ? hc : c, transparent: ghost, opacity: ghost ? 0.45 : 1, depthWrite: !ghost }) : lam(c);
  const frame = M(NEON ? 0x3ef0ff : 0x23272e), jersey = M(NEON ? 0x0a1328 : 0xd23a3a), shorts = M(NEON ? 0x3ef0ff : 0x17181c),
    skin = M(NEON ? 0x0a1328 : 0xc99a7a), helmet = M(NEON ? 0x3ef0ff : 0xf2f2f2), tire = M(NEON ? 0x3ef0ff : 0x111111);
  const wheelGeo = new THREE.TorusGeometry(0.34, 0.035, 6, 28);
  const wf = new THREE.Mesh(wheelGeo, tire), wr = new THREE.Mesh(wheelGeo, tire);
  wf.position.set(0, 0.36, -0.55); wr.position.set(0, 0.36, 0.5); wf.rotation.y = wr.rotation.y = Math.PI / 2;
  for (const w of [wf, wr]) for (let k = 0; k < 3; k++) { const s = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.015, 0.015), frame); s.rotation.z = k * Math.PI / 3; w.add(s); }
  const bar = (len, x, y, z, rx = 0, rz = 0, m = frame, t = 0.035) => { const b = new THREE.Mesh(new THREE.BoxGeometry(t, len, t), m); b.position.set(x, y, z); b.rotation.set(rx, 0, rz); g.add(b); return b; };
  bar(1.0, 0, 0.66, 0, Math.PI / 2 - 0.25);
  bar(0.62, 0, 0.6, 0.38, 0.35);
  bar(0.62, 0, 0.62, -0.42, -0.3);
  bar(0.5, 0, 0.98, -0.55, 0, Math.PI / 2, frame, 0.03).rotation.set(0, 0, Math.PI / 2);
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.62, 0.22), jersey); torso.position.set(0, 1.28, 0.05); torso.rotation.x = -0.95; g.add(torso);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), skin); head.position.set(0, 1.55, -0.32); g.add(head);
  const lid = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), helmet); lid.position.set(0, 1.57, -0.3); lid.scale.set(1, 0.8, 1.25); g.add(lid);
  for (const sd of [-1, 1]) { const a = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.5, 0.06), NEON ? jersey : skin); a.position.set(sd * 0.18, 1.2, -0.36); a.rotation.x = 1.0; g.add(a); }
  const legs = [-1, 1].map(sd => {
    const hip = new THREE.Group(); hip.position.set(sd * 0.13, 1.08, 0.3); g.add(hip);
    const thigh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.45, 0.1), shorts); thigh.position.y = -0.22; hip.add(thigh);
    const knee = new THREE.Group(); knee.position.y = -0.45; hip.add(knee);
    const shin = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.45, 0.08), skin); shin.position.y = -0.22; knee.add(shin);
    return { hip, knee, sd };
  });
  g.userData = { wf, wr, legs, crank: 0 };
  g.add(wf, wr);
  const glow = new THREE.Mesh(new THREE.CircleGeometry(1.3, 20), new THREE.MeshBasicMaterial({ color: holo ? hc : 0x000000, transparent: true, opacity: holo ? 0.18 : 0.25, blending: holo ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: false }));
  glow.rotation.x = -Math.PI / 2; glow.position.y = 0.2; glow.scale.set(0.7, 1.4, 1); g.add(glow);
  return g;
}

export function animateRider(g, dt, speed, cadence) {
  const u = g.userData;
  const wheelRot = speed / 0.34 * dt; u.wf.rotation.x -= wheelRot; u.wr.rotation.x -= wheelRot;
  u.crank += cadence / 60 * Math.PI * 2 * dt;
  for (const l of u.legs) {
    const a = u.crank + (l.sd > 0 ? Math.PI : 0);
    l.hip.rotation.x = 0.9 + Math.sin(a) * 0.45;
    l.knee.rotation.x = -1.0 - Math.cos(a) * 0.45;
  }
}

// ---------------- Streetcars (generic modern low-floor tram: 3 articulated sections) ----------------
export function makeStreetcar() {
  const g = new THREE.Group();
  const red = NEON ? new THREE.MeshBasicMaterial({ color: 0x2a0710 }) : lam(0xc8202c), dark = NEON ? new THREE.MeshBasicMaterial({ color: 0xffd9a0 }) : lam(0x1a2229),
    white = NEON ? new THREE.MeshBasicMaterial({ color: 0x401018 }) : lam(0xe8e8e6), black = lam(0x161616);
  const box = (w, h, l, x, y, z, m) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), m); b.position.set(x, y, z); g.add(b); return b; };
  for (const [z0, len] of [[-10.2, 9.6], [0, 9.8], [10.2, 9.6]]) {
    box(2.54, 1.5, len, 0, 1.05, z0, red);             // lower body
    box(2.56, 0.95, len - 0.6, 0, 2.27, z0, dark);      // windows
    box(2.54, 0.45, len, 0, 2.95, z0, red);             // upper frame
    box(2.5, 0.12, len, 0, 3.22, z0, white);            // roof line
    box(2.4, 0.4, len * 0.6, 0, 3.3, z0, lam(0x8a8d90));// roof equipment
    box(2.3, 0.35, len - 1, 0, 0.18, z0, black);        // skirt
  }
  for (const z0 of [-15.3, 15.3]) { box(2.3, 2.4, 0.5, 0, 1.6, z0, dark); box(1.4, 0.2, 0.1, 0, 0.8, z0 * 1.016, lam(0xfff2c0)); }
  const pan = box(0.08, 1.4, 0.08, 0, 4.1, 0, black); pan.rotation.x = 0.6;
  box(1.2, 0.06, 0.1, 0, 4.7, -0.4, black);
  return g;
}

// ---------------- Sync gate arch ----------------
export function makeGate() {
  const grp = new THREE.Group();
  const arch = new THREE.Mesh(new THREE.TorusGeometry(3.4, NEON ? 0.11 : 0.2, 8, 40, Math.PI),
    NEON ? new THREE.MeshBasicMaterial({ color: 0x3ef0ff, transparent: true, opacity: 0.95 }) : new THREE.MeshLambertMaterial({ color: 0x2f8cff, emissive: 0x0a2a55 }));
  const halo = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.45, 6, 40, Math.PI), new THREE.MeshBasicMaterial({ color: NEON ? 0x3ef0ff : 0x6fb8ff, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false }));
  grp.add(arch, halo);
  return { grp, arch, halo };
}
