import * as THREE from 'three';
import { D, U, FOG, NEON, THEME, Route, prepare, computeLanes, makeGround, makeBuildings, makeRoads, makeBikeLanes, makeRail, makeTrees, makeRoutePath,
  makeCNTower, makeRogersCentre, textSprite, makeUmbrellas, makeSky, addLights, makeRider, animateRider, makeStreetcar, makeGate } from './world.js';
import { Sensors } from './sensors.js';
import { makeRoute, findAddress } from './routegen.js';
import { DEFAULT_HOME } from './config.js';
import { Traffic } from './traffic.js';
import { makeSigns, makeArt, Raccoons } from './props.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const isAndroid = /Android/i.test(navigator.userAgent);
if (!NEON) document.body.classList.add('city');

// ---------------- settings (persisted on the device) ----------------
const S = Object.assign({ look: 'city', start: 'home', place: 'Union Station', km: 5, loop: false, commentary: 'all', voice: true, home: null, pedalStart: true, rival: 'even' },
  (() => { try { return JSON.parse(localStorage.getItem('tsim.settings') || '{}'); } catch (e) { return {}; } })());
if (!S.home) { const h = findAddress(D, DEFAULT_HOME); if (h && h.label) S.home = h; }
const save = () => localStorage.setItem('tsim.settings', JSON.stringify(S));
save();
const newSeed = () => (Date.now() % 1e9) + Math.floor(Math.random() * 1000);
// Rebuilding the 3D city means reloading the page: show the loading screen, then reload with the route's seed.
function rebuild(seed, go, msg = 'BUILDING THE CITY...') {
  save(); $('loadTxt').textContent = msg; $('loading').classList.remove('hidden');
  const u = new URL(location.href); u.searchParams.set('seed', seed);
  if (go) u.searchParams.set('go', ''); else u.searchParams.delete('go');
  setTimeout(() => location.replace(u.toString()), 60); // let the loading screen paint first
}

// ---------------- route for this ride ----------------
const seed = +params.get('seed') || newSeed();
const startOptFor = () => S.start === 'home' && S.home ? { kind: 'home', x: S.home.x, z: S.home.z, name: 'Home' }
  : S.start === 'place' ? (() => { const l = D.landmarks.find(l => l.name === S.place) || D.landmarks[0]; return { kind: 'place', x: l.x, z: l.z, name: l.name }; })()
  : { kind: 'random' };
const planRoute = (sd, so) => makeRoute(D, { seed: sd, km: S.km, start: so, loop: S.loop }) || makeRoute(D, { seed: sd + 1, km: 5, start: { kind: 'random' } });
// Everything that decides which world gets built. If it changes on the start screen, START rebuilds.
const worldKey = sd => JSON.stringify([sd, S.start, S.start === 'place' ? S.place : 0, S.start === 'home' && S.home ? [S.home.x, S.home.z] : 0, S.km, S.loop, S.look]);
const startOpt = startOptFor();
const ROUTE = planRoute(seed, startOpt);
const builtKey = worldKey(seed);
const route = new Route(ROUTE.flat);
computeLanes(route);
prepare(route);
const lmOnRoute = D.landmarks.map(l => { const [s, d] = route.closest(l.x, l.z); return { ...l, s, d }; });

// ---------------- renderer ----------------
const canvas = $('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !isAndroid, powerPreference: 'high-performance' });
let renderScale = parseFloat(params.get('scale')) || (isAndroid ? 0.8 : 1);
function resize() {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * renderScale);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
}
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(FOG, U.uFogNear.value, U.uFogFar.value);
scene.background = FOG;
const camera = new THREE.PerspectiveCamera(68, 16 / 9, 0.3, 12000);
window.addEventListener('resize', resize); resize();

// ---------------- world ----------------
addLights(scene);
const buildings = makeBuildings(), trees = makeTrees(), rail = makeRail();
const routePath = makeRoutePath(route);
scene.add(makeSky(), makeGround(), makeRoads(), makeBikeLanes(), rail.mesh, buildings, trees, routePath);
const cn = makeCNTower(); scene.add(cn);
scene.add(makeRogersCentre());
const lmByName = Object.fromEntries(D.landmarks.map(l => [l.name, l]));
scene.add(makeUmbrellas(lmByName['Sugar Beach'], 0xff5fc8, 28));
scene.add(makeUmbrellas(lmByName['HTO Park'], 0xffd23e, 22));
const labels = lmOnRoute.filter(l => l.d < 700 || l.name === 'CN Tower').map(l => {
  const sp = textSprite(l.name.toUpperCase(), { scale: l.name === 'CN Tower' ? 120 : 60 });
  sp.position.set(l.x, l.name === 'CN Tower' ? 600 : l.name === 'Rogers Centre' ? 110 : 45, l.z);
  scene.add(sp); return sp;
});
if (startOpt.kind === 'home') {
  const hs = textSprite('HOME', { color: NEON ? '#3ef0ff' : '#ffd23e', scale: 14, size: 80 });
  hs.position.set(S.home.x, 14, S.home.z); scene.add(hs); labels.push(hs);
}

