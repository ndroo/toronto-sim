#!/bin/bash
# Downloads the City of Toronto Open Data used by Toronto Sim into tools/raw/tor/.
# Licence: Open Government Licence - Toronto (https://open.toronto.ca/open-data-license/).
# About 750 MB of downloads, ~3 GB once the 3D massing is unzipped.
# Resource links can change when the City republishes a dataset; if one 404s, find the
# new link on the dataset page (open.toronto.ca/dataset/<name>) and update it here.
set -euo pipefail
cd "$(dirname "$0")"; mkdir -p raw/tor; cd raw/tor
U=https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset
get() { [ -s "$1" ] && { echo "have $1"; return; }; echo "get  $1"; curl -fL --retry 3 -A toronto-sim-data/1.0 -o "$1.part" "$2" && mv "$1.part" "$1"; }

# 3D Massing (multipatch, 2026): open.toronto.ca/dataset/3d-massing
get mp2026.zip "$U/387b2e3b-2a76-4199-8b3b-0b7d22e2ec10/resource/9925f118-2bae-4da5-aa23-41797e33eb5c/download/3DMassingMultipatch_2026_WGS84.zip"
# Street Tree Data: open.toronto.ca/dataset/street-tree-data
get trees.csv "$U/6ac4569e-fd37-4cbc-ac63-db3624c5f6a2/resource/4dfca998-1405-45a2-b7f4-12a82f8a7c98/download/Current%20Street%20Tree%20Data%20-%204326.csv"
# Cycling Network: open.toronto.ca/dataset/cycling-network
get cycling.geojson "$U/abbe5ee3-e249-4f86-a219-f0022eaddcc9/resource/023da9a2-8848-4e10-9cad-e7f9119cd874/download/cycling-network%20-%204326.geojson"
# Address Points (Municipal): open.toronto.ca/dataset/address-points-municipal-toronto-one-address-repository
get addr.csv "$U/abedd8bc-e3dd-4d45-8e69-79165a76e4fa/resource/64d4e54b-738f-4cd9-a9e7-8050fac8a52f/download/address-points-4326.csv"
# Public Art: open.toronto.ca/dataset/public-art
get publicart.geojson "$U/bfdc6aa8-7ea6-4225-a3f7-e13d1d2b4018/resource/6bcc0225-14f0-4ff2-908c-48b0c457026e/download/public-art-4326.geojson"

[ -d mp/3DMassingMultipatch_2026_WGS84.gdb ] || { echo "unzip mp2026.zip"; mkdir -p mp; unzip -q -o mp2026.zip -d mp; }
echo "done: tools/raw/tor"
