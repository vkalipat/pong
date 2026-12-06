// Sandboxed preload bridge exposing desktop metadata, pongd loopback endpoint/token, and macOS haptics.
const { contextBridge, ipcRenderer } = require('electron');

const HAPTIC_PATTERNS = new Set(['generic', 'alignment', 'levelChange']);
const daemonInfo = ipcRenderer.sendSync('pong:daemon-info') || { url: '', token: '' };

contextBridge.exposeInMainWorld(
  'pongDesktop',
  Object.freeze({
    isDesktop: true,
    isMacApp: process.platform === 'darwin',
    platform: process.platform,
    daemonUrl: daemonInfo.url,
    daemonToken: daemonInfo.token,
    triggerHaptic: (pattern) => {
      if (process.platform === 'darwin' && HAPTIC_PATTERNS.has(pattern)) {
        ipcRenderer.send('pong:haptic', pattern);
      }
    },
  }),
);