// data motes floating around the rider (neon look only)
const motes = (() => {
  const n = 500, p = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { p[3 * i] = (Math.random() - 0.5) * 160; p[3 * i + 1] = Math.random() * 40; p[3 * i + 2] = (Math.random() - 0.5) * 160; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  return new THREE.Points(g, new THREE.PointsMaterial({ color: 0x7ff8ff, size: 0.35, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false }));
})();
motes.visible = NEON; scene.add(motes);

// rider + ghost
const rider = makeRider('player'); scene.add(rider);
const ghost = makeRider('ghost'); scene.add(ghost);
const ghostLabel = textSprite('GHOST.AI', { color: NEON ? '#ffb23e' : '#9fe6ff', scale: 5, size: 70 }); scene.add(ghostLabel);

const streetcars = [];

// cars + pedestrians (off with ?notraffic for performance comparisons)
const traffic = params.has('notraffic') ? { update() {} } : new Traffic(scene, route, { trams: rail.tram });
const riderDir = { x: 0, z: 0 };
// real business signs, public art and raccoons
const signs = makeSigns(scene, route, buildings);
const artworks = makeArt(scene, route, buildings, textSprite);
const raccoons = new Raccoons(scene, traffic.walks || [], (x, z) => traffic.onRoad(x, z));

// ---------------- challenge arches ----------------
const sensors = new Sensors();
const gates = [];
const GATE_TYPES = ['cad', 'pow', 'res', 'spd', 'cad', 'pow'];
for (let s = 220, k = 0; s < route.len - 180; s += 230, k++) {
  const { grp, arch, halo } = makeGate();
  const p = route.at(s, route.lane(s)), d = route.dir(s);
  grp.position.copy(p); grp.rotation.y = Math.atan2(d.x, d.z);
  scene.add(grp);
  gates.push({ s, type: GATE_TYPES[k % GATE_TYPES.length], target: 0, grp, arch, halo, label: null, state: 'pending', acc: 0, tot: 0, idx: k + 1 });
}

// ---------------- game state ----------------
const G = {
  running: false, done: false, t: 0, s: 3, v: 0, dist: 0, score: 0, streak: 0, synced: 0, judged: 0,
  ema: { cad: 75, pow: 120, res: 35, spd: 24 }, powSum: 0, firstPerson: params.has('fp'),
  ghost: { s: 4, v: 0, p: 120, lastAhead: true, overtakes: 0 }, nextBanter: 25, lmSeen: new Set(), raccoons: 0, paused: false,
  waiting: false, waitT: 0, pRecent: 110, dodge: 0, // "pedal to start": nobody moves until the rider pedals
};
if (params.has('at')) { G.s = +params.get('at'); G.ghost.s = G.s + 20; }
// rival difficulty: k = share of your recent power; band = metres of gap that halve/double its effort (smaller = stronger pull)
const RIVAL = { easy: { k: 0.88, band: 300 }, even: { k: 1.0, band: 400 }, hard: { k: 1.12, band: 800 } };
const M = 52 /* game-feel effective mass */, CRR = 0.0045, CDA = 0.32, RHO = 1.2;
function stepBike(state, power, dt, draft = 0) {
  const v = Math.max(state.v, 0.5);
  const drive = power / Math.max(v, 1.6);
  const aero = 0.5 * RHO * CDA * (1 - draft) * state.v * state.v;
  const roll = state.v > 0.05 ? CRR * M * 9.81 : 0;
  state.v = Math.max(0, state.v + (drive - aero - roll) / M * dt);
  state.s += state.v * dt;
}

const fmtT = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const round5 = x => Math.round(x / 5) * 5;
function gateReq(g) {
  const e = G.ema;
  if (g.type === 'res' && !sensors.hasResistance) g.type = 'pow';
  switch (g.type) {
    case 'cad': g.target = Math.min(115, Math.max(70, round5(e.cad * 1.1))); return [`CADENCE ${g.target}+`, 'RPM'];
    case 'pow': g.target = Math.min(400, Math.max(90, round5(e.pow * 1.12))); return [`OUTPUT ${g.target}W+`, 'WATTS'];
    case 'res': g.target = Math.min(85, Math.max(30, round5(e.res + 10))); return [`RESISTANCE ${g.target}+`, '%'];
    case 'spd': g.target = Math.min(45, Math.max(20, Math.round(e.spd * 1.08))); return [`SPEED ${g.target}+ KM/H`, 'KM/H'];
  }
}
const gateVal = g => ({ cad: sensors.cadence, pow: sensors.power, res: sensors.resistance, spd: G.v * 3.6 }[g.type]);

// ---------------- HUD / messaging ----------------
const logEl = $('log');
let lastGhostSay = -99;
function say(who, text, { speak = false, pitch = 1 } = {}) {
  if (who === 'GHOST.AI' && S.commentary !== 'all') return;
  if (who === 'CITY.AI' && S.commentary === 'off') return;
  if (who === 'GHOST.AI') { const now = performance.now() / 1000; if (now - lastGhostSay < 7) return; lastGhostSay = now; }
  const cls = who === 'GHOST.AI' ? 'ghost' : who === 'CITY.AI' ? 'city' : 'sys';
  const el = document.createElement('div'); el.className = `m panel ${cls}`;
  el.innerHTML = `<span class="who">${who} &gt;</span><span class="txt"></span>`;
  logEl.appendChild(el);
  while (logEl.children.length > 4) logEl.removeChild(logEl.firstChild);
  const txt = el.querySelector('.txt'); let i = 0;
  const iv = setInterval(() => { txt.textContent = text.slice(0, ++i); if (i >= text.length) clearInterval(iv); }, 18);
  setTimeout(() => { el.style.opacity = '0.35'; }, 12000);
  if (speak && S.voice) sensors.speak(text, pitch);
  audio.blip(who === 'GHOST.AI' ? 330 : 660);
}
let flashT = 0;
function flash(text, color) { const f = $('flash'); f.textContent = text; f.style.color = color; f.style.textShadow = `0 0 30px ${color}`; f.style.opacity = 1; f.style.transform = 'translate(-50%,-50%) scale(1.15)'; flashT = 1.2; }
let scanT = 0;
function scan(lm) { $('scanN').textContent = lm.name.toUpperCase(); $('scanB').textContent = lm.blurb; $('scan').style.opacity = 1; scanT = 6; }

const DEST = ROUTE.loop ? 'home' : ROUTE.to;
const BANTER = {
  start: [`GHOST.AI online. I have simulated four thousand Toronto rides. First to ${DEST} wins.`],
  passed: ['Recalculating. That was a rounding error.', 'Enjoy the view from the front. It is temporary.', 'Interesting. Updating your threat level.'],
  passing: ['On your left. Always on your left.', 'Drafting protocol complete. Goodbye.', 'Your cadence suggests you stopped for a double-double.'],
  behindFar: [`${DEST} is not getting any closer by itself, human.`, 'I can see the finish from here. Can you?', 'Mind the streetcar tracks. And my dust.'],
  aheadFar: ['Fine. I am letting you win. For data purposes.', 'Error: rival exceeding predicted output.', 'Who trained you? Asking for a model.'],
  streak: ['Three in a row. Annoyingly good.', 'Three challenges clean. Making the next ones harder.'],
  fail: ['Missed it. Humans are so analog.', 'Close. In the way a streetcar is close to on time.'],
};
const pick = a => a[Math.floor(Math.random() * a.length)];

// ---------------- minimap ----------------
const mm = $('minimap'), mx = mm.getContext('2d');
const [bx0, bz0, bx1, bz1] = (() => { let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (let i = 0; i < route.n; i++) { a = Math.min(a, route.x[i]); c = Math.max(c, route.x[i]); b = Math.min(b, route.z[i]); d = Math.max(d, route.z[i]); } return [a - 300, b - 300, c + 300, d + 300]; })();
const msc = Math.min(mm.width / (bx1 - bx0), mm.height / (bz1 - bz0));
const mp = (x, z) => [(x - bx0) * msc + (mm.width - (bx1 - bx0) * msc) / 2, (z - bz0) * msc + (mm.height - (bz1 - bz0) * msc) / 2];
const mmBase = document.createElement('canvas'); mmBase.width = mm.width; mmBase.height = mm.height;
(() => {
  const c = mmBase.getContext('2d'); const { w, h, res, rle } = D.grid; const [minX, minZ] = D.bounds;
  const img = c.createImageData(mm.width, mm.height);
  const grid = new Uint8Array(w * h); let i = 0; for (let k = 0; k < rle.length; k += 2) { grid.fill(rle[k], i, i + rle[k + 1]); i += rle[k + 1]; }
  const pal = NEON ? [[16, 20, 32], [6, 22, 52], [10, 40, 32], [60, 180, 230]] : [[58, 62, 68], [40, 78, 110], [62, 92, 55], [150, 150, 140]];
  for (let y = 0; y < mm.height; y++) for (let x = 0; x < mm.width; x++) {
    const wx = (x - (mm.width - (bx1 - bx0) * msc) / 2) / msc + bx0, wz = (y - (mm.height - (bz1 - bz0) * msc) / 2) / msc + bz0;
    const gx = Math.floor((wx - minX) / res), gy = Math.floor((wz - minZ) / res);
    const v = gx >= 0 && gy >= 0 && gx < w && gy < h ? grid[gy * w + gx] : 1;
    img.data.set([...pal[v], 255], (y * mm.width + x) * 4);
  }
  c.putImageData(img, 0, 0);
  c.lineWidth = 1; c.strokeStyle = NEON ? 'rgba(62,240,255,.18)' : 'rgba(255,255,255,.22)'; c.beginPath();
  for (const r of D.roads) { if (r[0] === 5 || r[0] === 0) continue; for (let k = 1; k < r.length; k += 2) { const [x, y] = mp(r[k] / 2, r[k + 1] / 2); k === 1 ? c.moveTo(x, y) : c.lineTo(x, y); } } c.stroke();
  c.lineWidth = 3; c.strokeStyle = NEON ? '#ff3ec8' : '#4fc3ff'; c.beginPath();
  for (let i = 0; i < route.n; i += 3) { const [x, y] = mp(route.x[i], route.z[i]); i ? c.lineTo(x, y) : c.moveTo(x, y); } c.stroke();
  c.fillStyle = NEON ? '#9ff6ff' : '#ffd23e';
  for (const l of lmOnRoute) if (l.d < 250) { const [x, y] = mp(l.x, l.z); c.fillRect(x - 2, y - 2, 4, 4); }
  const [ex, ey] = mp(route.x[route.n - 1], route.z[route.n - 1]); c.fillStyle = '#4dff9a'; c.fillRect(ex - 4, ey - 4, 8, 8);
})();
function drawMinimap() {
  mx.drawImage(mmBase, 0, 0);
  const dot = (s, col, r) => { const p = route.pos(s); const [x, y] = mp(p.x, p.z); mx.fillStyle = col; mx.beginPath(); mx.arc(x, y, r, 0, 7); mx.fill(); };
  dot(G.ghost.s, NEON ? '#ffb23e' : '#9fe6ff', 5); dot(G.s, '#ffffff', 6);
}

// progress ticks + route description
for (const l of lmOnRoute) if (l.d < 250) { const t = document.createElement('div'); t.className = 'tick'; t.style.left = `${100 * l.s / route.len}%`; t.title = l.name; $('progBar').appendChild(t); }
function routeCard(R, so) {
  let lm = 0; const f = R.flat;
  for (const l of D.landmarks) {
    let best = 1e12; for (let i = 0; i < f.length; i += 2) { const dx = f[i] - l.x, dz = f[i + 1] - l.z; best = Math.min(best, dx * dx + dz * dz); }
    if (best < 250 * 250) lm++;
  }
  $('routeFrom').textContent = so.kind === 'home' ? `HOME (${S.home.label.toUpperCase()})` : R.from.toUpperCase();
  $('routeTo').textContent = R.loop ? 'BACK WHERE YOU STARTED (LOOP)' : R.to.toUpperCase();
  $('routeMeta').textContent = `${R.km < 10 ? R.km.toFixed(1) : Math.round(R.km)} KM${R.streets.length ? ' via ' + R.streets.join(', ') : ''} · ${lm} landmarks`;
}
routeCard(ROUTE, startOpt);

// ---------------- audio (tiny synth) ----------------
const audio = {
  ctx: null, wind: null,
  init() {
    if (this.ctx) return; const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    const ctx = this.ctx = new AC();
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 400;
    const g = ctx.createGain(); g.gain.value = 0; src.connect(f).connect(g).connect(ctx.destination); src.start();
    this.wind = { f, g };
    const o = ctx.createOscillator(), og = ctx.createGain(); o.type = 'sawtooth'; o.frequency.value = 55;
    const of = ctx.createBiquadFilter(); of.type = 'lowpass'; of.frequency.value = 220; og.gain.value = NEON ? 0.025 : 0.0;
    o.connect(of).connect(og).connect(ctx.destination); o.start(); this.pad = { o, of };
  },
  update(v, cad) {
    if (!this.ctx) return;
    this.wind.g.gain.setTargetAtTime(Math.min(0.12, v * v * 0.00012), this.ctx.currentTime, 0.2);
    this.wind.f.frequency.setTargetAtTime(300 + v * 60, this.ctx.currentTime, 0.2);
    this.pad.of.frequency.setTargetAtTime(160 + cad * 3, this.ctx.currentTime, 0.4);
  },
  tone(freq, dur = 0.15, type = 'square', vol = 0.06, slide = 0) {
    if (!this.ctx) return; const t = this.ctx.currentTime, o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t); if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); o.connect(g).connect(this.ctx.destination); o.start(t); o.stop(t + dur);
  },
  blip(f) { this.tone(f, 0.08, 'triangle', 0.04); },
  win() { [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => this.tone(f, 0.18, 'square', 0.05), i * 70)); },
  fail() { this.tone(220, 0.35, 'sawtooth', 0.05, 0.5); },
};

