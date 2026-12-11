// Builds the game's city data for downtown Toronto from:
//   - City of Toronto Open Data: 3D Massing (real building heights), Street Trees, Cycling Network
//   - OpenStreetMap: streets (for routing + rendering), parks, water, rail/streetcar tracks
// Inputs: tools/raw/*.json (fetch-osm.mjs) and tools/raw/tor/*_dt.json + massing3d.json (extract_*.py)
// Output: web/data/toronto.js  (+ tools/preview.png)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const raw = n => JSON.parse(readFileSync(join(here, 'raw', n + '.json'), 'utf8')).elements;
const tor = n => JSON.parse(readFileSync(join(here, 'raw', 'tor', n + '.json'), 'utf8'));

// ---------- projection (local metres; x = east, z = south) ----------
const LAT0 = 43.638, LON0 = -79.39;
const KX = Math.cos(LAT0 * Math.PI / 180) * 111320, KZ = 111132;
const P = (lat, lon) => [(lon - LON0) * KX, -(lat - LAT0) * KZ];
const [S, W, N, E] = [43.612, -79.440, 43.672, -79.340];
const [minX, minZ] = P(N, W), [maxX, maxZ] = P(S, E);
const inBounds = p => p[0] > minX && p[0] < maxX && p[1] > minZ && p[1] < maxZ;

// ---------- helpers ----------
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let md = 0, mi = -1;
    const [ax, az] = pts[a], [bx, bz] = pts[b], dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz) || 1e-9;
    for (let i = a + 1; i < b; i++) {
      const d = L < 1e-6 ? Math.hypot(pts[i][0] - ax, pts[i][1] - az) : Math.abs((pts[i][0] - ax) * dz - (pts[i][1] - az) * dx) / L;
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const q = v => Math.round(v * 2); // 0.5 m quantisation
const b64 = arr => Buffer.from(new Int16Array(arr).buffer).toString('base64');
const clamp16 = v => Math.max(-32767, Math.min(32767, v));

// ---------- City of Toronto cycling network (for rendering + route preference) ----------
const BIKE_TYPE = t => /Trail|Multi-Use/i.test(t) ? 1 : /Cycle Track|Bi-Directional|Protected/i.test(t) ? 2 : /Bike Lane|Contraflow|Buffered/i.test(t) ? 3 : 4; // 4 = sharrows / signed route
const bikeLanes = [];
for (const [type, , pts] of tor('cycling_dt')) {
  const lp = simplify(pts.map(([la, lo]) => P(la, lo)), 0.8);
  if (lp.some(inBounds)) bikeLanes.push([BIKE_TYPE(type), lp]);
}
const HB = 25, bikeHash = new Map();
for (const [t, pts] of bikeLanes) {
  if (t === 4) continue;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], n = Math.ceil(dist(a, b) / HB) + 1;
    for (let k = 0; k <= n; k++) {
      const x = a[0] + (b[0] - a[0]) * k / n, z = a[1] + (b[1] - a[1]) * k / n, key = `${Math.floor(x / HB)},${Math.floor(z / HB)}`;
      if (!bikeHash.has(key)) bikeHash.set(key, []); bikeHash.get(key).push([a, b]);
    }
  }
}
const segDist = (p, a, b) => { const dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz || 1e-9; const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L2)); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz); };
function nearBike(p) {
  const cx = Math.floor(p[0] / HB), cz = Math.floor(p[1] / HB);
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const [a, b] of bikeHash.get(`${cx + dx},${cz + dz}`) || []) if (segDist(p, a, b) < 12) return true;
  return false;
}

// ---------- OSM streets -> routing graph (junction-to-junction edges) + render lines ----------
const roadEls = raw('roads');
const nodes = new Map();
for (const e of roadEls) if (e.type === 'node') nodes.set(e.id, P(e.lat, e.lon));
const COST = { cycleway: 0.55, path: 0.8, footway: 1.6, pedestrian: 1.1, residential: 1, unclassified: 1, living_street: 1,
  tertiary: 1, secondary: 1.12, primary: 1.25, trunk: 4, service: 1.6 };
