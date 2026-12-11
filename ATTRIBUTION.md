# Attribution and third-party notices

## Data

| What | Source | Licence |
|---|---|---|
| 3D building massing (roofs, podiums, towers) | City of Toronto Open Data: [3D Massing](https://open.toronto.ca/dataset/3d-massing/) | [Open Government Licence – Toronto](https://open.toronto.ca/open-data-license/) |
| Street trees | City of Toronto Open Data: [Street Tree Data](https://open.toronto.ca/dataset/street-tree-data/) | Open Government Licence – Toronto |
| Bike lanes and trails | City of Toronto Open Data: [Cycling Network](https://open.toronto.ca/dataset/cycling-network/) | Open Government Licence – Toronto |
| Addresses (offline home-address search) | City of Toronto Open Data: [Address Points](https://open.toronto.ca/dataset/address-points-municipal-toronto-one-address-repository/) | Open Government Licence – Toronto |
| Public art locations, titles, artists | City of Toronto Open Data: [Public Art](https://open.toronto.ca/dataset/public-art/) | Open Government Licence – Toronto |
| Streets, rail, streetcar tracks, water, parks, business names, more art locations | © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |

Contains information licensed under the Open Government Licence – Toronto.
Map data © OpenStreetMap contributors.

The combined database `web/data/toronto.js` is offered under the ODbL 1.0; see
[web/data/LICENSE.md](web/data/LICENSE.md).

## What the game does *not* contain

- **No artwork images.** Public art appears as its title and artist (factual data from the
  sources above) on a shape or wall pattern the game generates itself. No photos or copies
  of any artwork are included.
- **No logos.** Business names come from OpenStreetMap and are drawn as plain text.
- **No third-party game assets.** All models (riders, cars, streetcars, raccoons, trees)
  are built in code from simple shapes.

## Software

| Package | Use | Licence |
|---|---|---|
| [three.js](https://threejs.org/) 0.170 | 3D rendering (bundled into `web/dist/game.js`) | MIT |
| [esbuild](https://esbuild.github.io/) | bundler (build time only) | MIT |
| [Fiona](https://github.com/Toblerity/Fiona), [Shapely](https://github.com/shapely/shapely) | reading the City's 3D massing (data build only) | BSD-3-Clause |

## Bike sensor interface

The bike's built-in sensor service and its binder interface were documented by the
[Grupetto](https://github.com/selalipop/grupetto) project. Toronto Sim's
`BikeBridge.java` is a separate implementation written for this project; no Grupetto code
is included.

## Trademarks

Toronto Sim is an unofficial, independent project. It is not affiliated with, endorsed by,
or sponsored by Peloton Interactive, Inc. or the City of Toronto. "Peloton" is a trademark
of its owner and is used here only to describe the hardware this software runs on.
Business names appear only as places on the map.
