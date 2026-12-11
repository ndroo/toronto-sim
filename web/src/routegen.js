// Picks a fresh ride every time: random landmark-to-landmark route through the real street graph,
// preferring Toronto's bike network, with per-ride cost jitter + a random via point so routes vary.

export function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const decode16 = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Int16Array(u.buffer); };

let G = null;
function graph(D) {
  if (G) return G;
  const nd = decode16(D.graph.nodes), n = nd.length / 2;
  const nx = new Float32Array(n), nz = new Float32Array(n);
  for (let i = 0; i < n; i++) { nx[i] = nd[2 * i] / 2; nz[i] = nd[2 * i + 1] / 2; }
  const adj = Array.from({ length: n }, () => []);
  const E = D.graph.edges.map(([a, b, f, flags, name, ...g], i) => {
    const geom = []; for (let k = 0; k < g.length; k += 2) geom.push([g[k] / 2, g[k + 1] / 2]);
    const pts = [[nx[a], nz[a]], ...geom, [nx[b], nz[b]]];
    let len = 0; for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    const e = { a, b, f: f / 100, oneway: !!(flags & 1), bike: !!(flags & 2), cls: flags >> 2, name, pts, len };
    adj[a].push([b, i, 1]); adj[b].push([a, i, e.oneway ? 1.8 : 1]); // contraflow allowed at a penalty (it's a game)
    return e;
  });
  return (G = { n, nx, nz, adj, E });
}

function nearest(g, x, z, maxD = 160) {
  let best = -1, bd = maxD * maxD;
  for (let i = 0; i < g.n; i++) { const d = (g.nx[i] - x) ** 2 + (g.nz[i] - z) ** 2; if (d < bd && g.adj[i].length) { bd = d; best = i; } }
  return best;
}

// srcs: [[node, initialCost], ...] (multi-source, so a ride can start mid-block)
function dijkstra(g, srcs, dst, cost) {
  const D = new Float64Array(g.n).fill(Infinity), prev = new Int32Array(g.n).fill(-1), pe = new Int32Array(g.n).fill(-1);
  const heap = [];
  const push = x => { heap.push(x); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  const isSrc = new Set();
  for (const [s0, c0] of srcs) { if (c0 < D[s0]) { D[s0] = c0; push([c0, s0]); } isSrc.add(s0); }
  while (heap.length) {
    const [d, u] = pop(); if (d > D[u]) continue; if (u === dst) break;
    for (const [v, ei, pen] of g.adj[u]) { const nd = d + cost(ei) * pen; if (nd < D[v]) { D[v] = nd; prev[v] = u; pe[v] = ei; push([nd, v]); } }
  }
  if (!isFinite(D[dst])) return null;
  const path = []; let v = dst; while (prev[v] >= 0 && !(isSrc.has(v) && D[v] === srcs.find(s => s[0] === v)?.[1])) { path.push([prev[v], v, pe[v]]); v = prev[v]; }
  return { path: path.reverse(), from: v, cost: D[dst] };
}

// nearest point on any street to (x, z): { ei, k (segment index), t, p:[x,z], d }
function nearestOnStreet(g, x, z) {
  let best = null;
  g.E.forEach((e, ei) => {
    if (e.cls === 5) return;
    for (let k = 1; k < e.pts.length; k++) {
      const a = e.pts[k - 1], b = e.pts[k], dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / L2)), px = a[0] + dx * t, pz = a[1] + dz * t, d = Math.hypot(x - px, z - pz);
      if (!best || d < best.d) best = { ei, k, t, p: [px, pz], d };
    }
  });
  return best;
}
// a place a ride can start or end: either a graph node, or a point part-way along a street
function anchor(g, x, z, name) {
  const ns = nearestOnStreet(g, x, z), e = g.E[ns.ei];
  const toA = [ns.p, ...e.pts.slice(0, ns.k).reverse()], toB = [ns.p, ...e.pts.slice(ns.k)];
  const len = pts => { let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return L; };
  return { name, x, z, p: ns.p, ei: ns.ei, ends: [[e.a, len(toA), toA], [e.b, len(toB), toB]] };
}

