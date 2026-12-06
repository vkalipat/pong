// Sandboxed preload bridge exposing minimal desktop environment metadata and validated macOS haptics.
const { contextBridge, ipcRenderer } = require('electron');

const HAPTIC_PATTERNS = new Set(['generic', 'alignment', 'levelChange']);

contextBridge.exposeInMainWorld(
  'pongDesktop',
  Object.freeze({
    isDesktop: true,
    isMacApp: process.platform === 'darwin',
    platform: process.platform,
    triggerHaptic: (pattern) => {
      if (process.platform === 'darwin' && HAPTIC_PATTERNS.has(pattern)) {
        ipcRenderer.send('pong:haptic', pattern);
      }
    },
  }),
);