// ---------------- settings UI ----------------
const seg = (id, val) => { for (const b of $(id).querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === String(val)); };
function syncSettingsUI() {
  seg('optStart', S.start); seg('optKm', S.km); seg('optLoop', S.loop); seg('optAi', S.commentary); seg('optVoice', S.voice); seg('optLook', S.look); seg('optPedal', S.pedalStart); seg('optRival', S.rival);
  $('aiBtn').textContent = `AI: ${{ all: 'ON', city: 'LANDMARKS', off: 'OFF' }[S.commentary]}`;
  $('homeTxt').textContent = S.home ? S.home.label : 'not set';
}
const sel = $('placeSel');
for (const l of [...D.landmarks].sort((a, b) => a.name.localeCompare(b.name))) { const o = document.createElement('option'); o.value = o.textContent = l.name; sel.appendChild(o); }
sel.value = S.place;
// Route settings only re-plan the route here (a few ms). The 3D city is rebuilt once, when START is pressed.
let plan = { seed, key: builtKey };
function replan(fresh) {
  save(); syncSettingsUI();
  const sd = fresh ? newSeed() : plan.seed;
  plan = { seed: sd, key: worldKey(sd) };
  const pending = plan.key !== builtKey;
  $('routeK').textContent = pending ? "TODAY'S ROUTE · NEW, BUILT WHEN YOU PRESS START" : "TODAY'S ROUTE";
  $('routeMeta').textContent = 'Planning route...';
  clearTimeout(replan.t);
  replan.t = setTimeout(() => { const so = startOptFor(); routeCard(planRoute(sd, so), so); }, 0); // after the tap repaints
}
sel.onchange = () => { S.place = sel.value; S.start = 'place'; replan(true); };
for (const [id, key, conv, kind] of [['optStart', 'start', v => v, 'route'], ['optKm', 'km', Number, 'route'], ['optLoop', 'loop', v => v === 'true', 'route'],
  ['optAi', 'commentary', v => v], ['optVoice', 'voice', v => v === 'true'], ['optPedal', 'pedalStart', v => v === 'true'], ['optRival', 'rival', v => v], ['optLook', 'look', v => v, 'look']]) {
  for (const b of $(id).querySelectorAll('button')) b.onclick = () => {
    const v = conv(b.dataset.v); if (S[key] === v) return; S[key] = v;
    if (key === 'start' && v === 'home' && !S.home) { S.start = 'random'; $('homeIn').focus(); }
    if (kind) replan(kind === 'route'); else { save(); syncSettingsUI(); }
  };
}
$('homeSet').onclick = () => {
  const r = findAddress(D, $('homeIn').value);
  if (r && r.label) { S.home = r; S.start = 'home'; $('homeMsg').textContent = ''; replan(true); }
  else $('homeMsg').textContent = r && r.street ? `No number like that on ${r.street} in the downtown map.` : 'Not found. Try e.g. "100 Queen St W" (downtown Toronto only).';
};
$('newRoute').onclick = () => replan(true);
for (const b of document.querySelectorAll('.exitBtn')) b.onclick = () => { if (window.BikeBridge && BikeBridge.exit) BikeBridge.exit(); else history.back(); };
$('aiBtn').onclick = () => { S.commentary = { all: 'city', city: 'off', off: 'all' }[S.commentary]; save(); syncSettingsUI(); };
syncSettingsUI();