// Offline address lookup in the City of Toronto address points bundled with the app.
export function findAddress(D, text) {
  const m = /^\s*(\d+[a-z]?)\s+(.+?)\s*(,.*)?$/i.exec(text || ''); if (!m) return null;
  const num = m[1].toUpperCase(), want = m[2].toLowerCase().replace(/\./g, '')
    .replace(/\bstreet\b/, 'st').replace(/\bavenue\b/, 'ave').replace(/\broad\b/, 'rd').replace(/\bboulevard\b/, 'blvd').replace(/\bcrescent\b/, 'cres').replace(/\bdrive\b/, 'dr').replace(/\bplace\b/, 'pl').replace(/\bterrace\b/, 'terr').replace(/\btoronto\b|\bon\b|\bontario\b/g, '').trim();
  let street = Object.keys(D.addresses).find(s => s.toLowerCase() === want)
    || Object.keys(D.addresses).find(s => s.toLowerCase().startsWith(want))
    || Object.keys(D.addresses).find(s => s.toLowerCase().split(' ')[0] === want.split(' ')[0]);
  if (!street) return null;
  for (const rec of D.addresses[street].split(';')) { const [n, x, z] = rec.split(','); if (n.toUpperCase() === num) return { label: `${n} ${street}`, x: x / 2, z: z / 2 }; }
  return { label: null, street };
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function resample(pts, step) {
  const out = [pts[0]]; let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = dist(a, b); if (L < 1e-6) continue; let t = step - carry;
    while (t <= L) { out.push([a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L]); t += step; }
    carry = L - (t - step);
  }
  out.push(pts[pts.length - 1]); return out;
}

