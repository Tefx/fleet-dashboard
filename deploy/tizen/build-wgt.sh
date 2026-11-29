#!/usr/bin/env bash
set -euo pipefail

source_dir=$(cd -- "$(dirname -- "$0")" && pwd)
check=false
hub=''
seed_requested=false
profile=''
output="$source_dir/build"

usage() {
  printf '%s\n' 'Usage: build-wgt.sh [--check] [--default-hub URL] [--profile PROFILE] [--output-dir DIR]'
}
fail() { printf '%s\n' "$*" >&2; exit 1; }

while (($#)); do
  case "$1" in
    --check) check=true; shift ;;
    --default-hub|--profile|--output-dir)
      (($# >= 2)) && [[ -n "$2" && "$2" != --* ]] || fail "Missing value for $1"
      case "$1" in
        --default-hub) hub=$2; seed_requested=true ;;
        --profile) profile=$2 ;;
        --output-dir) output=$2 ;;
      esac
      shift 2 ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; fail "Unknown argument: $1" ;;
  esac
done

stage=$(mktemp -d "${TMPDIR:-/tmp}/fleet-tizen.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$stage/assets"
for file in config.xml index.html tizen-shell.css lan-discovery.js tizen-shell.js assets/icon.png assets/splash.png; do
  cp -- "$source_dir/$file" "$stage/$file"
done

node --check "$stage/lan-discovery.js"
node --check "$stage/tizen-shell.js"
node - "$stage" "$seed_requested" "$hub" <<'NODE'
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const [stage, shouldSeed, hub] = process.argv.slice(2);
const html = readFileSync(join(stage, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
const expected = ['$WEBAPIS/webapis/webapis.js', 'seed.js', 'lan-discovery.js', 'tizen-shell.js'];
if (scripts.length !== expected.length || scripts.some(([, attrs, code], i) =>
    attrs.trim() !== `defer src="${expected[i]}"` || code.trim())) {
  throw new Error('Expected only the four deferred classic scripts in load order');
}
for (const file of expected.slice(2)) {
  const code = readFileSync(join(stage, file), 'utf8');
  if (/\b(?:import|export)\s*(?:\(|\{|\*|[\w'\"])/.test(code) || /\b(?:innerHTML|outerHTML|insertAdjacentHTML|seed\.json)\b/.test(code)) {
    throw new Error(`Unsupported syntax in ${file}`);
  }
}
for (const [file, width, height] of [['icon.png', 512, 512], ['splash.png', 1920, 1080]]) {
  const png = readFileSync(join(stage, 'assets', file));
  if (png.length < 45 || png.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452' ||
      png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height || png[24] !== 8 || png[25] !== 6 ||
      png.subarray(-12).toString('hex') !== '0000000049454e44ae426082') {
    throw new Error(`Unexpected PNG header or dimensions: ${file}`);
  }
}
if (shouldSeed === 'true') {
  const { runInNewContext } = require('node:vm');
  const window = {};
  runInNewContext(readFileSync(join(stage, 'lan-discovery.js'), 'utf8'), { window, URL });
  const origin = window.FleetLanDiscovery.origin(hub);
  if (!origin) throw new Error('Default hub must be an HTTP(S) origin without credentials or parameters');
  writeFileSync(join(stage, 'seed.js'), `window.FLEET_TIZEN_SEED = ${JSON.stringify(origin)};\n`);
}
NODE

manifest="$stage/config.xml"
xmllint --nonet --noout "$manifest"
widget="/*[local-name()='widget' and namespace-uri()='http://www.w3.org/ns/widgets']"
ns="namespace-uri()='http://tizen.org/ns/widgets'"
w3c="namespace-uri()='http://www.w3.org/ns/widgets'"
xml_check() {
  [[ "$(xmllint --nonet --xpath "boolean($1)" "$manifest")" == true ]] || fail "Invalid Tizen manifest: $2"
}
xml_check "$widget[@width='1920' and @height='1080']" 'resolution'
xml_check "$widget/*[local-name()='application' and $ns and @required_version='6.5']" 'minimum platform'
xml_check "$widget/*[local-name()='profile' and $ns and @name='tv-samsung']" 'TV profile'
xml_check "$widget/*[local-name()='setting' and $ns and @screen-orientation='landscape' and @hwkey-event='enable' and @pointing-device-support='disable' and @context-menu='disable']" 'TV settings'
xml_check "$widget/*[local-name()='content' and $w3c and @src='index.html']" 'entrypoint'
xml_check "$widget/*[local-name()='feature' and $w3c and @name='http://tizen.org/feature/screen.size.normal.1080.1920']" 'TV resolution feature'
xml_check "$widget/*[local-name()='icon' and $w3c and @src='assets/icon.png']" 'icon'
xml_check "$widget/*[local-name()='metadata' and $ns and @key='fleet.launch-splash' and @value='assets/splash.png']" 'launch splash'
xml_check "$widget/*[local-name()='access' and $w3c and @origin='*' and @subdomains='true']" 'network access'
for privilege in http://tizen.org/privilege/{tv.inputdevice,internet} http://developer.samsung.com/privilege/network.public; do
  xml_check "$widget/*[local-name()='privilege' and $ns and @name='$privilege']" "$privilege"
done

if $check; then
  printf '%s\n' 'Tizen manifest, classic scripts, assets, and isolated staging verified.'
  exit 0
fi

if [[ -n "$profile" ]]; then
  command -v tizen >/dev/null || fail 'Tizen CLI not found; omit --profile for an unsigned staging ZIP.'
  tizen package -t wgt -s "$profile" -- "$stage"
  shopt -s nullglob
  packages=("$stage"/*.wgt)
  ((${#packages[@]} == 1)) || fail 'Expected exactly one signed WGT from Tizen CLI.'
  artifact=${packages[0]}
  filename=FleetDashboard.wgt
else
  artifact="$stage/FleetDashboard.zip"
  filename=FleetDashboard.zip
  (cd "$stage" && zip -q -r "$artifact" .)
fi
mkdir -p -- "$output"
cp -- "$artifact" "$output/$filename"
printf '%s\n' "$output/$filename"