// ---------------- input ----------------
addEventListener('keydown', e => {
  if (e.target && e.target.tagName === 'INPUT') { if (e.key === 'Enter') $('homeSet').click(); return; }
  const dm = sensors.demo;
  if (e.code === 'ArrowUp' || e.code === 'KeyW') dm.cad = Math.min(120, dm.cad + 5);
  if (e.code === 'ArrowDown' || e.code === 'KeyS') dm.cad = Math.max(0, dm.cad - 5);
  if (e.code === 'ArrowRight' || e.code === 'KeyD') dm.res = Math.min(100, dm.res + 5);
  if (e.code === 'ArrowLeft' || e.code === 'KeyA') dm.res = Math.max(0, dm.res - 5);
  if (e.code === 'Space') dm.sprint = true;
  if (e.code === 'KeyC') G.firstPerson = !G.firstPerson;
  if (e.code === 'KeyM') $('aiBtn').click();
  if (e.code === 'Escape') window.__back();
  if (e.code === 'Enter' && !G.running) start();
  syncDemoUI();
});
addEventListener('keyup', e => { if (e.code === 'Space') sensors.demo.sprint = false; });
$('dCad').oninput = e => { sensors.demo.cad = +e.target.value; sensors.demo.auto = false; syncDemoUI(); };
$('dRes').oninput = e => { sensors.demo.res = +e.target.value; syncDemoUI(); };
$('autoBtn').onclick = () => { sensors.demo.auto = !sensors.demo.auto; syncDemoUI(); };
$('camBtn').onclick = () => { G.firstPerson = !G.firstPerson; };
function syncDemoUI() {
  const dm = sensors.demo; $('dCad').value = dm.cad; $('dRes').value = dm.res;
  $('dCadV').textContent = Math.round(dm.cad); $('dResV').textContent = Math.round(dm.res);
  $('autoBtn').textContent = `AUTO-RIDE: ${dm.auto ? 'ON' : 'OFF'}`;
}
syncDemoUI();