const ROAD_CLASS = { trunk: 3, primary: 3, secondary: 2, tertiary: 2, residential: 1, unclassified: 1, living_street: 1, service: 0, pedestrian: 0, cycleway: 4, path: 4, footway: 5 };
const ways = [], roadLines = [], names = [''], nameIdx = new Map([['', 0]]);
for (const e of roadEls) {
  if (e.type !== 'way') continue;
  const t = e.tags || {}, hw = t.highway;
  if (t.area === 'yes' || COST[hw] == null) continue;
  const sidewalk = t.footway === 'sidewalk' || t.footway === 'crossing';
  if (!sidewalk && !(hw === 'service' && t.service) && t.access !== 'private' && !(t.tunnel && t.tunnel !== 'no')) {
    const pts = simplify(e.nodes.map(id => nodes.get(id)).filter(Boolean), 0.8);
    if (pts.length >= 2) roadLines.push([(ROAD_CLASS[hw] ?? 1) + (t.oneway === 'yes' && hw !== 'cycleway' ? 8 : 0), pts]); // +8 = one-way carriageway
  }
  if (sidewalk || t.access === 'private' || t.access === 'no' || (hw === 'service' && t.service) || t.bicycle === 'no') continue;
  if (hw === 'footway' && !/^(yes|designated)$/.test(t.bicycle || '') && t.footway) continue;
  if (t.tunnel && t.tunnel !== 'no' || (t.bridge && t.bridge !== 'no' && (hw === 'trunk' || hw === 'primary'))) continue; // no tunnels / expressway decks
  let f = COST[hw];
  if ((hw === 'footway' || hw === 'path') && /^(yes|designated)$/.test(t.bicycle || '')) f = 0.6;
  if (t.cycleway || t['cycleway:right'] || t['cycleway:left'] || t['cycleway:both']) f *= 0.75;
  const nm = t.name || '';
  if (!nameIdx.has(nm)) { nameIdx.set(nm, names.length); names.push(nm); }
  ways.push({ nodes: e.nodes.filter(id => nodes.has(id)), f, oneway: t.oneway === 'yes' && hw !== 'cycleway' && !/^(no|opposite)/.test(t['oneway:bicycle'] || ''), name: nameIdx.get(nm), cls: ROAD_CLASS[hw] ?? 1 });
}
const deg = new Map();
for (const w of ways) w.nodes.forEach((id, i) => deg.set(id, (deg.get(id) || 0) + (i === 0 || i === w.nodes.length - 1 ? 1 : 2)));
const junction = id => deg.get(id) !== 2;
const jIdx = new Map(), jPts = [];
const J = id => { if (!jIdx.has(id)) { jIdx.set(id, jPts.length); jPts.push(nodes.get(id)); } return jIdx.get(id); };
let edges = [];
for (const w of ways) {
  let start = 0;
  for (let i = 1; i < w.nodes.length; i++) {
    if (!junction(w.nodes[i]) && i < w.nodes.length - 1) continue;
    const seg = w.nodes.slice(start, i + 1).map(id => nodes.get(id));
    let len = 0; for (let k = 1; k < seg.length; k++) len += dist(seg[k - 1], seg[k]);
    if (len > 0.5) {
      let hits = 0, samples = 0;
      for (let s = 5; s < len; s += 10) {
        samples++; let acc = 0, p = null;
        for (let k = 1; k < seg.length && !p; k++) { const L = dist(seg[k - 1], seg[k]); if (acc + L >= s) { const t = (s - acc) / L; p = [seg[k - 1][0] + (seg[k][0] - seg[k - 1][0]) * t, seg[k - 1][1] + (seg[k][1] - seg[k - 1][1]) * t]; } acc += L; }
        if (p && nearBike(p)) hits++;
      }
      const bike = (samples ? hits / samples : nearBike(seg[0]) ? 1 : 0) >= 0.6;
      edges.push({ a: J(w.nodes[start]), b: J(w.nodes[i]), f: bike ? Math.min(w.f, 0.6) : w.f, oneway: w.oneway, bike, name: w.name, cls: w.cls, len, geom: simplify(seg, 1.0).slice(1, -1) });
    }
    start = i;
  }
}
{ // keep the largest connected component
  const adj = jPts.map(() => []);
  for (const e of edges) { adj[e.a].push(e.b); adj[e.b].push(e.a); }
  const comp = new Int32Array(jPts.length).fill(-1); let best = -1, bestN = 0, c = 0;
  for (let i = 0; i < jPts.length; i++) {
    if (comp[i] >= 0) continue; const st = [i]; comp[i] = c; let n = 0;
    while (st.length) { const u = st.pop(); n++; for (const v of adj[u]) if (comp[v] < 0) { comp[v] = c; st.push(v); } }
    if (n > bestN) { bestN = n; best = c; } c++;
  }
  edges = edges.filter(e => comp[e.a] === best);
  console.log(`graph: ${bestN} junctions, ${edges.length} edges, ${edges.filter(e => e.bike).length} on bike lanes`);
}
const used = new Map(), gNodes = [];
const R = i => { if (!used.has(i)) { used.set(i, gNodes.length / 2); gNodes.push(q(jPts[i][0]), q(jPts[i][1])); } return used.get(i); };
const gE = [];
for (const e of edges) {
  const flags = (e.oneway ? 1 : 0) | (e.bike ? 2 : 0) | (e.cls << 2);
  gE.push([R(e.a), R(e.b), Math.round(e.f * 100), flags, e.name, ...e.geom.flatMap(p => [q(p[0]), q(p[1])])]);
}
const graph = { nodes: b64(gNodes), edges: gE };