// opts: { seed, km, start: { kind: 'home'|'random'|'place', x, z, name }, loop }
// Returns { flat:[x,z,...], from, to, streets:[...], km, seed, startPoint:{x,z,name} }
export function makeRoute(D, { seed = Date.now(), km = 6, start = { kind: 'random' }, loop = false } = {}) {
  const g = graph(D);
  const lms = D.landmarks.map(l => ({ ...l, node: nearest(g, l.x, l.z) })).filter(l => l.node >= 0);
  for (let attempt = 0; attempt < 16; attempt++) {
    const r = rng(seed + attempt * 7919);
    // ---- start ----
    let S;
    if (start.kind === 'home' || start.kind === 'place') S = { name: start.name, x: start.x, z: start.z };
    else { // random point on a real street (not trails / service roads)
      let e; do e = g.E[Math.floor(r() * g.E.length)]; while (e.cls < 1 || e.cls > 3 || e.len < 40);
      const p = e.pts[Math.floor(e.pts.length / 2)];
      const near = lms.reduce((b, l) => { const d = Math.hypot(l.x - p[0], l.z - p[1]); return d < b[1] ? [l, d] : b; }, [null, 1e9]);
      S = { name: `${D.names[e.name] || 'a side street'}${near[1] < 600 ? ' near ' + near[0].name : ''}`, x: p[0], z: p[1] };
    }
    const A = anchor(g, S.x, S.z, S.name);
    // ---- destination ----
    const want = km * 1000 / 1.2;
    let B, vias = [];
    const dx0 = Math.cos(r() * 6.283), dz0 = Math.sin(r() * 6.283);
    if (loop) {
      const R = km * 1000 / 4.6, a0 = Math.atan2(dz0, dx0), spread = 0.9 + r() * 0.5;
      for (const a of [a0 - spread / 2, a0 + spread / 2]) { const v = nearest(g, A.p[0] + Math.cos(a) * R, A.p[1] + Math.sin(a) * R, 450); if (v >= 0) vias.push(v); }
      if (vias.length < 2) continue;
      B = A;
    } else {
      const cands = lms.map(l => ({ l, d: Math.hypot(l.x - A.x, l.z - A.z) })).filter(c => c.d > 300 && Math.abs(c.d - want) < want * 0.35);
      if (!cands.length) continue;
      const L = cands[Math.floor(r() * cands.length)].l;
      B = anchor(g, L.x, L.z, L.name);
      const mx = (A.p[0] + B.p[0]) / 2, mz = (A.p[1] + B.p[1]) / 2, dx = B.p[0] - A.p[0], dz = B.p[1] - A.p[1], len = Math.hypot(dx, dz) || 1;
      const side = (r() < 0.5 ? -1 : 1) * (0.12 + r() * 0.22) * len, along = (r() - 0.5) * 0.3 * len;
      const v = nearest(g, mx + dx / len * along - dz / len * side, mz + dz / len * along + dx / len * side, 400);
      if (v >= 0) vias.push(v);
    }
    // ---- legs ----
    const jitter = new Float32Array(g.E.length); for (let i = 0; i < jitter.length; i++) jitter[i] = 0.75 + r() * 0.85;
    const used = new Uint8Array(g.E.length);
    const cost = ei => { const e = g.E[ei]; return e.len * e.f * jitter[ei] * (used[ei] ? 5 : 1); };
    let pts = [], ok = true, srcs = A.ends.map(([n, c]) => [n, c]), first = true;
    const byName = new Map();
    const walk = res => { for (const [u, v, ei] of res.path) { const e = g.E[ei], seg = e.a === u ? e.pts : [...e.pts].reverse(); pts.push(...seg.slice(1)); used[ei] = 1; const nm = D.names[e.name]; if (nm) byName.set(nm, (byName.get(nm) || 0) + e.len); } };
    for (const target of [...vias, 'END']) {
      let res;
      if (target === 'END') {
        // finish part-way along B's street: run to whichever end of that street is cheaper
        const opts = B.ends.map(([n, c, tail]) => { const rr = dijkstra(g, srcs, n, cost); return rr ? { rr, tot: c, tail } : null; }).filter(Boolean);
        if (!opts.length) { ok = false; break; }
        const best = opts.reduce((a, b) => (a.rr.cost + a.tot < b.rr.cost + b.tot ? a : b));
        res = best.rr; if (first) pts.push(...A.ends.find(e => e[0] === res.from)[2]); walk(res);
        pts.push(...[...best.tail].reverse());
      } else {
        res = dijkstra(g, srcs, target, cost); if (!res) { ok = false; break; }
        if (first) pts.push(...A.ends.find(e => e[0] === res.from)[2]);
        walk(res);
      }
      first = false; srcs = [[target, 0]];
    }
    if (!ok || pts.length < 2) continue;
    for (let changed = true; changed;) { // drop back-and-forth spikes (dead-end via points)
      changed = false;
      for (let i = 1; i + 1 < pts.length; i++) if (dist(pts[i - 1], pts[i + 1]) < 1.5) { pts.splice(i, 2); changed = true; break; }
    }
    pts = resample(pts, 2);
    for (let pass = 0; pass < 2; pass++) { // light smoothing: enough for a calm camera, not enough to cut corners
      const k = 3; pts = pts.map((p, i) => { let sx = 0, sz = 0, n = 0; for (let j = Math.max(0, i - k); j <= Math.min(pts.length - 1, i + k); j++) { sx += pts[j][0]; sz += pts[j][1]; n++; } return [sx / n, sz / n]; });
    }
    pts = resample(pts, 4);
    let len = 0; for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
    if (len < km * 1000 * 0.55 || len > km * 1000 * 1.7) continue;
    const streets = [...byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n);
    return { flat: pts.flatMap(p => [+p[0].toFixed(1), +p[1].toFixed(1)]), from: A.name, to: loop ? A.name : B.name, loop, streets, km: len / 1000, seed, startPoint: { x: S.x, z: S.z, name: S.name } };
  }
  return null;
}
