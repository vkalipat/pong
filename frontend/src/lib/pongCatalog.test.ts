import { describe, expect, it } from 'vitest';
import { MCP_PRESETS, PERMISSION_MODES, WORKFLOW_PRESETS, parseImportedMcpJson, shortModelLabel } from './pongCatalog';

describe('pongCatalog', () => {
  it('strips embedded credentials and query params when importing MCP JSON', () => {
    const raw = JSON.stringify({
      mcpServers: {
        linear: {
          url: 'https://user:secret_pass@mcp.linear.app/mcp?api_key=sk-123',
          headers: { Authorization: 'Bearer super-secret' },
        },
        playwright: {
          command: 'npx',
          args: ['-y', '@playwright/mcp@latest'],
          env: { SECRET_TOKEN: 'do-not-keep' },
        },
      },
    });
    const res = parseImportedMcpJson(raw);
    expect(res.errors).toEqual([]);
    expect(res.servers).toEqual([
      { name: 'linear', transport: 'http', endpointOrCommand: 'https://mcp.linear.app/mcp' },
      { name: 'playwright', transport: 'stdio', endpointOrCommand: 'npx -y @playwright/mcp@latest' },
    ]);
  });

  it('rejects malformed JSON and non-HTTP URLs cleanly', () => {
    expect(parseImportedMcpJson('').errors.length).toBeGreaterThan(0);
    expect(parseImportedMcpJson('{bad').errors[0]).toMatch(/Invalid JSON/i);

    const badUrl = parseImportedMcpJson(JSON.stringify({ bad: { url: 'file:///etc/passwd' } }));
    expect(badUrl.servers).toEqual([]);
    expect(badUrl.errors[0]).toMatch(/http/i);
  });

  it('exposes clean Ping-free engineering presets and modes', () => {
    expect(PERMISSION_MODES.map((m) => m.id)).toEqual(['ask', 'acceptEdits', 'plan', 'auto', 'bypass']);
    expect(WORKFLOW_PRESETS.length).toBeGreaterThanOrEqual(4);
    expect(MCP_PRESETS.length).toBeGreaterThanOrEqual(3);
    expect(shortModelLabel('Claude Opus 4.6 (High)')).toBe('Opus 4.6 High');
  });
});