// ---------- landmarks (route destinations + CITY.AI narration) ----------
const LANDMARKS = [
  ['CN Tower', 43.6426, -79.3871, '553 metres. For 32 years the tallest free-standing structure on Earth.'],
  ['Rogers Centre', 43.6414, -79.3894, 'The first stadium with a fully retractable roof. Home of the Blue Jays.'],
  ['Union Station', 43.6453, -79.3806, 'Canada\'s busiest transit hub. Over 300,000 people a day.'],
  ['Scotiabank Arena', 43.6435, -79.3791, 'Home of the Leafs and the Raptors.'],
  ['Ripley\'s Aquarium', 43.6424, -79.3860, 'Sharks swimming over a moving walkway.'],
  ['Harbourfront Centre', 43.6388, -79.3818, 'Ten acres of art, boats and summer crowds.'],
  ['HTO Park', 43.6385, -79.3870, 'Urban beach. Yellow umbrellas. Please do not swim.'],
  ['Toronto Music Garden', 43.6371, -79.3947, 'A garden designed around a Bach cello suite.'],
  ['Jack Layton Ferry Terminal', 43.6406, -79.3758, 'Ferries to the Toronto Islands.'],
  ['Redpath Sugar', 43.6438, -79.3714, 'A working sugar refinery on the lake since 1959.'],
  ['Sugar Beach', 43.6430, -79.3665, 'Pink umbrellas and candy-striped rocks.'],
  ['Sherbourne Common', 43.6452, -79.3637, 'Light sculptures that also clean the stormwater.'],
  ['Distillery District', 43.6503, -79.3596, 'The largest collection of Victorian industrial buildings in North America.'],
  ['Corktown Common', 43.6553, -79.3540, 'A park built on a flood-protection hill.'],
  ['Cherry Beach', 43.6377, -79.3437, 'A real sand beach, ten minutes from downtown.'],
  ['St. Lawrence Market', 43.6487, -79.3716, 'Feeding Toronto since 1803. Get a peameal bacon sandwich.'],
  ['Gooderham Building', 43.6485, -79.3746, 'The flatiron. Older than the one in New York.'],
  ['Nathan Phillips Square', 43.6525, -79.3835, 'City Hall. Two curved towers and a skating rink.'],
  ['Old City Hall', 43.6525, -79.3818, 'Romanesque sandstone, finished in 1899.'],
  ['Eaton Centre', 43.6544, -79.3807, 'One of the busiest malls in North America, under a glass vault.'],
  ['Yonge-Dundas Square', 43.6561, -79.3802, 'Toronto\'s Times Square. Screens everywhere.'],
  ['Massey Hall', 43.6542, -79.3787, 'Concert hall since 1894. Everyone has played here.'],
  ['Roy Thomson Hall', 43.6466, -79.3863, 'The glass drum. Home of the symphony.'],
  ['Art Gallery of Ontario', 43.6536, -79.3925, 'Frank Gehry\'s glass and timber facade.'],
  ['Chinatown', 43.6529, -79.3980, 'Spadina and Dundas. Dumplings, fruit stands, streetcars.'],
  ['Kensington Market', 43.6547, -79.4005, 'Vintage shops, cafes, and a car full of plants.'],
  ['Graffiti Alley', 43.6479, -79.3984, 'A kilometre of street art behind Queen West.'],
  ['Queen Street West', 43.6487, -79.3963, 'Shops, bars and the Queen streetcar.'],
  ['Trinity Bellwoods Park', 43.6473, -79.4138, 'Look for the white squirrel.'],
  ['Queen\'s Park', 43.6623, -79.3916, 'The pink sandstone legislature of Ontario.'],
  ['University of Toronto', 43.6629, -79.3957, 'Founded 1827. Gothic quads and bike racks.'],
  ['Royal Ontario Museum', 43.6677, -79.3948, 'A crystal of aluminium and glass bursting out of the old museum.'],
  ['Allan Gardens', 43.6614, -79.3746, 'A Victorian glass conservatory full of palms.'],
  ['Fort York', 43.6393, -79.4038, 'Where the Battle of York was fought in 1813.'],
  ['Liberty Village', 43.6383, -79.4200, 'Old factories, new condos, lots of dogs.'],
  ['Exhibition Place', 43.6332, -79.4186, 'Home of the Ex and BMO Field.'],
  ['Princes\' Gates', 43.6342, -79.4108, 'A triumphal arch built for the 1927 exhibition.'],
  ['Ontario Place', 43.6286, -79.4155, 'Futuristic pods on the water since 1971.'],
  ['Coronation Park', 43.6347, -79.4050, 'A thousand maples, planted for a coronation.'],
  ['Billy Bishop Airport', 43.6275, -79.3962, 'The island airport. Watch the planes come in low.'],
  ['Toronto Islands', 43.6235, -79.3800, 'Car-free islands across the harbour.'],
].map(([name, la, lo, blurb]) => { const p = P(la, lo); return { name, blurb, x: +p[0].toFixed(1), z: +p[1].toFixed(1) }; });
const CN = P(43.6426, -79.3871), ROGERS = P(43.6414, -79.3894);

