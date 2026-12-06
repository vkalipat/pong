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
const ALLOWED_HAPTIC_PATTERNS = new Set(['generic', 'alignment', 'levelChange']);

function isValidHapticPattern(pattern) {
  return typeof pattern === 'string' && ALLOWED_HAPTIC_PATTERNS.has(pattern);
}

function mimeForFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

/**
 * Normalizes a URL's origin in Node (where custom non-special schemes like `pong://app/`
 * yield `url.origin === 'null'` under WHATWG URL parsing).
 * Requires exact `pong://app` with no port or userinfo for the packaged app origin.
 */
function originOfUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol === `${APP_SCHEME}:`) {
    if (parsed.hostname.toLowerCase() === APP_HOST && !parsed.port && !parsed.username && !parsed.password) {
      return APP_ORIGIN;
    }
    return null;
  }
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin && parsed.origin !== 'null') {
    return parsed.origin;
  }
  return null;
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

function resolveDevUrl(envUrl, isPackaged) {
  if (isPackaged) return null;
  return isLoopbackDevUrl(envUrl) ? envUrl : null;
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
  const origin = originOfUrl(rawUrl);
  if (!origin) return false;
  if (origin === APP_ORIGIN) return true;
  if (devOrigin && origin === devOrigin) return true;
  return false;
}

/**
 * Evaluates Electron permission checks and requests strictly:
 * - Only trusted app origin (or loopback dev origin when unpackaged)
 * - Main frame only
 * - For `media`, audio-only (microphone); video and mixed audio+video are denied
 */
function isAllowedPermission(permission, requestingUrlOrOrigin, devOrigin, details = {}) {
  if (!ALLOWED_PERMISSIONS.has(permission)) return false;
  if (details.isMainFrame === false) return false;

  const origin = originOfUrl(requestingUrlOrOrigin);
  if (!origin) return false;
  const trusted = origin === APP_ORIGIN || (Boolean(devOrigin) && origin === devOrigin);
  if (!trusted) return false;

  if (permission === 'media') {
    if (Array.isArray(details.mediaTypes)) {
      if (details.mediaTypes.length === 0) return false;
      return details.mediaTypes.every((t) => t === 'audio');
    }
    if (typeof details.mediaType === 'string') {
      return details.mediaType === 'audio';
    }
    return false;
  }

  return true;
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

  if (originOfUrl(requestUrl) !== APP_ORIGIN) {
    return { ok: false, status: 403 };
  }
  const parsed = new URL(requestUrl);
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

/** Parses a single HTTP bytes Range header (`bytes=start-end`) against a total size. */
function parseByteRange(rangeHeader, totalSize) {
  if (typeof rangeHeader !== 'string' || !rangeHeader.startsWith('bytes=') || totalSize <= 0) return null;
  const spec = rangeHeader.slice('bytes='.length).split(',')[0]?.trim();
  if (!spec) return null;
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;
  let start;
  let end;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Math.min(totalSize - 1, Number(rawEnd)) : totalSize - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalSize) {
    return { invalid: true };
  }
  return { invalid: false, start, end };
}

module.exports = {
  APP_SCHEME,
  APP_HOST,
  APP_ORIGIN,
  MIME_TYPES,
  mimeForFile,
  originOfUrl,
  isLoopbackDevUrl,
  resolveDevUrl,
  isSafeExternalUrl,
  isAllowedNavigationUrl,
  isAllowedPermission,
  isValidHapticPattern,
  resolveAppAssetPath,
  parseByteRange,
};
