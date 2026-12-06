'use strict';
// Sandboxed preload for the M9 gate window (same webPreferences as the editor: contextIsolation + sandbox).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gate', {
  base: 'tape-app://dsp/',
  hello: info => ipcRenderer.invoke('gate:hello', info),
  next: () => ipcRenderer.invoke('gate:next'),
  result: (id, r) => ipcRenderer.invoke('gate:result', id, r),
  finished: info => ipcRenderer.invoke('gate:finished', info),
  pack: planar => planar.map(d => d), // Float32Arrays cross the bridge as-is
});
