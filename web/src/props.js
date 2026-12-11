// Street life along the ride: real business signs (OpenStreetMap), public art (City of Toronto
// Public Art dataset + OpenStreetMap murals), and raccoons.
import * as THREE from 'three';
import { D, U, NEON } from './world.js';
import { decode16 } from './routegen.js';

const v3 = new THREE.Vector3();

// ---------------- facade finder: nearest street-facing wall of a real building ----------------
function facadeFinder(buildings, route) {
  const { edges, edgeCell: C, lv } = buildings.userData;
  const cross = (ax, az, bx, bz, cx, cz, dx, dz) => { // proper segment intersection
    const d1 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx), d2 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
    const d3 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax), d4 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
    return d1 * d2 < 0 && d3 * d4 < 0;
  };
  // is the sight line from the wall to the street blocked by any building wall?
  const blocked = (px, pz, qx, qz, selfKey) => {
    const L = Math.hypot(qx - px, qz - pz), n = Math.ceil(L / C) + 1, seen = new Set();
    for (let i = 0; i <= n; i++) {
      const x = px + (qx - px) * i / n, z = pz + (qz - pz) * i / n;
      for (let gx = -1; gx <= 1; gx++) for (let gz = -1; gz <= 1; gz++) {
        const key = `${Math.floor(x / C) + gx},${Math.floor(z / C) + gz}`; if (seen.has(key)) continue; seen.add(key);
        for (const [a, c, h, li, k] of edges.get(key) || []) if (h >= 3 && `${li}:${k}` !== selfKey && cross(px, pz, qx, qz, a[0], a[1], c[0], c[1])) return true;
      }
    }
    return false;
  };
  return (x, z, maxD = 22) => {
    const cands = [];
    const R = Math.ceil(maxD / C);
    const [s] = route.closest(x, z), rp = route.pos(s);
    for (let gx = -R; gx <= R; gx++) for (let gz = -R; gz <= R; gz++) for (const [a, c, h, li, k] of edges.get(`${Math.floor(x / C) + gx},${Math.floor(z / C) + gz}`) || []) {
      if (h < 3.4 || lv[li].hide[k]) continue;
      const L = Math.hypot(c[0] - a[0], c[1] - a[1]); if (L < 3) continue;
      const ux = (c[0] - a[0]) / L, uz = (c[1] - a[1]) / L, nx = uz, nz = -ux; // outward normal (CCW rings)
      const t = Math.max(0, Math.min(L, (x - a[0]) * ux + (z - a[1]) * uz)), px = a[0] + ux * t, pz = a[1] + uz * t;
      const d = Math.hypot(x - px, z - pz); if (d > maxD) continue;
      const toR = Math.hypot(rp.x - px, rp.z - pz), facing = ((rp.x - px) * nx + (rp.z - pz) * nz) / (toR || 1); if (facing < 0.35) continue;
      cands.push({ score: d + toR * 0.15, a, c, L, ux, uz, nx, nz, t, h, px, pz, key: `${li}:${k}` });
    }
    cands.sort((p, q) => p.score - q.score);
    for (const f of cands.slice(0, 6)) if (!blocked(f.px + f.nx * 0.4, f.pz + f.nz * 0.4, rp.x, rp.z, f.key)) return f;
    return null;
  };
}