// ---------- buildings: City 3D massing levels ----------
const bOut = []; let bKept = 0, bSkip = 0;
for (const lv of tor('massing3d').levels) {
  const h = lv[0]; let pts = [];
  for (let i = 1; i < lv.length; i += 2) pts.push([lv[i], lv[i + 1]]);
  const c = pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length], [0, 0]);
  if (!inBounds(c) || dist(c, CN) < 40 || dist(c, ROGERS) < 115) { bSkip++; continue; }
  pts = simplify([...pts, pts[0]], 0.5); pts.pop();
  if (pts.length < 3) continue;
  let area = 0; for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; area += a[0] * b[1] - b[0] * a[1]; }
  if (Math.abs(area) < 12) continue;
  if (area < 0) pts.reverse();
  bOut.push(Math.min(32767, Math.round(h * 4)), pts.length, ...pts.flatMap(p => [clamp16(q(p[0])), clamp16(q(p[1]))]));
  bKept++;
}
console.log(`buildings: ${bKept} massing levels (skipped ${bSkip})`);

// ---------- street trees ----------
const trees = [];
for (const [la, lo, dbh] of tor('trees_dt')) { const p = P(la, lo); if (inBounds(p)) trees.push(q(p[0]), q(p[1]), Math.max(3, Math.min(150, Math.round(dbh)))); }
console.log(`trees: ${trees.length / 3}`);

// ---------- address points (offline home-address search) ----------
const addresses = {};
for (const [st, nums] of Object.entries(tor('addr_dt'))) addresses[st] = Object.entries(nums).map(([n, [la, lo]]) => { const p = P(la, lo); return `${n},${q(p[0])},${q(p[1])}`; }).join(';');
console.log(`addresses: ${Object.keys(addresses).length} streets`);

// ---------- businesses (OSM) + public art (City of Toronto + OSM) ----------
const POI_KIND = t => t.amenity === 'cafe' ? 1 : /^(restaurant|fast_food|ice_cream)$/.test(t.amenity || '') ? 2 : /^(bar|pub|nightclub)$/.test(t.amenity || '') ? 3
  : t.amenity === 'bank' ? 4 : t.amenity === 'pharmacy' ? 5 : t.tourism === 'hotel' ? 6 : /^(theatre|cinema)$/.test(t.amenity || '') ? 7 : /^(museum|gallery)$/.test(t.tourism || '') ? 8 : t.shop ? 0 : -1;
