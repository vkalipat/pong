#!/usr/bin/env node
/**
 * Compiles Pong's tiny macOS native N-API addons directly with clang++:
 *   1. electron/native/pong_haptics.node (NSHapticFeedbackManager Force Touch haptics)
 *   2. electron/native/pong_pty.node (POSIX forkpty interactive zsh terminal)
 * Zero node-gyp / native npm dependency rebuilds required.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  console.log('Skipping macOS native addon builds on non-macOS platform.');
  process.exit(0);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const nativeDir = path.resolve(__dirname, '..', 'electron', 'native');
const require = createRequire(import.meta.url);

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
const requestedArch = process.env.PONG_TARGET_ARCH;
const arch = requestedArch === 'arm64' || requestedArch === 'x86_64'
  ? requestedArch
  : (process.arch === 'arm64' ? 'arm64' : 'x86_64');

const TARGETS = [
  {
    name: 'pong_haptics',
    src: 'haptics.mm',
    out: 'pong_haptics.node',
    flags: ['-fobjc-arc', '-ObjC++', '-framework', 'AppKit', '-framework', 'Foundation'],
    verify: (m) => typeof m.perform === 'function',
  },
  {
    name: 'pong_pty',
    src: 'pty.mm',
    out: 'pong_pty.node',
    flags: ['-x', 'c++', '-pthread'],
    verify: (m) => typeof m.spawn === 'function' && typeof m.write === 'function' && typeof m.resize === 'function' && typeof m.kill === 'function',
  },
];

for (const t of TARGETS) {
  const srcPath = path.join(nativeDir, t.src);
  const outPath = path.join(nativeDir, t.out);
  execFileSync(
    'clang++',
    [
      '-std=c++17',
      '-O2',
      '-arch',
      arch,
      '-mmacosx-version-min=12.0',
      '-dynamiclib',
      '-undefined',
      'dynamic_lookup',
      `-DNODE_GYP_MODULE_NAME=${t.name}`,
      `-I${includeDir}`,
      ...t.flags,
      srcPath,
      '-o',
      outPath,
    ],
    { stdio: 'inherit' },
  );
  if (arch === process.arch) {
    const mod = require(outPath);
    if (!t.verify(mod)) {
      throw new Error(`Compiled ${t.out} failed export verification`);
    }
  } else {
    const archOut = execFileSync('lipo', ['-archs', outPath], { encoding: 'utf8' }).trim();
    if (!archOut.split(/\s+/).includes(arch)) {
      throw new Error(`Compiled ${t.out} has arch "${archOut}", expected "${arch}"`);
    }
  }
  const sizeKb = (fs.statSync(outPath).size / 1024).toFixed(1);
  console.log(`Built ${path.relative(process.cwd(), outPath)} (${arch}, ${sizeKb} KB).`);
}
