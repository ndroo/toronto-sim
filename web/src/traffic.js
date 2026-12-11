// Cars and pedestrians on the real streets around the rider.
// Everything is instanced (3-4 draw calls total) and only lives within ~300 m of the rider.
import * as THREE from 'three';
import { D, NEON, Route, ROAD_W, routeDist, makeStreetcar } from './world.js';

// merge a few coloured boxes into one non-indexed geometry with vertex colours
function boxes(list) {
  const pos = [], nrm = [], col = [];
  for (const [w, h, l, x, y, z, c] of list) {
    const g = new THREE.BoxGeometry(w, h, l).toNonIndexed(); g.translate(x, y, z);
    pos.push(...g.attributes.position.array); nrm.push(...g.attributes.normal.array);
    const cc = new THREE.Color(c); for (let i = 0; i < g.attributes.position.count; i++) col.push(cc.r, cc.g, cc.b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}
const mat = () => NEON ? new THREE.MeshBasicMaterial({ vertexColors: true }) : new THREE.MeshLambertMaterial({ vertexColors: true });

// body paint comes from the per-instance colour; glass/tyres/lights are dark or fixed so they barely tint
function carGeometry() {
  const W = 0xffffff, G = 0x1c242b, T = 0x111111;
  return boxes([
    [1.82, 0.62, 4.4, 0, 0.62, 0, W],          // body
    [1.66, 0.55, 2.3, 0, 1.2, 0.25, G],         // cabin glass
    [1.60, 0.08, 2.1, 0, 1.5, 0.25, W],         // roof
    [0.24, 0.62, 0.62, -0.83, 0.32, -1.4, T], [0.24, 0.62, 0.62, 0.83, 0.32, -1.4, T],
    [0.24, 0.62, 0.62, -0.83, 0.32, 1.4, T], [0.24, 0.62, 0.62, 0.83, 0.32, 1.4, T],
    [0.4, 0.14, 0.05, -0.6, 0.72, -2.21, 0xfff4d0], [0.4, 0.14, 0.05, 0.6, 0.72, -2.21, 0xfff4d0],
    [0.4, 0.14, 0.05, -0.6, 0.75, 2.21, 0xc01515], [0.4, 0.14, 0.05, 0.6, 0.75, 2.21, 0xc01515],
  ]);
}
const CAR_COLORS = [0xf2f2f2, 0xd9d9d9, 0x1a1a1a, 0x2b2f33, 0x8d939a, 0x9aa3ab, 0x7a1d1d, 0x1d3a6b, 0x2f5d8a, 0x31463a, 0xb7a57a, 0xc9c1b0, 0xe8e8e8, 0x404448];

function personParts() {
  return {
    torso: boxes([[0.42, 0.62, 0.24, 0, 1.18, 0, 0xffffff], [0.12, 0.55, 0.12, -0.27, 1.15, 0, 0xffffff], [0.12, 0.55, 0.12, 0.27, 1.15, 0, 0xffffff]]),
    legs: boxes([[0.16, 0.86, 0.18, -0.1, 0.43, 0, 0xffffff], [0.16, 0.86, 0.18, 0.1, 0.43, 0, 0xffffff]]),
    head: boxes([[0.22, 0.25, 0.23, 0, 1.64, 0, 0xffffff]]),
  };
}
const SHIRTS = [0x2a2a2a, 0x1f3550, 0x6b1e1e, 0xd8d2c4, 0x37543c, 0x8a6a2a, 0x4a3a6a, 0xe0e0e0, 0x5a5f66, 0xb04a2a, 0x2a6a8a];
const PANTS = [0x1c1f26, 0x2a3348, 0x3a3a3a, 0x5a4a3a, 0x15161a];
const SKIN = [0xf1c7a3, 0xe0ac85, 0xc68e66, 0x8d5a3b, 0x5c3a28, 0xd9a57f];

export class Traffic {
  constructor(scene, route, { cars = 34, people = 110, trams = [] } = {}) {
    this.route = route;
    // street centrelines near the ride
    this.roads = []; this.walks = [];
    for (const r of D.roads) {
      const cls = r[0]; if (cls === 5) continue;
      let near = false; for (let k = 1; k < r.length && !near; k += 6) if (routeDist(r[k] / 2, r[k + 1] / 2) < 450) near = true;
      if (!near) continue;
      const flat = []; for (let k = 1; k < r.length; k++) flat.push(r[k] / 2);
      const rt = new Route(flat); if (rt.len < 25) continue;
      rt.cls = cls; rt.ow = r.ow;
      if (cls >= 1 && cls <= 3) this.roads.push(rt);
      this.walks.push(rt);
    }
    // road-surface lookup so sidewalk walkers never stand in a traffic lane
    this.rh = new Map();
    for (const r of this.walks) if (r.cls >= 1 && r.cls <= 3) for (let i = 1; i < r.n; i++) {
      const a = [r.x[i - 1], r.z[i - 1]], b = [r.x[i], r.z[i]], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 20) + 1;
      for (let k = 0; k <= n; k++) { const key = `${Math.floor((a[0] + (b[0] - a[0]) * k / n) / 20)},${Math.floor((a[1] + (b[1] - a[1]) * k / n) / 20)}`; if (!this.rh.has(key)) this.rh.set(key, []); this.rh.get(key).push([a, b, ROAD_W[r.cls] / 2 + 0.6]); }
    }
    // cars
    this.carMesh = new THREE.InstancedMesh(carGeometry(), mat(), cars);
    this.carMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.cars = [];
    const c = new THREE.Color();
    for (let i = 0; i < cars; i++) {
      this.carMesh.setColorAt(i, c.setHex(CAR_COLORS[i % CAR_COLORS.length]));
      this.cars.push({ alive: false, big: i % 9 === 0 });
    }
    this.carMesh.frustumCulled = false; scene.add(this.carMesh);
    // people
    const P = personParts();
    this.pp = ['torso', 'legs', 'head'].map(k => { const m = new THREE.InstancedMesh(P[k], mat(), people); m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; scene.add(m); return m; });
    this.people = [];
    for (let i = 0; i < people; i++) {
      this.pp[0].setColorAt(i, c.setHex(SHIRTS[(i * 7) % SHIRTS.length])); this.pp[1].setColorAt(i, c.setHex(PANTS[(i * 3) % PANTS.length])); this.pp[2].setColorAt(i, c.setHex(SKIN[(i * 5) % SKIN.length]));
      this.people.push({ alive: false, ph: Math.random() * 6.28, h: 0.92 + Math.random() * 0.14 });
    }
    // streetcars: chain OSM track pieces end-to-end into long lines, then run a few cars near the rider
    const chains = [], used = new Set(), key = p => `${Math.round(p[0] / 3)},${Math.round(p[1] / 3)}`;
    const starts = new Map(); trams.forEach((t, i) => { const k = key(t[0]); if (!starts.has(k)) starts.set(k, []); starts.get(k).push(i); });
    trams.forEach((t, i) => {
      if (used.has(i)) return; used.add(i); const pts = [...t];
      for (let guard = 0; guard < 400; guard++) {
        const nxt = (starts.get(key(pts[pts.length - 1])) || []).find(j => !used.has(j)); if (nxt == null) break;
        used.add(nxt); pts.push(...trams[nxt].slice(1));
      }
      if (pts.length > 1) chains.push(pts);
    });
    this.trams = chains.map(pts => new Route(pts.flat())).filter(r => r.len > 150);
    this.streetcars = [0, 1, 2, 3].map(() => { const m = makeStreetcar(); m.visible = false; scene.add(m); return { m, alive: false }; });
    this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.v = new THREE.Vector3(); this.sc = new THREE.Vector3(); this.up = new THREE.Vector3(0, 1, 0);
    this.tmp = { x: 0, z: 0 }; this.d = { x: 0, z: 0 };
  }

  // put an agent somewhere 50..260 m from the rider, along a street that passes nearby
  spawn(a, list, px, pz, minD = 55, maxD = 260) {
    for (let tries = 0; tries < 6; tries++) {
      const r = list[Math.floor(Math.random() * list.length)]; if (!r) return false;
      const [s0, d0] = r.closest(px, pz); if (d0 > maxD) continue;
      const s = Math.max(5, Math.min(r.len - 5, s0 + (Math.random() - 0.5) * 2 * maxD));
      const p = r.pos(s, this.tmp); const d = Math.hypot(p.x - px, p.z - pz);
      if (d < minD || d > maxD + 40) continue;
      a.r = r; a.s = s; a.alive = true; return true;
    }
    return false;
  }

  onRoad(x, z) {
    for (let gx = -1; gx <= 1; gx++) for (let gz = -1; gz <= 1; gz++) for (const [a, b, hw] of this.rh.get(`${Math.floor(x / 20) + gx},${Math.floor(z / 20) + gz}`) || []) {
      const dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1e-9, t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / L2));
      if (Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz) < hw) return true;
    }
    return false;
  }

  update(dt, rider, riderV, riderDir, ghost) {
    const px = rider.position.x, pz = rider.position.z;
    // ---- cars ----
    let spawns = 3;
    for (const car of this.cars) {
      if (!car.alive) {
        if (spawns-- > 0 && this.spawn(car, this.roads, px, pz)) {
          car.cruise = 8 + Math.random() * 6; car.v = car.cruise;
          const w = ROAD_W[car.r.cls];
          if (car.r.ow) { car.dir = 1; car.side = (Math.random() < 0.5 ? -1 : 1) * w / 4; }   // one-way: right direction, either lane
          else { car.dir = Math.random() < 0.5 ? 1 : -1; car.side = car.r.cls === 3 && Math.random() < 0.5 ? w / 2 - 3.4 : Math.min(2.0, w / 4 + 0.2); }
        }
        continue;
      }
      car.r.pos(car.s, this.tmp); car.r.dir(car.s, this.d);
      const fx = this.d.x * car.dir, fz = this.d.z * car.dir;
      car.x = this.tmp.x - this.d.z * car.side * car.dir; car.z = this.tmp.z + this.d.x * car.side * car.dir;
      car.fx = fx; car.fz = fz;
    }
    for (const car of this.cars) {
      if (!car.alive || car.x === undefined) continue;
      // brake for the rider, the ghost and slower cars ahead in roughly the same direction
      let target = car.cruise;
      const check = (ox, oz, ov, hx, hz, len) => {
        const rx = ox - car.x, rz = oz - car.z, along = rx * car.fx + rz * car.fz, lat = Math.abs(rx * car.fz - rz * car.fx);
        if (along > 0 && along < 14 + len && lat < 1.9 && (hx * car.fx + hz * car.fz) > 0.3) target = Math.min(target, along < 5 + len ? 0 : Math.max(0, ov - 0.3));
      };
      check(px, pz, riderV, riderDir.x, riderDir.z, 1);
      if (ghost) check(ghost.position.x, ghost.position.z, riderV, riderDir.x, riderDir.z, 1);
      for (const o of this.cars) if (o !== car && o.alive) check(o.x, o.z, o.v, o.fx, o.fz, 3.5);
      car.v += Math.max(-7 * dt, Math.min(2.5 * dt, target - car.v));
      car.s += car.v * car.dir * dt;
      const far = Math.hypot(car.x - px, car.z - pz) > 330;
      if (car.s < 2 || car.s > car.r.len - 2 || far) { car.alive = false; car.x = undefined; }
    }
    const sc = this.sc;
    this.cars.forEach((car, i) => {
      if (!car.alive || car.x === undefined) { this.m.makeScale(0, 0, 0); this.carMesh.setMatrixAt(i, this.m); return; }
      this.q.setFromAxisAngle(this.up, Math.atan2(-car.fx, -car.fz));
      sc.set(car.big ? 1.15 : 1, car.big ? 1.45 : 1, car.big ? 1.35 : 1);
      this.m.compose(this.v.set(car.x, 0, car.z), this.q, sc); this.carMesh.setMatrixAt(i, this.m);
    });
    this.carMesh.instanceMatrix.needsUpdate = true;

    // ---- streetcars ----
    for (const sc of this.streetcars) {
      if (!sc.alive) { if (this.trams.length && this.spawn(sc, this.trams, px, pz, 80, 320)) { sc.v = 8; sc.cruise = 7 + Math.random() * 3; sc.m.visible = true; } else continue; }
      sc.r.pos(sc.s, this.tmp); sc.r.dir(sc.s, this.d);
      const rx = px - this.tmp.x, rz = pz - this.tmp.z, along = rx * this.d.x + rz * this.d.z, lat = Math.abs(rx * this.d.z - rz * this.d.x);
      const target = along > 0 && along < 30 && lat < 2.4 ? Math.max(0, riderV - 0.5) : sc.cruise;
      sc.v += Math.max(-4 * dt, Math.min(1.2 * dt, target - sc.v));
      sc.s += sc.v * dt;
      sc.m.position.set(this.tmp.x, 0, this.tmp.z); sc.m.rotation.y = Math.atan2(-this.d.x, -this.d.z);
      if (sc.s > sc.r.len - 16 || Math.hypot(rx, rz) > 480) { sc.alive = false; sc.m.visible = false; }
    }

    // ---- pedestrians ----
    spawns = 4;
    this.people.forEach((p, i) => {
      if (!p.alive) {
        if (spawns-- > 0 && this.spawn(p, this.walks, px, pz, 40, 200)) {
          p.dir = Math.random() < 0.5 ? 1 : -1; p.v = 1.1 + Math.random() * 0.5;
          p.side = (ROAD_W[p.r.cls] / 2 + 1.2 + Math.random() * 1.6) * (Math.random() < 0.5 ? 1 : -1);
          if (p.r.cls === 4) p.side = Math.sign(p.side) * (ROAD_W[4] / 2 + 1.8);
          p.r.pos(p.s, this.tmp); p.r.dir(p.s, this.d);
          if (p.r.cls === 0 || this.onRoad(this.tmp.x - this.d.z * p.side, this.tmp.z + this.d.x * p.side)) { p.alive = false; this.m.makeScale(0, 0, 0); for (const m of this.pp) m.setMatrixAt(i, this.m); return; }
        } else { this.m.makeScale(0, 0, 0); for (const m of this.pp) m.setMatrixAt(i, this.m); return; }
      }
      p.s += p.v * p.dir * dt; p.ph += dt * p.v * 5.5;
      p.r.pos(p.s, this.tmp); p.r.dir(p.s, this.d);
      const x = this.tmp.x - this.d.z * p.side, z = this.tmp.z + this.d.x * p.side;
      if ((p.chk = (p.chk || 0) + dt) > 1) { p.chk = 0; if (this.onRoad(x, z)) { p.dir = -p.dir; p.s += p.dir * 1.5; } }
      if (p.s < 1 || p.s > p.r.len - 1 || Math.hypot(x - px, z - pz) > 230) { p.alive = false; this.m.makeScale(0, 0, 0); for (const m of this.pp) m.setMatrixAt(i, this.m); return; }
      this.q.setFromAxisAngle(this.up, Math.atan2(-this.d.x * p.dir, -this.d.z * p.dir) + Math.sin(p.ph) * 0.06);
      this.m.compose(this.v.set(x, Math.abs(Math.sin(p.ph)) * 0.05, z), this.q, this.sc.set(1, p.h, 1));
      for (const m of this.pp) m.setMatrixAt(i, this.m);
    });
    for (const m of this.pp) m.instanceMatrix.needsUpdate = true;
  }
}
