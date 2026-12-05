// Pure URL, asset resolution, and permission guard helpers for the Pong desktop shell.
// Kept dependency-free so unit tests verify every security boundary directly.
const path = require('node:path');

const APP_SCHEME = 'pong';
const APP_HOST = 'app';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
});

const ALLOWED_PERMISSIONS = new Set(['media', 'clipboard-sanitized-write']);

function mimeForFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

function isLoopbackDevUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  } catch {
    return false;
  }
}

function isSafeExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function isAllowedNavigationUrl(rawUrl, devOrigin) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === `${APP_SCHEME}:` && parsed.hostname === APP_HOST) return true;
    if (devOrigin && parsed.origin === devOrigin) return true;
    return false;
  } catch {
    return false;
  }
}

function isAllowedPermission(permission, requestingOrigin, devOrigin) {
  if (!ALLOWED_PERMISSIONS.has(permission)) return false;
  if (!requestingOrigin) return false;
  if (requestingOrigin === APP_ORIGIN) return true;
  if (devOrigin && requestingOrigin === devOrigin) return true;
  return false;
}

function resolveAppAssetPath(distDir, requestUrl) {
  const root = path.resolve(distDir);
  if (typeof requestUrl !== 'string') return { ok: false, status: 400 };
  const rawAfterScheme = requestUrl.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '').split(/[?#]/)[0] ?? '';
  let rawDecoded;
  try {
    rawDecoded = decodeURIComponent(rawAfterScheme);
  } catch {
    return { ok: false, status: 400 };
  }
  if (rawDecoded.includes('\0') || rawDecoded.includes('\\') || rawDecoded.split('/').includes('..')) {
    return { ok: false, status: 403 };
  }

  let parsed;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return { ok: false, status: 400 };
  }
  if (parsed.protocol !== `${APP_SCHEME}:` || parsed.hostname !== APP_HOST) {
    return { ok: false, status: 403 };
  }
  let decoded;
  try {
    decoded = decodeURIComponent(parsed.pathname);
  } catch {
    return { ok: false, status: 400 };
  }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.split('/').includes('..')) {
    return { ok: false, status: 403 };
  }
  const normalized = path.posix.normalize(decoded);
  if (normalized.startsWith('..') || normalized.includes('/../')) {
    return { ok: false, status: 403 };
  }
  const rel = normalized.replace(/^\/+/, '') || 'index.html';
  const resolved = path.resolve(root, rel);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    return { ok: false, status: 403 };
  }
  const hasExtension = path.extname(resolved).length > 0;
  return {
    ok: true,
    filePath: resolved,
    contentType: mimeForFile(resolved),
    hasExtension,
  };
}

module.exports = {
  APP_SCHEME,
  APP_HOST,
  APP_ORIGIN,
  MIME_TYPES,
  mimeForFile,
  isLoopbackDevUrl,
  isSafeExternalUrl,
  isAllowedNavigationUrl,
  isAllowedPermission,
  resolveAppAssetPath,
};
