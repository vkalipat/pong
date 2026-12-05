// Sandboxed preload bridge exposing minimal read-only desktop environment metadata.
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld(
  'pongDesktop',
  Object.freeze({
    isDesktop: true,
    isMacApp: process.platform === 'darwin',
    platform: process.platform,
  }),
);