const poiNames = [], pois = [];
const art = [];
for (const e of raw('pois')) {
  const t = e.tags || {}, c = e.center || e; if (c.lat == null) continue;
  const p = P(c.lat, c.lon); if (!inBounds(p)) continue;
  if (t.tourism === 'artwork') {
    const kind = /mural|street_art|graffiti|painting/.test(t.artwork_type || '') ? 'mural' : t.artwork_type === 'statue' || t.artwork_type === 'bust' ? 'statue' : 'sculpture';
    if (t.name || kind === 'mural') art.push({ x: +p[0].toFixed(1), z: +p[1].toFixed(1), title: t.name || 'Mural', artist: t.artist_name || t.artist || '', year: t.start_date || '', kind, src: 'osm' });
    continue;
  }
  const k = POI_KIND(t); if (k < 0 || !t.name) continue;
  pois.push(q(p[0]), q(p[1]), k + (t.brand || t['brand:wikidata'] ? 16 : 0), poiNames.length); poiNames.push(t.name);
}
for (const f of JSON.parse(readFileSync(join(here, 'raw', 'tor', 'publicart.geojson'), 'utf8')).features) {
  const a = f.properties, lat = +a.LATITUDE, lon = +a.LONGITUDE; if (!lat) continue;
  const p = P(lat, lon); if (!inBounds(p)) continue;
  const ty = a.ARTWORK_TYPE || '', med = (a.MEDIUM || '').toLowerCase();
  const kind = /Mural|Painting/.test(ty) ? 'mural' : /Light/.test(ty) ? 'light' : /bronze/.test(med) && /figure|statue|portrait/i.test((a.DESCRIPTION || '') + (a.IMAGE_ALT_TEXT || '')) ? 'statue' : 'sculpture';
  const clean = v => (v && v !== 'None' ? String(v).trim() : '');
  // the City list is authoritative: drop OSM duplicates within 30 m
  for (let i = art.length - 1; i >= 0; i--) if (art[i].src === 'osm' && Math.hypot(art[i].x - p[0], art[i].z - p[1]) < 30) art.splice(i, 1);
  art.push({ x: +p[0].toFixed(1), z: +p[1].toFixed(1), title: clean(a.TITLE) || 'Untitled', artist: clean(a.ARTIST).replace(/^(.+?), (.+)$/, '$2 $1'), year: clean(a.YEAR), kind, src: 'city' });
}
console.log(`businesses: ${poiNames.length}, public art: ${art.length}`);

// ---------- rail + streetcar tracks ----------
const rail = raw('rail').filter(e => e.geometry).map(e => [e.tags?.railway === 'tram' ? 1 : 0, simplify(e.geometry.map(g => P(g.lat, g.lon)), 1)]);

// ---------- land / water / park raster ----------
const RES = 4;
const GW = Math.ceil((maxX - minX) / RES), GH = Math.ceil((maxZ - minZ) / RES);
const grid = new Uint8Array(GW * GH); // 0 land, 1 water, 2 park, 3 shore
const toG = p => [(p[0] - minX) / RES, (p[1] - minZ) / RES];
function drawLine(a, b, v) {
  const [x0, y0] = toG(a), [x1, y1] = toG(b);
  const n = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2) + 1;
  for (let i = 0; i <= n; i++) {
    const x = Math.floor(x0 + (x1 - x0) * i / n), y = Math.floor(y0 + (y1 - y0) * i / n);
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1]]) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < GW && yy < GH) grid[yy * GW + xx] = v; }
  }
}
function fillPoly(pts, v, onlyIf = null) {
  const g = pts.map(toG); let y0 = Infinity, y1 = -Infinity;
  for (const p of g) { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(GH - 1, Math.ceil(y1)); y++) {
    const yc = y + 0.5, xs = [];
    for (let i = 0; i < g.length; i++) { const a = g[i], b = g[(i + 1) % g.length]; if ((a[1] <= yc) !== (b[1] <= yc)) xs.push(a[0] + (yc - a[1]) / (b[1] - a[1]) * (b[0] - a[0])); }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.round(xs[k])); x < Math.min(GW, Math.round(xs[k + 1])); x++) { const i = y * GW + x; if (onlyIf == null || grid[i] === onlyIf) grid[i] = v; }
  }
}
const lake = raw('coast')[0];
for (const m of lake.members) {
  if (!m.geometry) continue; let prev = null;
  for (const g of m.geometry) { if (!g) { prev = null; continue; } const p = P(g.lat, g.lon); if (prev) drawLine(prev, p, 3); prev = p; }
}
const seeds = [[43.6135, -79.40], [43.6135, -79.36], [43.636, -79.38], [43.6135, -79.425]];
const stack = [];
for (const [la, lo] of seeds) { const [gx, gy] = toG(P(la, lo)).map(Math.floor); const i = gy * GW + gx; if (grid[i] === 0) { grid[i] = 1; stack.push(i); } }
while (stack.length) {
  const i = stack.pop(), x = i % GW;
  for (const j of [i - GW, i + GW, x > 0 ? i - 1 : -1, x < GW - 1 ? i + 1 : -1]) if (j >= 0 && j < grid.length && grid[j] === 0) { grid[j] = 1; stack.push(j); }
}
for (const e of raw('water')) if (e.geometry) fillPoly(e.geometry.map(g => P(g.lat, g.lon)), 1, 0);
for (const e of raw('green')) if (e.geometry && e.geometry.length > 3) fillPoly(e.geometry.map(g => P(g.lat, g.lon)), 2, 0);
let waterFrac = 0; for (const v of grid) if (v === 1) waterFrac++;
console.log(`grid ${GW}x${GH}, water ${(100 * waterFrac / grid.length).toFixed(1)}%`);
const rle = []; for (let i = 0; i < grid.length;) { let j = i; while (j < grid.length && grid[j] === grid[i] && j - i < 65535) j++; rle.push(grid[i], j - i); i = j; }

