# City of Toronto 3D Massing (multipatch .gdb) -> real roofs + walls for the play area.
# Needs fiona + shapely. Output: tools/raw/tor/massing3d.json  {levels:[[h,x,z,x,z,...]]}: per building, roof faces
# grouped by height and merged into one outline per level -> extrude 0..h for real stepped podiums and towers.
import fiona, json, math, os, sys
from collections import defaultdict
from shapely.geometry import Polygon
from shapely.ops import unary_union
from fiona.errors import FionaError
here = os.path.dirname(os.path.abspath(__file__)); T = os.path.join(here, 'raw', 'tor')
GDB = os.path.join(T, 'mp', '3DMassingMultipatch_2026_WGS84.gdb')
S, W, N, E = 43.612, -79.440, 43.672, -79.340
R = 6378137.0
LAT0, LON0 = 43.638, -79.39
KX, KZ = math.cos(math.radians(LAT0)) * 111320, 111132
def m2loc(x, y):
    lat = math.degrees(2 * math.atan(math.exp(y / R)) - math.pi / 2); lon = math.degrees(x / R)
    return ((lon - LON0) * KX, -(lat - LAT0) * KZ), lat, lon
def ll2m(lat, lon): return (math.radians(lon) * R, math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) * R)
X0, Y0 = ll2m(S, W); X1, Y1 = ll2m(N, E)
def bounds_of(coords):
    xs, ys = [], []
    def walk(c):
        if isinstance(c[0], (int, float)): xs.append(c[0]); ys.append(c[1]); return
        for k in c: walk(k)
    walk(coords); return min(xs), min(ys), max(xs), max(ys)
tiles = []
with fiona.open(GDB, layer='Context_Tiles') as src:
    for f in src:
        x0, y0, x1, y1 = bounds_of(f.geometry.coordinates)
        if x1 > X0 and x0 < X1 and y1 > Y0 and y0 < Y1: tiles.append(f.properties['Tile_Name'])
layers = set(fiona.listlayers(GDB))
names = [l for l in layers if l.startswith('Multipatch_') and any(l == 'Multipatch_' + t or l.startswith('Multipatch_' + t + '_') for t in tiles)]
print('tiles', len(names), sorted(names), file=sys.stderr)
levels, nb = [], 0
r1 = lambda v: round(v, 1)
for ln in sorted(names):
    with fiona.open(GDB, layer=ln) as src:
        for f in src:
            g = f.geometry
            if g is None or g.type not in ('MultiPolygon', 'Polygon'): continue
            polys = g.coordinates if g.type == 'MultiPolygon' else [g.coordinates]
            allz = [p[2] for poly in polys for p in poly[0]]
            if not allz: continue
            # centroid filter
            p0 = polys[0][0][0]
            if not (X0 < p0[0] < X1 and Y0 < p0[1] < Y1): continue
            gz = min(allz); nb += 1
            lv = defaultdict(list); foot = []
            for poly in polys:
                ring = poly[0]
                if len(ring) < 4: continue
                zs = [p[2] for p in ring]
                loc = [m2loc(p[0], p[1])[0] for p in ring]
                # Newell's method: true 3D area vs plan area tells roofs (incl. pitched) from walls
                nx = ny = nz = 0.0
                for i in range(len(ring) - 1):
                    (x1, y1), z1 = loc[i], zs[i]; (x2, y2), z2 = loc[i + 1], zs[i + 1]
                    nx += (y1 - y2) * (z1 + z2); ny += (z1 - z2) * (x1 + x2); nz += (x1 - x2) * (y1 + y2)
                a3 = 0.5 * math.sqrt(nx * nx + ny * ny + nz * nz); ap = 0.5 * abs(nz)
                if a3 < 0.5 or ap < 0.5 * a3: continue          # wall (or sliver)
                h = sum(zs) / len(zs) - gz
                pg = Polygon(loc)
                if not pg.is_valid: pg = pg.buffer(0)
                if pg.area < 0.5: continue
                if h < 2.0: foot.append(pg); continue           # ground slab: remember as footprint
                lv[round(h / 1.5)].append((h, pg))
            if not lv and foot:                                 # no roof found: footprint at the building height
                bh = float(f.properties.get('bldheight') or 0) or (max(allz) - gz)
                if bh >= 2.0: lv[0].append((bh, unary_union(foot)))
            for k, faces in lv.items():
                h = max(f[0] for f in faces)
                u = unary_union([f[1] for f in faces]).buffer(0.15, join_style=2).buffer(-0.15, join_style=2).simplify(0.45)
                for pg in getattr(u, 'geoms', [u]):
                    if pg.geom_type != 'Polygon' or pg.area < 6: continue
                    pts = list(pg.exterior.coords)[:-1]
                    if len(pts) < 3: continue
                    levels.append([r1(h)] + [v for p in pts for v in (r1(p[0]), r1(p[1]))])
    print(ln, 'buildings', nb, 'levels', len(levels), file=sys.stderr)
json.dump({'levels': levels}, open(os.path.join(T, 'massing3d.json'), 'w'), separators=(',', ':'))