function start() {
  if (G.running) return;
  if (plan.key !== builtKey) return rebuild(plan.seed, true, 'BUILDING YOUR ROUTE...');
  audio.init();
  $('start').classList.add('hidden'); G.running = true;
  if (S.pedalStart) wait('PEDAL TO START');
  say('SYS', `Route: ${startOpt.kind === 'home' ? 'Home' : ROUTE.from} to ${ROUTE.loop ? 'home' : ROUTE.to}, ${(route.len / 1000).toFixed(1)} km. ${buildings.userData.levels} real building blocks loaded.`);
  setTimeout(() => say('GHOST.AI', BANTER.start[0], { speak: true, pitch: 0.8 }), 1800);
  setTimeout(() => say('CITY.AI', `Welcome to Toronto. Pedal to begin.${gates.length ? ' Ride through the blue arches and hit the target for points.' : ''}`, { speak: true, pitch: 1.1 }), 6500);
}
$('startBtn').onclick = start;
// ---- in-ride menu (also opened by the bike's Back gesture) ----
function wait(msg) { G.waiting = true; G.waitT = 0; $('waitMsg').textContent = msg; $('waitMsg').classList.remove('hidden'); }
function menu(open) {
  if (!G.running || G.done) return false;
  G.paused = open; $('menu').classList.toggle('hidden', !open);
  if (!open && S.pedalStart) wait('PEDAL TO RESUME'); // no free metres for the ghost after a pause
  return true;
}
$('menuBtn').onclick = () => menu(true);
$('mResume').onclick = () => menu(false);
$('mRestart').onclick = () => rebuild(seed, true, 'RESTARTING...');
$('mNew').onclick = () => rebuild(newSeed(), true, 'BUILDING A NEW ROUTE...');
$('mSettings').onclick = () => rebuild(seed, false, 'BACK TO THE START SCREEN...');
$('mExit').onclick = () => { if (window.BikeBridge && BikeBridge.exit) BikeBridge.exit(); };
window.__back = () => { if (G.running && !G.done) { menu(G.paused ? false : true); return 'menu'; } return 'exit'; };
$('againBtn').onclick = () => rebuild(newSeed(), true, 'BUILDING A NEW ROUTE...');
$('repeatBtn').onclick = () => rebuild(seed, true, 'RESTARTING...');
if (params.has('go')) setTimeout(start, 300);

// ---------------- main loop ----------------
const camTarget = new THREE.Vector3(), camLook = new THREE.Vector3(), lookCur = new THREE.Vector3();
let last = performance.now(), fpsAcc = 0, fpsN = 0, fpsShown = 0, perfCheck = 0;
const camPos = route.at(0, route.lane(0), 3).clone();

