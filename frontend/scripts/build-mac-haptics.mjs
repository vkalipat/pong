#!/usr/bin/env node
/**
 * Compiles the tiny macOS Force Touch N-API haptics addon (electron/native/pong_haptics.node)
 * directly with clang++ so Pong.app triggers genuine Apple Taptic Engine feedback on trackpads
 * without node-gyp or external native dependencies.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  console.log('Skipping macOS haptics addon build on non-macOS platform.');
  process.exit(0);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const nativeDir = path.resolve(__dirname, '..', 'electron', 'native');
const srcPath = path.join(nativeDir, 'haptics.mm');
const outPath = path.join(nativeDir, 'pong_haptics.node');

function findNodeIncludeDir() {
  const candidates = [
    path.resolve(path.dirname(process.execPath), '..', 'include', 'node'),
    '/opt/homebrew/include/node',
    '/usr/local/include/node',
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'node_api.h'))) return dir;
  }
  throw new Error(`Could not locate node_api.h in: ${candidates.join(', ')}`);
}

const includeDir = findNodeIncludeDir();
const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';

execFileSync(
  'clang++',
  [
    '-std=c++17',
    '-O2',
    '-fobjc-arc',
    '-ObjC++',
    '-arch',
    arch,
    '-mmacosx-version-min=12.0',
    '-dynamiclib',
    '-undefined',
    'dynamic_lookup',
    '-DNODE_GYP_MODULE_NAME=pong_haptics',
    `-I${includeDir}`,
    '-framework',
    'AppKit',
    '-framework',
    'Foundation',
    srcPath,
    '-o',
    outPath,
  ],
  { stdio: 'inherit' },
);

const require = createRequire(import.meta.url);
const mod = require(outPath);
if (typeof mod.perform !== 'function') {
  throw new Error('Compiled pong_haptics.node did not export perform()');
}
const sizeKb = (fs.statSync(outPath).size / 1024).toFixed(1);
console.log(`Built ${path.relative(process.cwd(), outPath)} (${arch}, ${sizeKb} KB).`);
