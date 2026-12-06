// Pong native macOS desktop shell (Electron).
// Serves frontend/dist over the privileged secure origin pong://app so localStorage,
// Web Crypto (SHA-256 trail), WebGL2, ONNX WASM workers, and microphone capture work natively.
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell, systemPreferences } = require('electron');
const { startPongDaemon } = require('../daemon/server.cjs');
const {
  APP_ORIGIN,
  APP_SCHEME,
  isAllowedNavigationUrl,
  isAllowedPermission,
  isSafeExternalUrl,
  isValidHapticPattern,
  parseByteRange,
  resolveAppAssetPath,
  resolveDevUrl,
} = require('./protocol.cjs');

const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const DEV_URL = resolveDevUrl(process.env.PONG_DEV_URL, app.isPackaged);
const DEV_ORIGIN = DEV_URL ? new URL(DEV_URL).origin : null;

const DESKTOP_CSP = [
  "default-src 'self' pong:",
  "script-src 'self' pong: 'wasm-unsafe-eval' blob:",
  "worker-src 'self' pong: blob:",
  "style-src 'self' pong: 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' pong: https://fonts.gstatic.com data:",
  "img-src 'self' pong: data: blob:",
  "connect-src 'self' pong: https: http://127.0.0.1:* http://localhost:*",
  "frame-src http://127.0.0.1:* http://localhost:* https:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

let mainWindow = null;
let nativeHaptics = null;
let daemonHandle = null;
let isShuttingDown = false;

function isTrustedMainFrame(event) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event.sender !== mainWindow.webContents) return false;
  if (!event.senderFrame || event.senderFrame !== mainWindow.webContents.mainFrame) return false;
  return isAllowedNavigationUrl(event.senderFrame.url || '', DEV_ORIGIN);
}

function registerDaemonInfoIpc() {
  ipcMain.on('pong:daemon-info', (event) => {
    if (!isTrustedMainFrame(event)) {
      event.returnValue = { url: '', token: '' };
      return;
    }
    event.returnValue = daemonHandle
      ? { url: daemonHandle.url, token: daemonHandle.token }
      : { url: '', token: '' };
  });
}

function loadNativeHaptics() {
  if (process.platform !== 'darwin') return null;
  const unpackedDir = __dirname.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
  const candidates = [
    path.join(unpackedDir, 'native', 'pong_haptics.node'),
    path.join(__dirname, 'native', 'pong_haptics.node'),
  ];
  for (const candidate of candidates) {
    try {
      const mod = require(candidate);
      if (mod && typeof mod.perform === 'function') return mod;
    } catch {
      // Try next path or fall back silently when addon isn't built
    }
  }
  return null;
}

function registerHapticsIpc() {
  nativeHaptics = loadNativeHaptics();
  ipcMain.on('pong:haptic', (event, pattern) => {
    if (!nativeHaptics || !isValidHapticPattern(pattern)) return;
    if (!isTrustedMainFrame(event)) return;
    try {
      nativeHaptics.perform(pattern);
    } catch {
      // Ignore hardware/system-preference no-ops
    }
  });
}

function buildAppMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        ...(DEV_URL ? [{ role: 'toggleDevTools' }] : []),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac ? [{ type: 'separator' }, { role: 'front' }] : [{ role: 'close' }]),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function buildFileResponse(filePath, contentType, size, request) {
  const isHtml = contentType.startsWith('text/html');
  const baseHeaders = {
    'content-type': contentType,
    'accept-ranges': 'bytes',
    ...(isHtml ? { 'content-security-policy': DESKTOP_CSP } : {}),
  };

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: { ...baseHeaders, 'content-length': String(size) },
    });
  }

  const rangeHeader = request.headers.get('range');
  if (rangeHeader) {
    const parsed = parseByteRange(rangeHeader, size);
    if (parsed?.invalid) {
      return new Response('Range Not Satisfiable', {
        status: 416,
        headers: { 'content-range': `bytes */${size}` },
      });
    }
    if (parsed) {
      const length = parsed.end - parsed.start + 1;
      const stream = fs.createReadStream(filePath, { start: parsed.start, end: parsed.end });
      return new Response(Readable.toWeb(stream), {
        status: 206,
        headers: {
          ...baseHeaders,
          'content-range': `bytes ${parsed.start}-${parsed.end}/${size}`,
          'content-length': String(length),
        },
      });
    }
  }

  const stream = fs.createReadStream(filePath);
  return new Response(Readable.toWeb(stream), {
    status: 200,
    headers: { ...baseHeaders, 'content-length': String(size) },
  });
}

