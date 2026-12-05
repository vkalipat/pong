#!/usr/bin/env node
// Generates frontend/build/icon.png (1024x1024 macOS grid) and frontend/build/icon.icns
// from the Pong mark using headless Chrome + macOS sips/iconutil.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_DIR = resolve(ROOT, 'build');
const PNG_PATH = resolve(BUILD_DIR, 'icon.png');
const ICNS_PATH = resolve(BUILD_DIR, 'icon.icns');
const ICONSET_DIR = resolve(BUILD_DIR, 'Pong.iconset');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function findFreePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => res(port));
    });
  });
}

// macOS icon grid: 824x824 squircle centered in 1024x1024 canvas (100px optical margin)
const ICON_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body { margin: 0; padding: 0; width: 1024px; height: 1024px; background: transparent; overflow: hidden; }
  svg { display: block; width: 1024px; height: 1024px; }
</style>
</head>
<body>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" fill="none">
  <defs>
    <filter id="drop" x="-12%" y="-10%" width="124%" height="128%">
      <feDropShadow dx="0" dy="22" stdDeviation="24" flood-color="#000000" flood-opacity="0.46" />
    </filter>
    <linearGradient id="bg" x1="120" y1="90" x2="900" y2="930" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#17293a" />
      <stop offset="52%" stop-color="#0b141e" />
      <stop offset="100%" stop-color="#05090e" />
    </linearGradient>
    <linearGradient id="top-sheen" x1="512" y1="100" x2="512" y2="540" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.14" />
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
    </linearGradient>
    <linearGradient id="rim" x1="120" y1="100" x2="900" y2="924" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.46" />
      <stop offset="50%" stop-color="#ffffff" stop-opacity="0.14" />
      <stop offset="100%" stop-color="#5eead4" stop-opacity="0.38" />
    </linearGradient>
    <linearGradient id="paddle" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ffffff" />
      <stop offset="100%" stop-color="#cbd5e1" />
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#5eead4" stop-opacity="0.62" />
      <stop offset="55%" stop-color="#2dd4bf" stop-opacity="0.18" />
      <stop offset="100%" stop-color="#2dd4bf" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="orb" cx="34%" cy="28%" r="72%">
      <stop offset="0%" stop-color="#f0fdfa" />
      <stop offset="44%" stop-color="#5eead4" />
      <stop offset="100%" stop-color="#0d9488" />
    </radialGradient>
  </defs>

  <g filter="url(#drop)">
    <rect x="100" y="100" width="824" height="824" rx="188" fill="url(#bg)" />
    <rect x="100" y="100" width="824" height="824" rx="188" fill="url(#top-sheen)" />
    <rect x="103" y="103" width="818" height="818" rx="185" stroke="url(#rim)" stroke-width="6" />
  </g>

  <rect x="252" y="258" width="94" height="340" rx="47" fill="url(#paddle)" />
  <rect x="678" y="426" width="94" height="340" rx="47" fill="url(#paddle)" />

  <circle cx="400" cy="452" r="22" fill="#5eead4" fill-opacity="0.38" />
  <circle cx="524" cy="512" r="176" fill="url(#glow)" />
  <circle cx="524" cy="512" r="86" fill="url(#orb)" />
  <circle cx="496" cy="482" r="22" fill="#ffffff" fill-opacity="0.62" />
</svg>
</body>
</html>`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUrl(url) {
  for (let i = 0; i < 40; i += 1) {
    try {
      const r = await fetch(url);
      if (r.ok) return r;
    } catch {}
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function connectCdp(wsUrl) {
  return new Promise((resolvePromise, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    ws.addEventListener('open', () =>
      resolvePromise({
        send(method, params = {}) {
          const id = nextId++;
          return new Promise((res, rej) => {
            pending.set(id, { res, rej });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        close: () => ws.close(),
      }),
    );
    ws.addEventListener('error', reject);
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    });
  });
}

async function renderIconPng() {
  mkdirSync(BUILD_DIR, { recursive: true });
  const cdpPort = await findFreePort();
  const profileDir = mkdtempSync(join(tmpdir(), 'pong-icon-chrome-'));
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${cdpPort}`,
      '--window-size=1024,1024',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  try {
    const listRes = await waitUrl(`http://127.0.0.1:${cdpPort}/json/list`);
    const list = await listRes.json();
    const wsUrl = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
    if (!wsUrl) throw new Error('No CDP page target found');
    const cdp = await connectCdp(wsUrl);
    try {
      await cdp.send('Page.enable');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1024,
        height: 1024,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
      await cdp.send('Page.navigate', { url: `data:text/html;charset=utf-8,${encodeURIComponent(ICON_HTML)}` });
      await sleep(500);
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(PNG_PATH, Buffer.from(data, 'base64'));
    } finally {
      cdp.close();
    }
  } finally {
    chrome.kill('SIGTERM');
    await sleep(200);
    rmSync(profileDir, { recursive: true, force: true });
  }
}

function buildIcns() {
  rmSync(ICONSET_DIR, { recursive: true, force: true });
  mkdirSync(ICONSET_DIR, { recursive: true });
  const specs = [
    ['icon_16x16.png', 16],
    ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32],
    ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128],
    ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256],
    ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512],
    ['icon_512x512@2x.png', 1024],
  ];
  for (const [name, px] of specs) {
    execFileSync('/usr/bin/sips', ['-z', String(px), String(px), PNG_PATH, '--out', resolve(ICONSET_DIR, name)], {
      stdio: 'ignore',
    });
  }
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', ICONSET_DIR, '-o', ICNS_PATH], { stdio: 'inherit' });
  rmSync(ICONSET_DIR, { recursive: true, force: true });
}

await renderIconPng();
buildIcns();
console.log(`Generated ${PNG_PATH} and ${ICNS_PATH}`);
