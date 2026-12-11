// Downloads raw OpenStreetMap data for the Toronto waterfront corridor.
// Output: tools/raw/*.json (inputs for build-data.mjs)
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'raw');
mkdirSync(out, { recursive: true });

// south, west, north, east
const BBOX = '43.612,-79.440,43.672,-79.340';
const BIG = '43.58,-79.47,43.68,-79.31';

const queries = {
  roads: `[out:json][timeout:180];
    way["highway"~"^(cycleway|path|footway|primary|secondary|tertiary|residential|unclassified|living_street|trunk|pedestrian|service)$"](${BBOX});
    out body; >; out skel qt;`,
  buildings: `[out:json][timeout:180];
    way["building"](${BBOX});
    out tags geom;`,
  coast: `[out:json][timeout:180];
    rel["natural"="water"]["name"="Lake Ontario"](${BBOX});
    out geom(${BIG});`,
  green: `[out:json][timeout:180];
    ( way["leisure"~"^(park|garden|pitch)$"](${BBOX});
      way["landuse"~"^(grass|recreation_ground|forest)$"](${BBOX}); );
    out geom;`,
  water: `[out:json][timeout:180];
    way["natural"="water"](${BBOX});
    out geom;`,
  pois: `[out:json][timeout:180];
    ( nwr["name"]["shop"](${BBOX});
      nwr["name"]["amenity"~"^(restaurant|cafe|bar|pub|fast_food|ice_cream|cinema|theatre|pharmacy|bank|nightclub|library|marketplace)$"](${BBOX});
      nwr["tourism"~"^(artwork|museum|gallery|hotel)$"](${BBOX}); );
    out tags center;`,
  rail: `[out:json][timeout:180];
    way["railway"~"^(rail|tram)$"](${BBOX});
    out geom;`,
};

const only = process.argv.slice(2);
for (const [name, q] of Object.entries(queries)) {
  if (only.length && !only.includes(name)) continue;
  const file = join(out, `${name}.json`);
  if (existsSync(file) && !only.length) { console.log(`skip ${name} (cached)`); continue; }
  process.stdout.write(`fetching ${name}... `);
  const mirrors = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];
  let txt = null;
  for (let attempt = 0; attempt < 16 && !txt; attempt++) {
    const url = mirrors[attempt % mirrors.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'bike-sim-demo/0.1' },
        body: 'data=' + encodeURIComponent(q),
      });
      const body = await res.text();
      if (res.ok && body.trimStart().startsWith('{')) txt = body.trimStart();
      else process.stdout.write(`[${new URL(url).host} ${res.status}] `);
    } catch (e) { process.stdout.write(`[${new URL(url).host} ${e.code || e.message}] `); }
    if (!txt) await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
  }
  if (!txt) { console.log('gave up'); process.exit(1); }
  writeFileSync(file, txt);
  const n = JSON.parse(txt).elements.length;
  console.log(`${n} elements, ${(txt.length / 1e6).toFixed(1)} MB`);
  await new Promise(r => setTimeout(r, 1500));
}