function registerAppProtocol() {
  protocol.handle(APP_SCHEME, async (request) => {
    const resolved = resolveAppAssetPath(DIST_DIR, request.url);
    if (!resolved.ok) {
      return new Response('Forbidden', { status: resolved.status });
    }
    try {
      const stat = await fs.promises.stat(resolved.filePath);
      if (stat.isFile()) {
        return buildFileResponse(resolved.filePath, resolved.contentType, stat.size, request);
      }
    } catch {
      // Fall through to SPA index only for extensionless client routes
    }
    if (!resolved.hasExtension) {
      const indexPath = path.join(DIST_DIR, 'index.html');
      try {
        const stat = await fs.promises.stat(indexPath);
        return buildFileResponse(indexPath, 'text/html; charset=utf-8', stat.size, request);
      } catch {
        return new Response('App bundle missing index.html', { status: 500 });
      }
    }
    return new Response('Not found', { status: 404 });
  });
}

function configurePermissions() {
  const ses = session.defaultSession;
  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const targetUrl =
      (details && typeof details.securityOrigin === 'string' && details.securityOrigin !== 'null'
        ? details.securityOrigin
        : '') ||
      (requestingOrigin && requestingOrigin !== 'null' ? requestingOrigin : '') ||
      (webContents ? webContents.getURL() : '');
    return isAllowedPermission(permission, targetUrl, DEV_ORIGIN, {
      isMainFrame: details?.isMainFrame,
      mediaType: details?.mediaType,
    });
  });

  ses.setPermissionRequestHandler(async (webContents, permission, callback, details) => {
    const targetUrl =
      (details && typeof details.requestingUrl === 'string' ? details.requestingUrl : '') ||
      (webContents ? webContents.getURL() : '');
    const allowed = isAllowedPermission(permission, targetUrl, DEV_ORIGIN, {
      isMainFrame: details?.isMainFrame,
      mediaTypes: details?.mediaTypes,
    });
    if (!allowed) {
      callback(false);
      return;
    }
    if (permission === 'media' && process.platform === 'darwin') {
      try {
        const granted = await systemPreferences.askForMediaAccess('microphone');
        callback(granted);
        return;
      } catch {
        callback(false);
        return;
      }
    }
    callback(true);
  });
}

function createMainWindow() {
  const win = new BrowserWindow({
    title: 'Pong',
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#070c12',
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 18, y: 15 },
        }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigationUrl(url, DEV_ORIGIN)) {
      event.preventDefault();
      if (isSafeExternalUrl(url)) {
        void shell.openExternal(url);
      }
    }
  });

  win.webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
    if (!isMainFrame) return;
    if (!isAllowedNavigationUrl(url, DEV_ORIGIN)) {
      event.preventDefault();
      if (isSafeExternalUrl(url)) {
        void shell.openExternal(url);
      }
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  const targetUrl = DEV_URL ?? `${APP_ORIGIN}/`;
  void win.loadURL(targetUrl);
  mainWindow = win;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    app.setName('Pong');
    daemonHandle = await startPongDaemon({
      allowedOrigins: DEV_ORIGIN ? [DEV_ORIGIN] : [APP_ORIGIN],
      pickFolder: async () => {
        const res = await dialog.showOpenDialog(mainWindow || undefined, {
          properties: ['openDirectory'],
          title: 'Add Project Folder',
        });
        return res.canceled ? null : (res.filePaths[0] || null);
      },
    });
    registerAppProtocol();
    configurePermissions();
    registerDaemonInfoIpc();
    registerHapticsIpc();
    buildAppMenu();
    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  });

  app.on('before-quit', (event) => {
    if (daemonHandle && !isShuttingDown) {
      isShuttingDown = true;
      event.preventDefault();
      const handle = daemonHandle;
      daemonHandle = null;
      void Promise.race([
        handle.close(),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]).finally(() => {
        app.quit();
      });
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
