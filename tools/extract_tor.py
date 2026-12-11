# Cut City of Toronto open data (street trees, cycling network, address points) down to the play area.
# Inputs: tools/raw/tor/{trees.csv,cycling.geojson,addr.csv} (tools/fetch-toronto.sh). Run: python3 tools/extract_tor.py
import struct, json, math, csv, sys, os
here = os.path.dirname(os.path.abspath(__file__)); T = os.path.join(here, 'raw', 'tor')
S, W, N, E = 43.612, -79.440, 43.672, -79.340
R = 6378137.0
def m2ll(x, y): return (math.degrees(2 * math.atan(math.exp(y / R)) - math.pi / 2), math.degrees(x / R))
def ll2m(lat, lon): return (math.radians(lon) * R, math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) * R)
X0, Y0 = ll2m(S, W); X1, Y1 = ll2m(N, E)

# ---- street trees ----
csv.field_size_limit(10**7)
trees = []
for row in csv.DictReader(open(os.path.join(T, 'trees.csv'), encoding='utf-8')):
    try: lon, lat = json.loads(row['geometry'])['coordinates'][0]
    except Exception: continue
    if S < lat < N and W < lon < E:
        trees.append([round(lat, 6), round(lon, 6), float(row['TREE_SIZE_DBH'] or 10), row['SPECIES_COMMON_NAME']])
print('trees', len(trees), file=sys.stderr)
json.dump(trees, open(os.path.join(T, 'trees_dt.json'), 'w'), separators=(',', ':'))

# ---- cycling network ----
cyc = []
for f in json.load(open(os.path.join(T, 'cycling.geojson')))['features']:
    p = f['properties']; g = f['geometry']
    lines = g['coordinates'] if g['type'] == 'MultiLineString' else [g['coordinates']]
    for ln in lines:
        if any(S < la < N and W < lo < E for lo, la in ln):
            cyc.append([p['INFRA_HIGHORDER'] or '', p['STREET_NAME'] or '', [[round(la, 6), round(lo, 6)] for lo, la in ln]])
print('cycling segments', len(cyc), file=sys.stderr)
json.dump(cyc, open(os.path.join(T, 'cycling_dt.json'), 'w'), separators=(',', ':'))

# ---- address points (for the in-app, offline "home address" search) ----
addr = {}
for row in csv.DictReader(open(os.path.join(T, 'addr.csv'), encoding='utf-8')):
    try: lon, lat = json.loads(row['geometry'])['coordinates'][0]
    except Exception: continue
    if not (S < lat < N and W < lon < E) or row['ADDRESS_STATUS'] == 'Retired': continue
    st = row['LINEAR_NAME_FULL'].strip(); num = row['ADDRESS_NUMBER'].strip()
    if not st or not num: continue
    addr.setdefault(st, {})[num] = [round(lat, 6), round(lon, 6)]
print('address streets', len(addr), 'points', sum(len(v) for v in addr.values()), file=sys.stderr)
json.dump(addr, open(os.path.join(T, 'addr_dt.json'), 'w'), separators=(',', ':'))
