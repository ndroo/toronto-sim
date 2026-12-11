# Toronto Sim

Ride a 3D downtown Toronto on your exercise bike's own screen. The city is rebuilt from
City of Toronto open data: real 3D buildings, 50,000 street trees, real bike lanes, real shop names and the City's public art. Every ride is a new route, your pedalling
drives the bike, and an AI rival (GHOST.AI) races you to the finish.

![Riding through the Financial District](docs/screenshots/ride-downtown.jpg)

| | |
|---|---|
| ![Start screen](docs/screenshots/start-screen.jpg) | ![Bike lane with raccoons and green bins](docs/screenshots/ride-street.jpg) |

> **Unofficial project.** Not affiliated with or endorsed by Peloton Interactive or the
> City of Toronto. Installing apps on your bike is at your own risk.

## What's in it

- **The real city:** City of Toronto 3D massing (stepped podiums, towers, pitched roofs),
  street trees, cycling network, streetcar tracks, CN Tower, Rogers Centre, the lake.
- **A new route every ride:** start from your home address, a random street, or a
  popular spot (Union Station, Kensington Market, the Distillery...), then pick 3, 5 or 8 km,
  ending at a landmark or looping back to where you started.
- **Traffic:** cars that respect one-way streets, give you room, wait at corners and turn
  through real intersections; pedestrians on the sidewalks; streetcars on the real tracks.
- **Local colour:** real business names on storefronts, public art with title and artist,
  and raccoons raiding green bins (+50 points if you spot one).
- **A race:** GHOST.AI matches your effort over the last few seconds (Easy, Even or Hard)
  and eases off or digs in to keep it close. Draft behind it for 30% less drag.
  "Pedal to start" means nobody moves until you do.
- **Challenges:** ride through the blue arches while holding a cadence, power, resistance
  or speed target.
- **City commentary:** short notes about landmarks and art as you pass, spoken aloud if
  you like. It can be turned down to landmarks only, or off.

## Play it in a browser

The city data is included, so you only need Node 18+ and Python 3:

```bash
cd web
npm install
npm run build
npm run serve
```

Open <http://localhost:8791>. Without a bike, use the **Browser test controls** panel
(cadence and resistance sliders, or Auto-ride).

## Put it on your bike

Tested on the original Peloton Bike (Android 11, 1920×1080 screen). The app reads cadence,
power and resistance from the bike's built-in sensor service. On other Android bikes or
tablets it looks for Bluetooth sensors instead: FTMS indoor bikes, cycling power meters,
speed/cadence sensors and heart-rate straps.

You need **Developer options** and **Wireless debugging** turned on for the bike. How to
get there depends on the bike's software version; this guide assumes you have it.

1. Install the [Android platform tools](https://developer.android.com/tools/releases/platform-tools) (`adb`).
2. On the bike, go to **Wireless debugging → Pair device with pairing code**. Then, on your computer:
   ```bash
   adb pair BIKE_IP:PAIRING_PORT      # enter the 6-digit code shown on the bike
   adb connect BIKE_IP:PORT           # the port on the main Wireless debugging screen
   ```
3. Build and install (see below), or install a released APK:
   ```bash
   adb install -r TorontoSim.apk
   ```
4. Open **Toronto Sim** from the bike's app list, or run:
   ```bash
   adb shell am start -n com.neoncity.ride/.MainActivity
   ```

**Leaving the app:** tap **MENU → Exit app** during a ride, **Exit** on the start screen,
or use the bike's Back gesture: during a ride it opens and closes the menu; on the start
screen it exits.

## Build the APK

Requirements: JDK 17+, Node 18+, and an Android SDK with `platforms;android-35` and
`build-tools;35.0.0` (Gradle is not needed).

```bash
cd web && npm install && cd ..
ANDROID_HOME=/path/to/android/sdk ./android/build.sh
```

The output is `android/build/TorontoSim.apk`. On its first run, `build.sh` creates a local
debug signing key at `android/debug.keystore`; it is git-ignored. Keep it, because Android
only installs updates signed with the same key.

## Settings and privacy

Settings are stored on the device (`localStorage`). Your **home address** is looked up
offline in the bundled City address points. It is never sent anywhere and never written
into the code. The app makes no network requests.

URL options for testing in a browser, for example `http://localhost:8791/?debug&seed=42`:

| Option | Effect |
|---|---|
| `debug` | FPS, triangle and building counts |
| `seed=N` | a specific route |
| `go` | skip the start screen |
| `at=M` | start M metres into the route |
| `fp` | first-person camera |
| `scale=0.8` | render resolution scale |
| `notraffic`, `lowfx` | performance comparisons |

On the bike, pass them with `adb shell am start -n com.neoncity.ride/.MainActivity --es q "'debug&go'"`.

## Rebuilding the city data

`web/data/toronto.js` (~7.6 MB) is generated. To rebuild it, for example to refresh the
data or change the play area (`BBOX` in the tools):

```bash
node tools/fetch-osm.mjs                  # OpenStreetMap via Overpass  -> tools/raw/*.json
./tools/fetch-toronto.sh                  # City of Toronto Open Data   -> tools/raw/tor/ (~750 MB download)
python3 tools/extract_tor.py              # trees, bike lanes, addresses
python3 -m venv tools/.venv && tools/.venv/bin/pip install -r tools/requirements.txt
tools/.venv/bin/python tools/extract_massing3d.py   # 3D massing -> roofs and walls (~6 min)
node tools/build-data.mjs                 # -> web/data/toronto.js (+ tools/preview.png)
```

## How it works

```
android/   Android shell: a full-screen WebView plus BikeBridge.java (sensor reading), built without Gradle
web/       the game: index.html, src/*.js (three.js), data/toronto.js
tools/     data pipeline: OSM + City of Toronto -> compact base64 arrays in toronto.js
docs/      screenshots
```

- **Routes** (`routegen.js`): Dijkstra over the street graph, run in the app. Starts are
  snapped to the middle of a street, destinations are landmarks, and random waypoints and
  per-ride cost jitter make each ride different. Bike lanes and trails are preferred, and
  riding against a one-way street is allowed but discouraged.
- **World** (`world.js`): buildings are extruded from the City's massing, with a shader that
  draws filtered windows, brick and shopfronts (no shimmer). Distant tiles are culled, and
  only towers stay visible far away. Roads are layered so there is no z-fighting. The rider
  keeps to the curb lane, or the bike lane when there is one.
- **Bike data** (`BikeBridge.java` → `window.BikeBridge.poll()`): binds to the bike's sensor
  service and registers a callback. It falls back to polling, then to Bluetooth, then to
  the system log.
- **Traffic and props** (`traffic.js`, `props.js`): instanced cars and pedestrians, streetcars
  on chained tram tracks, business signs on the facade facing the street (with a
  line-of-sight check), generated murals and sculptures, raccoons.

## Licence

- **Code:** [MIT](LICENSE).
- **City data** (`web/data/toronto.js`): ODbL 1.0, because it contains OpenStreetMap
  data. It also contains information licensed under the Open Government Licence – Toronto.
  See [web/data/LICENSE.md](web/data/LICENSE.md).
- Credits and third-party notices: [ATTRIBUTION.md](ATTRIBUTION.md).