// ---------------- business signs ----------------
const SIGN_STYLE = [ // [background, text] per kind: shop, cafe, food, bar, bank, pharmacy, hotel, theatre, museum
  ['#1b1d21', '#ffffff'], ['#3b2618', '#f3e2c4'], ['#7a1717', '#ffffff'], ['#16213d', '#f2c75c'], ['#14392b', '#ffffff'],
  ['#f4f4f2', '#1e3b6e'], ['#111111', '#d9b45a'], ['#2a1033', '#ffe27a'], ['#e9e4d8', '#222222'],
];
export function makeSigns(scene, route, buildings) {
  const list = decode16(D.pois.list), cands = [];
  for (let i = 0; i < list.length; i += 4) {
    const x = list[i] / 2, z = list[i + 1] / 2, kind = list[i + 2] & 15, brand = list[i + 2] >= 16, name = D.pois.names[list[i + 3]];
    const [s, d] = route.closest(x, z); if (d > 45) continue;
    cands.push({ x, z, kind, brand, name, s, pri: (brand ? 0 : 20) + (kind === 0 ? 10 : 0) + d * 0.3 });
  }
  cands.sort((a, b) => a.pri - b.pri);
  const find = facadeFinder(buildings, route), used = new Map(), placed = [];
  for (const c of cands) {
    if (placed.length >= 252) break;
    const f = find(c.x, c.z); if (!f) continue;
    // fit on the wall without overlapping another sign
    const occ = used.get(f.key) || []; let t = f.t;
    const ctx = signCtx; ctx.font = '700 40px Roboto, "Helvetica Neue", Arial, sans-serif';
    const tw = Math.min(472, ctx.measureText(c.name).width) + 40, w = 0.72 * tw / 64;
    if (w > f.L - 0.6) continue;
    t = Math.max(w / 2 + 0.3, Math.min(f.L - w / 2 - 0.3, t));
    if (occ.some(([a, b]) => t + w / 2 > a - 0.4 && t - w / 2 < b + 0.4)) continue;
    occ.push([t - w / 2, t + w / 2]); used.set(f.key, occ);
    placed.push({ ...c, f, t, w, tw, y: Math.min(f.h - 0.7, 4.45) });
  }
  // two 2048x2048 texture atlases, 4 x 32 cells of 512x64
  const g = new THREE.Group(); g.userData.count = placed.length;
  for (let atlas = 0; atlas * 128 < placed.length; atlas++) {
    const cv = document.createElement('canvas'); cv.width = cv.height = 2048; const x = cv.getContext('2d');
    const pos = [], uv = [];
    placed.slice(atlas * 128, atlas * 128 + 128).forEach((p, i) => {
      const cx = (i % 4) * 512, cy = Math.floor(i / 4) * 64, [bg, fg] = SIGN_STYLE[p.kind] || SIGN_STYLE[0];
      x.fillStyle = bg; x.fillRect(cx + 2, cy + 2, p.tw - 4, 60);
      x.strokeStyle = 'rgba(255,255,255,0.25)'; x.lineWidth = 2; x.strokeRect(cx + 4, cy + 4, p.tw - 8, 56);
      x.fillStyle = fg; x.font = '700 40px Roboto, "Helvetica Neue", Arial, sans-serif'; x.textBaseline = 'middle';
      x.fillText(p.name, cx + 20, cy + 33, 472);
      const { a, ux, uz, nx, nz } = p.f, mx = a[0] + ux * p.t + nx * 0.35, mz = a[1] + uz * p.t + nz * 0.35, hw = p.w / 2, h0 = p.y - 0.36, h1 = p.y + 0.36;
      const L = [mx - ux * hw, mz - uz * hw], R = [mx + ux * hw, mz + uz * hw];
      const u0 = cx / 2048, u1 = (cx + p.tw) / 2048, v0 = 1 - (cy + 64) / 2048, v1 = 1 - cy / 2048;
      // seen from the street (outside), text reads left-to-right from R to L along the wall direction
      for (const [P, y, uu, vv] of [[R, h0, u0, v0], [L, h0, u1, v0], [L, h1, u1, v1], [R, h0, u0, v0], [L, h1, u1, v1], [R, h1, u0, v1]]) { pos.push(P[0], y, P[1]); uv.push(uu, vv); }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    const tex = new THREE.CanvasTexture(cv); tex.anisotropy = 4; tex.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, fog: true, color: NEON ? 0xffffff : 0xe8e8e8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    g.add(m);
  }
  scene.add(g);
  return g;
}
const signCtx = document.createElement('canvas').getContext('2d');

// ---------------- public art ----------------
function muralMaterial(seed) {
  return new THREE.ShaderMaterial({
    uniforms: { uSeed: { value: seed }, uFogColor: U.uFogColor, uFogNear: U.uFogNear, uFogFar: U.uFogFar },
    vertexShader: `varying vec2 vUv; varying vec3 vW; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `uniform float uSeed; uniform vec3 uFogColor; uniform float uFogNear, uFogFar; varying vec2 vUv; varying vec3 vW;
      float h(float n){ return fract(sin(n * 91.345 + uSeed * 17.3) * 43758.5453); }
      float hn(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      vec3 P(int k){ // a few hand-picked mural palettes, chosen per wall
        int s = int(floor(h(0.5) * 5.0));
        vec3 a = s == 0 ? vec3(0.95,0.45,0.35) : s == 1 ? vec3(0.93,0.73,0.24) : s == 2 ? vec3(0.36,0.70,0.70) : s == 3 ? vec3(0.85,0.30,0.45) : vec3(0.98,0.60,0.20);
        vec3 b = s == 0 ? vec3(0.16,0.45,0.50) : s == 1 ? vec3(0.13,0.20,0.38) : s == 2 ? vec3(0.96,0.84,0.62) : s == 3 ? vec3(0.20,0.18,0.35) : vec3(0.15,0.38,0.55);
        vec3 c = s == 0 ? vec3(0.98,0.88,0.70) : s == 1 ? vec3(0.85,0.40,0.30) : s == 2 ? vec3(0.90,0.42,0.33) : s == 3 ? vec3(0.98,0.80,0.40) : vec3(0.95,0.92,0.85);
        vec3 d = s == 0 ? vec3(0.30,0.22,0.40) : s == 1 ? vec3(0.55,0.75,0.65) : s == 2 ? vec3(0.20,0.25,0.30) : s == 3 ? vec3(0.40,0.70,0.80) : vec3(0.80,0.25,0.30);
        return k == 0 ? a : k == 1 ? b : k == 2 ? c : d;
      }
      void main(){
        vec2 p = vUv * vec2(2.0, 1.0);
        vec3 col = mix(P(1), P(3), smoothstep(0.0, 1.0, p.y + 0.2 * sin(p.x * 2.0 + h(1.0) * 6.0)));
        float ink = 1.0;
        // flowing bands
        for (int i = 0; i < 3; i++) { float fi = float(i);
          float y0 = 0.2 + 0.25 * fi + 0.12 * sin(p.x * (2.0 + h(fi + 2.0) * 3.0) + h(fi + 3.0) * 6.28);
          float dd = p.y - y0, e = fwidth(dd) + 0.004;
          float band = smoothstep(-0.07 - e, -0.07 + e, dd) * (1.0 - smoothstep(0.07 - e, 0.07 + e, dd));
          col = mix(col, P(int(mod(fi, 3.0)) == 0 ? 0 : 2), band);
          ink = min(ink, smoothstep(0.0, 0.012 + e, abs(abs(dd) - 0.07)));
        }
        // big circles / suns / flowers
        for (int i = 0; i < 5; i++) { float fi = float(i);
          vec2 c = vec2(0.2 + h(fi + 10.0) * 1.6, 0.15 + h(fi + 20.0) * 0.7); float r = 0.08 + 0.2 * h(fi + 30.0);
          float d = length(p - c), e = fwidth(d) + 0.003;
          col = mix(col, P(int(floor(h(fi + 40.0) * 4.0))), 1.0 - smoothstep(r - e, r + e, d));
          ink = min(ink, smoothstep(0.0, 0.012 + e, abs(d - r)));
          float petals = smoothstep(0.6, 0.9, sin(atan(p.y - c.y, p.x - c.x) * 6.0)) * step(d, r * 0.6) * step(0.5, h(fi + 50.0));
          col = mix(col, P(2), petals);
        }
        col = mix(vec3(0.08, 0.07, 0.09), col, ink);                 // dark outlines
        col *= 0.92 + 0.08 * hn(floor(vUv * vec2(260.0, 130.0)));     // brushed paint texture
        float frame = step(0.012, vUv.x) * step(vUv.x, 0.988) * step(0.02, vUv.y) * step(vUv.y, 0.98);
        col = mix(col * 0.6, col, frame);
        float dist = length(vW - cameraPosition);
        gl_FragColor = vec4(mix(col, uFogColor, smoothstep(uFogNear, uFogFar, dist)), 1.0);
      }`,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
}
const lam = c => NEON ? new THREE.MeshBasicMaterial({ color: c }) : new THREE.MeshLambertMaterial({ color: c });
function sculpture(kind, seed) {
  const g = new THREE.Group(), r = n => fract(Math.sin((seed + n) * 12.9898) * 43758.5453);
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.9, 1.4), lam(0x9a968e)); plinth.position.y = 0.45; g.add(plinth);
  const metal = [0xb5652b, 0x9aa3aa, 0xd23b22, 0x2a6fd0, 0xe8b830, 0xd04a9a, 0x2f9a6a][Math.floor(r(1) * 7)];
  if (kind === 'statue') { // figure on a pedestal
    const bronze = lam(0x5b4a33);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.36, 1.5, 8), bronze); body.position.y = 1.7; g.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), bronze); head.position.y = 2.65; g.add(head);
    plinth.scale.set(1, 1.3, 1); plinth.position.y = 0.6;
  } else if (kind === 'light') {
    const glow = new THREE.MeshBasicMaterial({ color: new THREE.Color().setHSL(r(2), 0.8, 0.6) });
    for (let i = 0; i < 3; i++) { const ring = new THREE.Mesh(new THREE.TorusGeometry(1.0 + i * 0.35, 0.06, 6, 30), glow); ring.position.y = 2.6; ring.rotation.set(r(3 + i) * 3, r(6 + i) * 3, 0); g.add(ring); }
  } else {
    const m = lam(metal), t = Math.floor(r(9) * 3);
    const mesh = t === 0 ? new THREE.Mesh(new THREE.TorusKnotGeometry(0.8, 0.22, 48, 6, 2, 3), m)
      : t === 1 ? new THREE.Mesh(new THREE.IcosahedronGeometry(1.0, 0), m) : new THREE.Mesh(new THREE.BoxGeometry(0.5, 3.2, 0.5), m);
    mesh.position.y = t === 2 ? 2.5 : 2.1; if (t === 2) mesh.rotation.z = (r(4) - 0.5) * 0.6; mesh.rotation.y = r(5) * 6; g.add(mesh);
    if (t === 2) { const m2 = mesh.clone(); m2.position.x = 0.5; m2.rotation.z = -mesh.rotation.z; m2.scale.y = 0.7; g.add(m2); }
  }
  return g;
}
const fract = x => x - Math.floor(x);

export function makeArt(scene, route, buildings, textSprite) {
  const find = facadeFinder(buildings, route), out = [];
  D.art.forEach((a, i) => {
    const [s, d] = route.closest(a.x, a.z); if (d > 70) return;
    const item = { ...a, s, d, seed: i * 0.137 };
    if (a.kind === 'mural') {
      const f = find(a.x, a.z, 40); if (!f) return;
      const w = Math.min(14, f.L - 1), h = Math.min(f.h - 1, 7); if (w < 4 || h < 2.5) return;
      const geo = new THREE.PlaneGeometry(w, h), m = new THREE.Mesh(geo, muralMaterial(i * 1.37));
      m.position.set(f.a[0] + f.ux * f.L / 2 + f.nx * 0.3, 0.4 + h / 2, f.a[1] + f.uz * f.L / 2 + f.nz * 0.3);
      m.rotation.y = Math.atan2(f.nx, f.nz); scene.add(m); item.obj = m;
    } else {
      if (d < 5) return; // never in the rider's way
      const g = sculpture(a.kind, i); g.position.set(a.x, 0, a.z); g.rotation.y = i; g.scale.setScalar(a.kind === 'statue' ? 1.3 : 1.8); scene.add(g); item.obj = g;
    }
    const lbl = textSprite(a.title.length > 34 ? a.title.slice(0, 32) + '..' : a.title, { scale: 7, size: 60, color: NEON ? '#ff9de6' : '#ffe9a8' });
    lbl.position.copy(item.obj.position); lbl.position.y = a.kind === 'mural' ? item.obj.position.y + 4.5 : 8; scene.add(lbl); item.lbl = lbl;
    out.push(item);
  });
  return out;
}

// ---------------- raccoons ----------------
function boxGeo(list) {
  const pos = [], nrm = [], col = [];
  for (const [w, h, l, x, y, z, c] of list) {
    const g = new THREE.BoxGeometry(w, h, l).toNonIndexed(); g.translate(x, y, z);
    pos.push(...g.attributes.position.array); nrm.push(...g.attributes.normal.array);
    const cc = new THREE.Color(c); for (let i = 0; i < g.attributes.position.count; i++) col.push(cc.r, cc.g, cc.b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}
function raccoonGeo() { // faces -z
  const G = 0x77726c, D2 = 0x3a3835, L = 0xcfcac2, K = 0x141414;
  const parts = [
    [0.34, 0.26, 0.6, 0, 0.3, 0, G],               // body
    [0.26, 0.22, 0.24, 0, 0.36, -0.38, G],          // head
    [0.27, 0.07, 0.1, 0, 0.38, -0.47, K],           // mask
    [0.1, 0.08, 0.12, 0, 0.31, -0.54, L],           // snout
    [0.07, 0.09, 0.04, -0.09, 0.51, -0.36, D2], [0.07, 0.09, 0.04, 0.09, 0.51, -0.36, D2],
  ];
  for (let i = 0; i < 6; i++) parts.push([0.13, 0.13, 0.1, 0, 0.32 + i * 0.015, 0.35 + i * 0.1, i % 2 ? K : L]); // ringed tail
  for (const [x, z] of [[-0.12, -0.2], [0.12, -0.2], [-0.12, 0.2], [0.12, 0.2]]) parts.push([0.08, 0.2, 0.08, x, 0.1, z, D2]);
  return boxGeo(parts);
}
const binGeo = () => boxGeo([[0.6, 0.9, 0.7, 0, 0.45, 0, 0x2f7d3b], [0.64, 0.08, 0.74, 0, 0.94, 0, 0x26262a]]);

export class Raccoons {
  constructor(scene, walks, onRoad = () => false, n = 10) {
    this.onRoad = onRoad;
    this.walks = walks.filter(r => r.cls <= 1 || r.cls === 4);
    const mat = NEON ? new THREE.MeshBasicMaterial({ vertexColors: true }) : new THREE.MeshLambertMaterial({ vertexColors: true });
    this.mesh = new THREE.InstancedMesh(raccoonGeo(), mat, n); this.bins = new THREE.InstancedMesh(binGeo(), mat, n);
    for (const m of [this.mesh, this.bins]) { m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; scene.add(m); }
    this.list = Array.from({ length: n }, () => ({ alive: false }));
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.up = new THREE.Vector3(0, 1, 0); this.tmp = { x: 0, z: 0 }; this.d = { x: 0, z: 0 };
    this.spotted = 0;
  }
  update(dt, rider, onSpot) {
    const px = rider.position.x, pz = rider.position.z, zero = new THREE.Matrix4().makeScale(0, 0, 0);
    let spawns = 1;
    this.list.forEach((r, i) => {
      if (!r.alive) {
        if (spawns-- <= 0 || !this.walks.length) { this.mesh.setMatrixAt(i, zero); this.bins.setMatrixAt(i, zero); return; }
        const w = this.walks[Math.floor(Math.random() * this.walks.length)], [s0, d0] = w.closest(px, pz);
        if (d0 > 160) { this.mesh.setMatrixAt(i, zero); this.bins.setMatrixAt(i, zero); return; }
        Object.assign(r, { alive: true, w, s: Math.max(3, Math.min(w.len - 3, s0 + 40 + Math.random() * 140)), side: (w.cls === 4 ? 3.2 : 5.4) * (Math.random() < 0.5 ? 1 : -1),
          dir: Math.random() < 0.5 ? 1 : -1, v: 0, timer: 1 + Math.random() * 3, seen: false, cross: Math.random() < 0.25, crossT: 0 });
        r.w.pos(r.s, this.tmp); r.w.dir(r.s, this.d); // the green bin it came from stays put
        r.bx = this.tmp.x - this.d.z * r.side * 1.12; r.bz = this.tmp.z + this.d.x * r.side * 1.12; r.byaw = Math.atan2(this.d.x, this.d.z);
        if (this.onRoad(r.bx, r.bz) || this.onRoad(this.tmp.x - this.d.z * r.side, this.tmp.z + this.d.x * r.side)) { r.alive = false; this.mesh.setMatrixAt(i, zero); this.bins.setMatrixAt(i, zero); return; } // bins live on the sidewalk
      }
      // behaviour: rummage, scurry, (sometimes) dash across the road in front of you
      r.timer -= dt;
      if (r.timer <= 0) { r.v = r.v ? 0 : 1.4 + Math.random() * 1.2; r.timer = r.v ? 1 + Math.random() * 2 : 1.5 + Math.random() * 3; }
      r.s = Math.max(1, Math.min(r.w.len - 1, r.s + r.v * r.dir * dt));
      r.w.pos(r.s, this.tmp); r.w.dir(r.s, this.d);
      let side = r.side, yaw = Math.atan2(-this.d.x * r.dir, -this.d.z * r.dir);
      const dist = Math.hypot(this.tmp.x - px, this.tmp.z - pz);
      if (r.cross && dist < 45) { r.crossT = Math.min(1, r.crossT + dt * 0.35); side = r.side * (1 - 2 * r.crossT); yaw += Math.sign(r.side) * Math.PI / 2 * (r.crossT < 1 ? 1 : 0); }
      const x = this.tmp.x - this.d.z * side, z = this.tmp.z + this.d.x * side;
      if (!r.seen && Math.hypot(x - px, z - pz) < 14) { r.seen = true; this.spotted++; onSpot && onSpot(this.spotted); }
      if (dist > 220) { r.alive = false; }
      const hop = r.v ? Math.abs(Math.sin(performance.now() / 90 + i)) * 0.04 : 0;
      this.q.setFromAxisAngle(this.up, yaw);
      this.m.compose(v3.set(x, hop, z), this.q, new THREE.Vector3(1, 1, 1)); this.mesh.setMatrixAt(i, this.m);
      this.q.setFromAxisAngle(this.up, r.byaw);
      this.m.compose(v3.set(r.bx, 0, r.bz), this.q, new THREE.Vector3(1, 1, 1)); this.bins.setMatrixAt(i, this.m);
    });
    this.mesh.instanceMatrix.needsUpdate = true; this.bins.instanceMatrix.needsUpdate = true;
  }
}
