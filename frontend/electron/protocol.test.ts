import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const proto = require('./protocol.cjs') as {
  APP_ORIGIN: string;
  originOfUrl: (url: string) => string | null;
  isLoopbackDevUrl: (url: string) => boolean;
  resolveDevUrl: (envUrl: string | undefined, isPackaged: boolean) => string | null;
  isSafeExternalUrl: (url: string) => boolean;
  isAllowedNavigationUrl: (url: string, devOrigin?: string | null) => boolean;
  isAllowedPermission: (
    perm: string,
    urlOrOrigin: string,
    devOrigin?: string | null,
    details?: { isMainFrame?: boolean; mediaType?: string; mediaTypes?: string[] },
  ) => boolean;
  resolveAppAssetPath: (
    distDir: string,
    url: string,
  ) =>
    | { ok: true; filePath: string; contentType: string; hasExtension: boolean }
    | { ok: false; status: number };
  parseByteRange: (header: string, totalSize: number) => { invalid: boolean; start?: number; end?: number } | null;
};

describe('desktop protocol security', () => {
  const distDir = resolve('/tmp/pong-dist-test');

  it('normalizes custom pong://app origins accurately in Node and ignores dev URL when packaged', () => {
    expect(proto.originOfUrl('pong://app/')).toBe('pong://app');
    expect(proto.originOfUrl('pong://app/overview?x=1')).toBe('pong://app');
    expect(proto.originOfUrl('PONG://APP/')).toBe('pong://app');
    expect(proto.originOfUrl('pong://app:8080/')).toBeNull();
    expect(proto.originOfUrl('pong://user@app/')).toBeNull();
    expect(proto.originOfUrl('pong://app.evil/')).toBeNull();
    expect(proto.originOfUrl('')).toBeNull();
    expect(proto.originOfUrl('null')).toBeNull();

    expect(proto.resolveDevUrl('http://127.0.0.1:5173', false)).toBe('http://127.0.0.1:5173');
    expect(proto.resolveDevUrl('http://127.0.0.1:5173', true)).toBeNull();
    expect(proto.resolveDevUrl('https://evil.example.com', false)).toBeNull();
  });

  it('resolves valid dist assets with exact MIME types and blocks traversal variants', () => {
    const root = proto.resolveAppAssetPath(distDir, 'pong://app/');
    expect(root).toMatchObject({ ok: true, contentType: 'text/html; charset=utf-8', hasExtension: true });
    if (root.ok) expect(root.filePath).toBe(resolve(distDir, 'index.html'));

    const upper = proto.resolveAppAssetPath(distDir, 'POng://APP/assets/ort.wasm?v=1#hash');
    expect(upper).toMatchObject({ ok: true, contentType: 'application/wasm', hasExtension: true });

    const spa = proto.resolveAppAssetPath(distDir, 'pong://app/overview');
    expect(spa).toMatchObject({ ok: true, hasExtension: false });

    const dirReq = proto.resolveAppAssetPath(distDir, 'pong://app/assets/');
    expect(dirReq).toMatchObject({ ok: true, hasExtension: false });

    expect(proto.resolveAppAssetPath(distDir, 'pong://app/../../etc/passwd')).toEqual({ ok: false, status: 403 });
    expect(proto.resolveAppAssetPath(distDir, 'pong://app/%2e%2e/%2e%2e/etc/passwd')).toEqual({ ok: false, status: 403 });
    expect(proto.resolveAppAssetPath(distDir, 'pong://app/%2f..%2fetc/passwd')).toEqual({ ok: false, status: 403 });
    expect(proto.resolveAppAssetPath(distDir, 'pong://app:1234/index.html')).toEqual({ ok: false, status: 403 });
    expect(proto.resolveAppAssetPath(distDir, 'pong://evil/index.html')).toEqual({ ok: false, status: 403 });
    expect(proto.resolveAppAssetPath(distDir, 'https://example.com/index.html')).toEqual({ ok: false, status: 403 });
    expect(proto.resolveAppAssetPath(distDir, 'pong://app/%E0%A4%A')).toEqual({ ok: false, status: 400 });
    expect(proto.resolveAppAssetPath(distDir, 'pong://app/a\\b')).toEqual({ ok: false, status: 403 });
  });

  it('enforces navigation, audio-only microphone permission, main-frame checks, and byte ranges', () => {
    expect(proto.isSafeExternalUrl('https://github.com/vkalipat/pong')).toBe(true);
    expect(proto.isSafeExternalUrl('file:///etc/passwd')).toBe(false);
    expect(proto.isSafeExternalUrl('javascript:alert(1)')).toBe(false);

    expect(proto.isAllowedNavigationUrl('pong://app/overview')).toBe(true);
    expect(proto.isAllowedNavigationUrl('pong://app.evil/')).toBe(false);
    expect(proto.isAllowedNavigationUrl('http://127.0.0.1:5173/', 'http://127.0.0.1:5173')).toBe(true);
    expect(proto.isAllowedNavigationUrl('http://127.0.0.1:5173/', null)).toBe(false);
    expect(proto.isAllowedNavigationUrl('https://evil.example.com')).toBe(false);

    // Packaged app URL (`pong://app/...`) grants audio-only microphone on main frame
    expect(
      proto.isAllowedPermission('media', 'pong://app/overview', null, { isMainFrame: true, mediaTypes: ['audio'] }),
    ).toBe(true);
    expect(
      proto.isAllowedPermission('media', 'pong://app/', null, { isMainFrame: true, mediaType: 'audio' }),
    ).toBe(true);
    // Rejects video, mixed audio+video, missing mediaType, subframes, and untrusted origins
    expect(
      proto.isAllowedPermission('media', 'pong://app/', null, { isMainFrame: true, mediaTypes: ['video'] }),
    ).toBe(false);
    expect(
      proto.isAllowedPermission('media', 'pong://app/', null, { isMainFrame: true, mediaTypes: ['audio', 'video'] }),
    ).toBe(false);
    expect(
      proto.isAllowedPermission('media', 'pong://app/', null, { isMainFrame: true, mediaType: 'video' }),
    ).toBe(false);
    expect(
      proto.isAllowedPermission('media', 'pong://app/', null, { isMainFrame: false, mediaTypes: ['audio'] }),
    ).toBe(false);
    expect(
      proto.isAllowedPermission('media', 'pong://app/', null, { isMainFrame: true }),
    ).toBe(false);
    expect(
      proto.isAllowedPermission('media', 'https://evil.example.com', null, { isMainFrame: true, mediaTypes: ['audio'] }),
    ).toBe(false);
    expect(
      proto.isAllowedPermission('clipboard-sanitized-write', 'pong://app/', null, { isMainFrame: true }),
    ).toBe(true);
    expect(
      proto.isAllowedPermission('geolocation', 'pong://app/', null, { isMainFrame: true }),
    ).toBe(false);

    // Byte range parsing
    expect(proto.parseByteRange('bytes=0-99', 500)).toEqual({ invalid: false, start: 0, end: 99 });
    expect(proto.parseByteRange('bytes=400-', 500)).toEqual({ invalid: false, start: 400, end: 499 });
    expect(proto.parseByteRange('bytes=-50', 500)).toEqual({ invalid: false, start: 450, end: 499 });
    expect(proto.parseByteRange('bytes=600-700', 500)).toEqual({ invalid: true });

    // Native haptic pattern allowlist
    expect(proto.isValidHapticPattern('generic')).toBe(true);
    expect(proto.isValidHapticPattern('alignment')).toBe(true);
    expect(proto.isValidHapticPattern('levelChange')).toBe(true);
    expect(proto.isValidHapticPattern('invalid')).toBe(false);
    expect(proto.isValidHapticPattern(123)).toBe(false);
  });
});
