// Pong native macOS desktop shell (Electron).
// Serves frontend/dist over the privileged secure origin pong://app so localStorage,
// Web Crypto (SHA-256 trail), WebGL2, ONNX WASM workers, and microphone capture all work natively.
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, Menu, protocol, session, shell, systemPreferences } = require('electron');
const {
  APP_ORIGIN,
  APP_SCHEME,
  isAllowedNavigationUrl,
  isAllowedPermission,
  isLoopbackDevUrl,
  isSafeExternalUrl,
  resolveAppAssetPath,
} = require('./protocol.cjs');

const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const DEV_URL = isLoopbackDevUrl(process.env.PONG_DEV_URL) ? process.env.PONG_DEV_URL : null;
const DEV_ORIGIN = DEV_URL ? new URL(DEV_URL).origin : null;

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

function registerAppProtocol() {
  protocol.handle(APP_SCHEME, async (request) => {
    const resolved = resolveAppAssetPath(DIST_DIR, request.url);
    if (!resolved.ok) {
      return new Response('Forbidden', { status: resolved.status });
    }
    try {
      const stat = await fs.promises.stat(resolved.filePath);
      if (stat.isFile()) {
        const body = await fs.promises.readFile(resolved.filePath);
        return new Response(body, {
          status: 200,
          headers: { 'content-type': resolved.contentType },
        });
      }
    } catch {
      // Fall through to SPA index only for extensionless client routes
    }
    if (!resolved.hasExtension) {
      try {
        const html = await fs.promises.readFile(path.join(DIST_DIR, 'index.html'));
        return new Response(html, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      } catch {
        return new Response('App bundle missing index.html', { status: 500 });
      }
    }
    return new Response('Not found', { status: 404 });
  });
}

function configurePermissions() {
  const ses = session.defaultSession;
  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    const origin = requestingOrigin || (webContents ? new URL(webContents.getURL()).origin : '');
    return isAllowedPermission(permission, origin, DEV_ORIGIN);
  });
  ses.setPermissionRequestHandler(async (webContents, permission, callback) => {
    let origin = '';
    try {
      origin = new URL(webContents.getURL()).origin;
    } catch {
      origin = '';
    }
    if (!isAllowedPermission(permission, origin, DEV_ORIGIN)) {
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

  app.whenReady().then(() => {
    app.setName('Pong');
    registerAppProtocol();
    configurePermissions();
    buildAppMenu();
    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