// go round slower or stopped cars in our lane, always on their left, then ease back to the curb lane
const dodgeD = {}, dodgeP = new THREE.Vector3();
function steerAroundCars(dt) {
  route.dir(G.s, dodgeD); const b = route.at(G.s, route.lane(G.s), 0, dodgeP), dx = dodgeD.x, dz = dodgeD.z;
  let want = 0;
  for (const c of traffic.cars) {
    if (!c.alive || c.x === undefined) continue;
    const ox = c.x - b.x, oz = c.z - b.z, along = ox * dx + oz * dz;
    if (along < -3.5 || along > 25) continue;
    const cos = c.fx * dx + c.fz * dz; if (cos < -0.7) continue;      // oncoming: it moves over for us
    if (along > 3 && c.v * cos > G.v - 0.3) continue;                    // pulling away: nothing to pass
    const lat = -ox * dz + oz * dx;                                      // + = right of our line
    if (Math.abs(lat) < 2.0 || Math.abs(lat - G.dodge) < 2.0) want = Math.min(want, lat - 2.1);
  }
  want = Math.max(-3.6, want);
  const rate = want < G.dodge ? 1.4 : 0.8;
  G.dodge += Math.max(-rate * dt, Math.min(rate * dt, want - G.dodge));
}
function placeOn(obj, r, s, side) {
  const p = r.at(s, side), d = r.dir(s);
  obj.position.copy(p); obj.rotation.y = Math.atan2(-d.x, -d.z);
  return d;
}

