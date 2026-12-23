// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// "Install on devices": lets an app be installed from the browser to a phone or computer.
//
// On writes a web app manifest, two icons and a marked block in src/index.html. Off removes the same.
// There is no service worker on purpose: nothing is cached on anyone's device, so Off needs no clean-up
// in browsers. An app someone already installed stays on their device and keeps opening the live app.
//
// The app's files are the only record of the choice. They are part of the code fingerprint, so changing
// it means a new review before Deploy or Publish.
const DIR = '/work/app';
const INDEX = `${DIR}/src/index.html`;
const MANIFEST = `${DIR}/public/app.webmanifest`;
export const ICON_SIZES = [192, 512];
const iconFile = (size) => `${DIR}/public/app-icon-${size}.png`;
const START = '<!-- ambivo-install:start -->';
const END = '<!-- ambivo-install:end -->';
// The page is the partner's file and this server is shared, so a huge one is refused before any search.
const INDEX_MAX = 64 * 1024;
const BLOCK = [
  START,
  '<link rel="manifest" href="app.webmanifest" />',
  '<link rel="apple-touch-icon" href="app-icon-192.png" />',
  END,
].map((l) => `    ${l}\n`).join('');

export const isOn = (html) => String(html).includes(START);

/** The page without our block. null when the marker lines were edited and the block cannot be told apart. */
function withoutBlock(html) {
  const count = (m) => html.split(m).length - 1;
  if (!count(START) && !count(END)) return html;
  const from = html.indexOf(START), to = html.indexOf(END);
  if (count(START) !== 1 || count(END) !== 1 || to < from) return null;
  // Exactly what On wrote comes out exactly. Otherwise (other line ends) whole lines from marker to marker.
  if (html.includes(BLOCK)) return html.replace(BLOCK, '');
  const line = html.lastIndexOf('\n', from) + 1;
  const start = html.slice(line, from).trim() ? from : line;
  const eol = html.indexOf('\n', to);
  const end = eol >= 0 && !html.slice(to + END.length, eol).trim() ? eol + 1 : to + END.length;
  return html.slice(0, start) + html.slice(end);
}

/** True when the app's build copies public/ (where the manifest and icons go). */
function copiesPublic(angularJson) {
  let cfg;
  try { cfg = JSON.parse(angularJson); } catch { return false; }
  return Object.values(cfg?.projects || {}).some((p) => (p?.architect?.build || p?.targets?.build)?.options?.assets
    ?.some?.((a) => a === 'public' || String(a?.input || '').replace(/^\.\//, '').replace(/\/$/, '') === 'public'));
}

/** A PNG of exactly this size, from base64. null when it is anything else. */
export function iconFrom(b64, size) {
  if (typeof b64 !== 'string' || b64.length > 280_000) return null;
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 33 || buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  return buf.readUInt32BE(16) === size && buf.readUInt32BE(20) === size ? buf : null;
}

export function manifest(name) {
  return `${JSON.stringify({
    name, short_name: name.slice(0, 30), start_url: './', scope: './', display: 'standalone',
    background_color: '#ffffff', theme_color: '#ffffff',
    icons: ICON_SIZES.map((s) => ({ src: `app-icon-${s}.png`, sizes: `${s}x${s}`, type: 'image/png' })),
  }, null, 2)}\n`;
}

/**
 * Turn the choice on or off in the project's files. The container must be running.
 * @returns [status, body]
 */
export async function setInstallable({ driver, id, name, on, icons }) {
  const read = await driver.readFile(id, INDEX).catch(() => null);
  if (!read) return [409, { error: 'There is no app yet. Build the app first.' }];
  if (read.length > INDEX_MAX) return [409, { error: 'src/index.html is larger than 64 KB. Ask the assistant to make it smaller.' }];
  const html = read.toString('utf8');
  const rest = withoutBlock(html);
  if (rest === null) return [409, { error: 'The install lines in src/index.html were edited. Ask the assistant to remove them.' }];
  if (!on) {
    // Only what On wrote is removed. An app that never had it keeps its files.
    if (!isOn(html)) return [200, { on: false }];
    await driver.writeFile(id, INDEX, rest);
    await driver.sh(id, `rm -f '${[MANIFEST, ...ICON_SIZES.map(iconFile)].join("' '")}'`);
    return [200, { on: false }];
  }
  const pngs = ICON_SIZES.map((s) => iconFrom(icons?.[s], s));
  if (pngs.some((p) => !p)) return [400, { error: 'The app icons could not be made. Reload the page and try again.' }];
  const own = [409, { error: 'This app already has its own install setup. Ask the assistant to change it.' }];
  if (/rel\s*=\s*["']?manifest\b/i.test(rest)) return own;
  if (!isOn(html)) {
    // Files of the same names that we did not write are the app's own. Off would delete them.
    for (const path of [MANIFEST, ...ICON_SIZES.map(iconFile)]) {
      if (await driver.readFile(id, path).catch(() => null)) return own;
    }
  }
  const config = await driver.readFile(id, `${DIR}/angular.json`).catch(() => null);
  if (!config || !copiesPublic(config.toString('utf8'))) {
    return [409, { error: 'The app does not publish its public folder. Ask the assistant to fix angular.json.' }];
  }
  const head = rest.toLowerCase().indexOf('</head>');
  if (head < 0) return [409, { error: 'src/index.html has no </head> line. Ask the assistant to fix it.' }];
  const line = rest.lastIndexOf('\n', head) + 1;
  const at = rest.slice(line, head).trim() ? head : line;
  // The files first, the link last: a failure part way leaves the choice off.
  await driver.writeFile(id, MANIFEST, manifest(name));
  for (let i = 0; i < ICON_SIZES.length; i++) await driver.writeFile(id, iconFile(ICON_SIZES[i]), pngs[i]);
  await driver.writeFile(id, INDEX, rest.slice(0, at) + BLOCK + rest.slice(at));
  return [200, { on: true }];
}

export async function installableState(driver, id) {
  const read = await driver.readFile(id, INDEX).catch(() => null);
  return { on: !!read && isOn(read.toString('utf8')) };
}
