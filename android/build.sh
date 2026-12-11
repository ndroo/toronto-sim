#!/bin/bash
# Builds the Toronto Sim APK without Gradle: aapt2 + javac + d8 + apksigner.
set -euo pipefail
cd "$(dirname "$0")"
# Android SDK: set ANDROID_HOME (or ANDROID_SDK_ROOT); needs build-tools and platforms;android-35.
SDK=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-/opt/homebrew/share/android-commandlinetools}}
BT=${BUILD_TOOLS:-$(ls -d "$SDK"/build-tools/* 2>/dev/null | sort -V | tail -1)}
JAR=$SDK/platforms/android-35/android.jar
[ -f "$JAR" ] || { echo "android-35 platform not found in $SDK (sdkmanager 'platforms;android-35' 'build-tools;35.0.0')"; exit 1; }
[ -f ../web/data/toronto.js ] || { echo "web/data/toronto.js missing: see README (Building the city data)"; exit 1; }
OUT=build
rm -rf $OUT && mkdir -p $OUT/classes $OUT/assets/web/data $OUT/assets/web/dist

# 1. game assets
(cd ../web && npx esbuild src/main.js --bundle --format=iife --minify --target=chrome90 --outfile=dist/game.js --log-level=warning)
cp ../web/index.html $OUT/assets/web/
cp ../web/data/toronto.js $OUT/assets/web/data/
cp ../web/dist/game.js $OUT/assets/web/dist/

# 2. manifest + assets -> base apk
$BT/aapt2 link -o $OUT/base.apk -I $JAR --manifest AndroidManifest.xml -A $OUT/assets \
  --min-sdk-version 26 --target-sdk-version 30 -0 js -0 html

# 3. java -> dex
javac -nowarn --release 11 -cp $JAR -d $OUT/classes $(find src -name '*.java') 2> $OUT/javac.log || { cat $OUT/javac.log; exit 1; }
$BT/d8 --release --min-api 26 --lib $JAR --output $OUT $(find $OUT/classes -name '*.class')
(cd $OUT && zip -q -j base.apk classes.dex)

# 4. align + sign (local debug key)
[ -f debug.keystore ] || keytool -genkeypair -keystore debug.keystore -storepass android -keypass android -alias ride \
  -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Toronto Sim Debug" >/dev/null 2>&1
$BT/zipalign -f -p 4 $OUT/base.apk $OUT/aligned.apk
$BT/apksigner sign --ks debug.keystore --ks-pass pass:android --key-pass pass:android --out $OUT/TorontoSim.apk $OUT/aligned.apk
ls -lh $OUT/TorontoSim.apk
