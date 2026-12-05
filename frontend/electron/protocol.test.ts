import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const proto = require('./protocol.cjs') as {
  APP_ORIGIN: string;
  isLoopbackDevUrl: (url: string) => boolean;
  isSafeExternalUrl: (url: string) => boolean;
  isAllowedNavigationUrl: (url: string, devOrigin?: string | null) => boolean;
  isAllowedPermission: (perm: string, origin: string, devOrigin?: string | null) => boolean;
  resolveAppAssetPath: (
    distDir: string,
    url: string,
  ) =>
    | { ok: true; filePath: string; contentType: string; hasExtension: boolean }
    | { ok: false; status: number };
};

describe('desktop protocol security', () => {
  const distDir = resolve('/tmp/pong-dist-test');

  it('resolves valid dist assets with exact MIME types and blocks traversal', () => {
    const root = proto.resolveAppAssetPath(distDir, 'pong://app/');
    expect(root).toMatchObject({ ok: true, contentType: 'text/html; charset=utf-8', hasExtension: true });
    if (root.ok) expect(root.filePath).toBe(resolve(distDir, 'index.html'));

    const wasm = proto.resolveAppAssetPath(distDir, 'pong://app/assets/ort.wasm');
    expect(wasm).toMatchObject({ ok: true, contentType: 'application/wasm', hasExtension: true });

    const spa = proto.resolveAppAssetPath(distDir, 'pong://app/overview');
    expect(spa).toMatchObject({ ok: true, hasExtension: false });

    expect(proto.resolveAppAssetPath(distDir, 'pong://app/../../etc/passwd')).toEqual({ ok: false, status: 403 });
    expect(proto.resolveAppAssetPath(distDir, 'pong://app/%2e%2e/%2e%2e/etc/passwd')).toEqual({ ok: false, status: 403 });
    expect(proto.resolveAppAssetPath(distDir, 'pong://evil/index.html')).toEqual({ ok: false, status: 403 });
    expect(proto.resolveAppAssetPath(distDir, 'https://example.com/index.html')).toEqual({ ok: false, status: 403 });
    expect(proto.resolveAppAssetPath(distDir, 'pong://app/%E0%A4%A')).toEqual({ ok: false, status: 400 });
    expect(proto.resolveAppAssetPath(distDir, 'pong://app/a\\b')).toEqual({ ok: false, status: 403 });
  });

  it('guards navigation, external links, dev loopback URLs, and permissions strictly', () => {
    expect(proto.isLoopbackDevUrl('http://127.0.0.1:5173')).toBe(true);
    expect(proto.isLoopbackDevUrl('https://evil.example.com')).toBe(false);

    expect(proto.isSafeExternalUrl('https://github.com/vkalipat/pong')).toBe(true);
    expect(proto.isSafeExternalUrl('file:///etc/passwd')).toBe(false);
    expect(proto.isSafeExternalUrl('javascript:alert(1)')).toBe(false);

    expect(proto.isAllowedNavigationUrl('pong://app/overview')).toBe(true);
    expect(proto.isAllowedNavigationUrl('http://127.0.0.1:5173/', 'http://127.0.0.1:5173')).toBe(true);
    expect(proto.isAllowedNavigationUrl('https://evil.example.com')).toBe(false);

    expect(proto.isAllowedPermission('media', proto.APP_ORIGIN)).toBe(true);
    expect(proto.isAllowedPermission('clipboard-sanitized-write', proto.APP_ORIGIN)).toBe(true);
    expect(proto.isAllowedPermission('geolocation', proto.APP_ORIGIN)).toBe(false);
    expect(proto.isAllowedPermission('media', 'https://evil.example.com')).toBe(false);
  });
});