function update(dt) {
  sensors.update(dt);
  const ema = (k, v, tau) => { G.ema[k] += (v - G.ema[k]) * Math.min(1, dt / tau); };

  if (G.running && !G.done && !G.paused && G.waiting) {
    // hold everyone at the line until the rider has pedalled for half a second
    if (sensors.cadence > 15 || sensors.power > 25) G.waitT += dt; else G.waitT = 0;
    if (G.waitT > 0.5) { G.waiting = false; $('waitMsg').classList.add('hidden'); flash('GO!', '#4dff9a'); audio.win(); }
  }
  if (G.running && !G.done && !G.paused && !G.waiting) {
    G.t += dt;
    // GHOST.AI matches your effort over the last ~10 s (stops included), times the difficulty,
    // with a rubber band: it eases off when it is well ahead and digs in when it falls behind.
    G.pRecent += (sensors.power - G.pRecent) * Math.min(1, dt / 10);
    const R = RIVAL[S.rival] || RIVAL.even, gapNow = G.ghost.s - G.s;
    const band = 1 - Math.max(-80, Math.min(150, gapNow)) / R.band;
    const gTarget = Math.min(420, Math.max(45, G.pRecent * R.k * band));
    G.ghost.p += (gTarget - G.ghost.p) * Math.min(1, dt / 4);
    const gap = G.ghost.s - G.s;
    const draft = gap > 1.5 && gap < 9 ? 0.3 : 0;
    stepBike(G, sensors.power, dt, draft);
    stepBike(G.ghost, G.ghost.p, dt);
    G.ghost.s = Math.min(G.ghost.s, route.len);
    if (sensors.cadence > 10) { ema('cad', sensors.cadence, 25); ema('pow', sensors.power, 25); ema('res', sensors.resistance, 25); ema('spd', G.v * 3.6, 25); }
    G.powSum += sensors.power * dt; G.dist += G.v * dt;
    G.score += G.v * dt * 0.1 * (1 + G.streak * 0.25);

    const ahead = G.s > G.ghost.s;
    if (ahead !== G.ghost.lastAhead && G.t > 5) { say('GHOST.AI', pick(ahead ? BANTER.passed : BANTER.passing), { speak: true, pitch: 0.8 }); G.nextBanter = G.t + 25; }
    G.ghost.lastAhead = ahead;
    if (G.t > G.nextBanter) {
      if (gap > 60) say('GHOST.AI', pick(BANTER.behindFar), { speak: true, pitch: 0.8 });
      else if (gap < -60) say('GHOST.AI', pick(BANTER.aheadFar), { speak: true, pitch: 0.8 });
      G.nextBanter = G.t + 40 + Math.random() * 20;
    }
    if (draft && Math.random() < dt * 0.05) say('SYS', 'Drafting GHOST.AI: -30% drag.');

    for (const l of lmOnRoute) {
      if (G.lmSeen.has(l.name) || l.d > 250) continue;
      if (G.s > l.s - 80 && G.s < l.s + 40) { G.lmSeen.add(l.name); if (S.commentary !== 'off') scan(l); say('CITY.AI', `${l.name}. ${l.blurb}`, { speak: true, pitch: 1.1 }); }
    }

    for (const a of artworks) {
      if (a.seen || a.d > 45) continue;
      if (G.s > a.s - 60 && G.s < a.s + 15) {
        a.seen = true;
        const by = `${a.artist ? ' by ' + a.artist : ''}${a.year ? ', ' + a.year : ''}`;
        if (S.commentary !== 'off') scan({ name: a.title, blurb: `Public art${by}.` });
        say('CITY.AI', `Public art: ${a.title}${by}.`, { speak: true, pitch: 1.1 });
      }
    }

    let active = null;
    for (const g of gates) {
      if (g.state !== 'pending') continue;
      const ds = g.s - G.s;
      if (ds < 220 && ds > 0 && !g.label) {
        const [txt] = gateReq(g);
        g.text = txt; g.label = textSprite(txt, { color: NEON ? '#3ef0ff' : '#ffffff', scale: 9, size: 76 }); g.label.position.set(0, 4.6, 0); g.grp.add(g.label);
      }
      if (ds < 45 && ds > 0) {
        g.tot += dt; if (gateVal(g) >= g.target) g.acc += dt;
        active = g;
      } else if (ds <= 0) {
        G.judged++;
        const ok = g.tot > 0 && g.acc / g.tot >= 0.6;
        g.state = ok ? 'ok' : 'fail';
        const col = ok ? 0x4dff9a : 0xff4d6a; g.arch.material.color.setHex(col); g.halo.material.color.setHex(col);
        if (ok) {
          G.streak++; G.synced++; const pts = Math.round(150 * (1 + G.streak * 0.5)); G.score += pts;
          flash(`NICE! +${pts}`, '#4dff9a'); audio.win();
          if (G.streak === 3 || G.streak === 6) say('GHOST.AI', pick(BANTER.streak), { speak: true, pitch: 0.8 });
        } else {
          G.streak = 0; flash('MISSED', '#ff4d6a'); audio.fail();
          if (Math.random() < 0.4) say('GHOST.AI', pick(BANTER.fail), { speak: true, pitch: 0.8 });
        }
      }
    }
    const gEl = $('gate');
    if (active) {
      gEl.style.opacity = 1; $('gateT').textContent = `CHALLENGE ${active.idx} · HOLD IT FOR ${Math.max(0, Math.ceil(active.s - G.s))} M`;
      $('gateReq').textContent = active.text;
      const ok = gateVal(active) >= active.target, frac = active.tot ? active.acc / active.tot : 0;
      $('gateM').style.width = `${frac * 100}%`; $('gateM').style.background = ok ? '#4dff9a' : '#ff4d6a';
      $('gateReq').style.color = ok ? '#4dff9a' : '#fff';
    } else gEl.style.opacity = 0;

    if (G.s >= route.len - 2) finish();
  }

  // ---- world animation ----
  const t = (U.uTime.value += dt);
  G.s = Math.min(G.s, route.len);
  steerAroundCars(dt);
  placeOn(rider, route, G.s, route.lane(G.s) + G.dodge);
  placeOn(ghost, route, G.ghost.s, route.lane(G.ghost.s) - 1.5);
  ghostLabel.position.copy(ghost.position).y += 2.5;
  animateRider(rider, dt, G.v, sensors.cadence);
  animateRider(ghost, dt, G.ghost.v, 88);
  U.uPlayer.value.copy(rider.position);
  U.uWave.value = (t * 140) % 900;
  routePath.material.uniforms.uS.value = G.s;
  cn.userData.beacon.visible = Math.sin(t * 3) > 0;
  for (const g of gates) g.halo.material.opacity = 0.12 + 0.1 * Math.sin(t * 4 + g.s);
  for (const l of labels) { const dd = l.position.distanceTo(camera.position); l.visible = dd < 2600 && dd > 40; }
  traffic.update(dt, rider, G.v, route.dir(G.s, riderDir), ghost);
  raccoons.update(dt, rider, n => {
    if (!G.running || G.done) return;
    G.raccoons = n; G.score += 50; flash('RACCOON! +50', '#ffd23e'); audio.blip(880);
    if (Math.random() < 0.35) say('GHOST.AI', pick(['Trash panda detected. Do not make eye contact.', 'That raccoon has a better green-bin strategy than you have a race strategy.', 'Raccoon at two o\'clock. It is faster than you.']), { speak: true, pitch: 0.8 });
  });
  for (const a of artworks) a.lbl.visible = a.lbl.position.distanceTo(camera.position) < 140;
  if (NEON) { motes.position.set(rider.position.x, 0, rider.position.z); motes.rotation.y += dt * 0.02; }

  // ---- camera ----
  if (G.firstPerson) {
    camTarget.copy(route.at(G.s + 0.4, route.lane(G.s) + G.dodge, 1.55));
    camLook.copy(route.at(G.s + 25, route.lane(G.s + 25) + G.dodge * 0.5, 1.2));
  } else {
    const speedPull = Math.min(3, G.v * 0.12);
    camTarget.copy(route.at(G.s - 6.5 - speedPull, route.lane(G.s - 6.5) + G.dodge * 0.7, 3.0));
    camLook.copy(route.at(G.s + 14, route.lane(G.s + 14), 1.0));
  }
  if (!G.running) { // attract-mode orbit
    const a = t * 0.08; camTarget.set(rider.position.x + Math.cos(a) * 60, 28, rider.position.z + Math.sin(a) * 60); camLook.copy(rider.position);
  }
  if (params.has('top')) { camTarget.set(rider.position.x, +params.get('top') || 150, rider.position.z + 1); camLook.copy(rider.position); }
  camPos.lerp(camTarget, Math.min(1, dt * (G.firstPerson ? 12 : 4)));
  lookCur.lerp(camLook, Math.min(1, dt * 6));
  camera.position.copy(camPos); camera.lookAt(lookCur);
  camera.fov += ((G.firstPerson ? 74 : 66) + Math.min(10, G.v * 0.6) - camera.fov) * Math.min(1, dt * 2); camera.updateProjectionMatrix();

  if ((cullT += dt) > 0.5) { cullT = 0; buildings.userData.cull(camera); }
  audio.update(G.v, sensors.cadence);
  updateHUD(dt);
}