// ---------- write ----------
const data = {
  origin: [LAT0, LON0], bounds: [minX, minZ, maxX, maxZ].map(v => +v.toFixed(1)),
  landmarks: LANDMARKS, cn: CN.map(v => +v.toFixed(1)), rogers: ROGERS.map(v => +v.toFixed(1)),
  graph, names,
  buildings: b64(bOut), trees: b64(trees),
  roads: roadLines.map(([c, pts]) => [c, ...pts.flatMap(p => [q(p[0]), q(p[1])])]),
  bike: bikeLanes.map(([t, pts]) => [t, ...pts.flatMap(p => [q(p[0]), q(p[1])])]),
  rail: rail.map(([t, pts]) => [t, ...pts.flatMap(p => [q(p[0]), q(p[1])])]),
  grid: { w: GW, h: GH, res: RES, rle },
  addresses,
  pois: { list: b64(pois), names: poiNames },
  art: art.map(({ src, ...a }) => a),
  credits: 'Contains information licensed under the Open Government Licence - Toronto. Map data (c) OpenStreetMap contributors (ODbL).',
};
const js = 'window.TORONTO=' + JSON.stringify(data) + ';';
writeFileSync(join(here, '..', 'web', 'data', 'toronto.js'), js);
const sz = k => (JSON.stringify(data[k]).length / 1e6).toFixed(2);
console.log(`wrote web/data/toronto.js ${(js.length / 1e6).toFixed(2)} MB  (buildings ${sz('buildings')}, graph ${sz('graph')}, roads ${sz('roads')}, trees ${sz('trees')}, grid ${sz('grid')}, addresses ${sz('addresses')})`);

// ---------- preview png ----------
const SC = 2, PW = Math.floor(GW / SC), PH = Math.floor(GH / SC), img = Buffer.alloc(PW * PH * 3);
const pal = [[30, 32, 40], [20, 50, 110], [30, 90, 50], [120, 200, 255]];
for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) { const c = pal[grid[(y * SC) * GW + x * SC]]; img.set(c, (y * PW + x) * 3); }
const plot = (p, c) => { const [gx, gy] = toG(p); const x = Math.floor(gx / SC), y = Math.floor(gy / SC); if (x >= 0 && y >= 0 && x < PW && y < PH) img.set(c, (y * PW + x) * 3); };
const line = (a, b, c) => { const n = Math.ceil(dist(a, b) / 4); for (let k = 0; k <= n; k++) plot([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n], c); };
for (const [, pts] of roadLines) for (let i = 1; i < pts.length; i++) line(pts[i - 1], pts[i], [70, 70, 80]);
for (let i = 0; i < bOut.length;) { const n = bOut[i + 1]; const h = bOut[i] / 4; for (let k = 0; k < n; k++) plot([bOut[i + 2 + 2 * k] / 2, bOut[i + 3 + 2 * k] / 2], h > 60 ? [255, 200, 90] : [170, 100, 60]); i += 2 + 2 * n; }
for (const e of edges) if (e.bike) line(jPts[e.a], jPts[e.b], [60, 255, 120]);
for (const l of LANDMARKS) for (let dx = -6; dx <= 6; dx++) for (let dz = -6; dz <= 6; dz++) plot([l.x + dx * 2, l.z + dz * 2], [255, 255, 0]);
const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc = b => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const rows = Buffer.alloc(PH * (PW * 3 + 1)); for (let y = 0; y < PH; y++) img.copy(rows, y * (PW * 3 + 1) + 1, y * PW * 3, (y + 1) * PW * 3);
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(PW, 0); ihdr.writeUInt32BE(PH, 4); ihdr[8] = 8; ihdr[9] = 2;
writeFileSync(join(here, 'preview.png'), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]));
console.log('wrote tools/preview.png');