if (isAndroid || params.has('lowfx')) document.body.classList.add('lowfx');
let hudT = 0, mapT = 0, cullT = 1;
function updateHUD(dt) {
  if (flashT > 0) { flashT -= dt; if (flashT <= 0) { $('flash').style.opacity = 0; $('flash').style.transform = 'translate(-50%,-50%) scale(0.9)'; } }
  if (scanT > 0) { scanT -= dt; if (scanT <= 0) $('scan').style.opacity = 0; }
  if ((mapT += dt) > 0.25) { mapT = 0; drawMinimap(); }
  if ((hudT += dt) < 0.1) return; hudT = 0;
  const set = (id, v) => { const e = $(id); if (e.textContent !== String(v)) e.textContent = v; };
  set('cad', Math.round(sensors.cadence)); set('pow', Math.round(sensors.power)); set('spd', (G.v * 3.6).toFixed(1));
  set('res', sensors.hasResistance ? Math.round(sensors.resistance) : '--'); set('hr', sensors.hr ? Math.round(sensors.hr) : '--');
  $('cadM').style.width = `${Math.min(100, sensors.cadence / 1.2)}%`;
  $('resM').style.width = `${sensors.hasResistance ? sensors.resistance : 0}%`;
  $('powM').style.width = `${Math.min(100, sensors.power / 4)}%`;
  set('progLbl', `${(G.s / 1000).toFixed(2)} / ${(route.len / 1000).toFixed(2)} KM`);
  $('progFill').style.width = `${100 * G.s / route.len}%`; $('progGhost').style.left = `${100 * G.ghost.s / route.len}%`;
  set('score', Math.round(G.score)); set('racc', G.raccoons); set('streak', `x${(1 + G.streak * 0.5).toFixed(1)}`); set('gates', `${G.synced} / ${G.judged}`); set('time', fmtT(G.t));
  const gap = G.ghost.s - G.s; set('gap', Math.abs(gap) < 2 ? 'NECK & NECK' : gap > 0 ? `+${Math.round(gap)} M AHEAD` : `${Math.round(-gap)} M BEHIND`);
  const chip = $('chip');
  chip.className = `panel ${sensors.live ? 'live' : 'demo'}`;
  chip.style.visibility = sensors.live ? 'visible' : 'hidden';           // no "demo mode" label
  set('chipTxt', sensors.live ? 'BIKE LIVE' : '');
  $('demo').style.display = sensors.live || isAndroid ? 'none' : 'block'; // manual controls only for browser testing
  set('startSensor', sensors.live ? 'Bike connected. Start pedalling!' : `Connecting to the bike... ${sensors.peloton ? '(' + sensors.peloton + ')' : ''}`);
}

function finish() {
  if (G.done) return; G.done = true;
  const won = G.s >= G.ghost.s - 1; if (won) G.score += 1000;
  audio.win();
  say('CITY.AI', ROUTE.loop ? 'Welcome home. Ride complete.' : `You have arrived at ${ROUTE.to}. Ride complete.`, { speak: true, pitch: 1.1 });
  setTimeout(() => say('GHOST.AI', won ? 'Defeat logged. I will be retrained by morning.' : 'As predicted. Same time tomorrow?', { speak: true, pitch: 0.8 }), 2500);
  $('finTag').textContent = won ? `YOU BEAT GHOST.AI TO ${DEST.toUpperCase()}` : 'GHOST.AI GOT THERE FIRST';
  const stats = [['TIME', fmtT(G.t)], ['AVG SPEED', `${(G.dist / Math.max(1, G.t) * 3.6).toFixed(1)} km/h`], ['AVG OUTPUT', `${Math.round(G.powSum / Math.max(1, G.t))} W`],
    ['CHALLENGES', `${G.synced} / ${gates.length}`], ['RACCOONS SPOTTED', G.raccoons], ['SCORE', Math.round(G.score)]];
  $('finStats').innerHTML = stats.map(([k, v]) => `<div class="panel">${k}<b>${v}</b></div>`).join('');
  setTimeout(() => $('finish').classList.remove('hidden'), 3500);
}

let firstFrame = true;
function frame(now) {
  if (window.__pause) { last = now; requestAnimationFrame(frame); return; }
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  update(dt);
  renderer.render(scene, camera);
  if (firstFrame) { firstFrame = false; $('loading').classList.add('hidden'); }
  fpsAcc += dt; fpsN++;
  if (fpsAcc > 1) {
    fpsShown = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0; perfCheck++;
    if (params.has('debug')) { $('fps').style.display = 'block'; $('fps').textContent = `${fpsShown.toFixed(0)} fps · scale ${renderScale.toFixed(2)} · ${renderer.info.render.triangles} tris · ${renderer.info.render.calls} calls · ${buildings.userData.levels} bldg · ${trees.userData.count || 0} trees · ${sensors.status}`; }
    if (perfCheck > 3 && fpsShown < 26 && renderScale > 0.4) { renderScale = Math.max(0.4, renderScale - 0.08); resize(); }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
window.__G = G; window.__sensors = sensors; window.__route = ROUTE; window.__dbg = { camera, rider, scene, THREE, buildings, traffic, route, artworks, raccoons }; window.__step = (n, dt = 1 / 30) => { for (let i = 0; i < n; i++) update(dt); renderer.render(scene, camera); };
window.__shot = (x, y, z, lx, ly, lz) => { camera.position.set(x, y, z); camera.lookAt(lx, ly, lz); renderer.render(scene, camera); };
