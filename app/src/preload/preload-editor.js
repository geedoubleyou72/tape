'use strict';
/** The editor renderer's only door to the system. Everything goes through main over IPC. */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = ch => cb => ipcRenderer.on(ch, (_e, msg) => cb(msg));

contextBridge.exposeInMainWorld('tapeEditor', {
  init: () => ipcRenderer.invoke('ed:init'),
  log: (level, where, msg) => ipcRenderer.send('ed:log', level, where, msg),
  library: () => ipcRenderer.invoke('ed:library'),
  open: file => ipcRenderer.invoke('ed:open', file),
  cancelOpen: () => ipcRenderer.invoke('ed:cancelOpen'),
  exportSlices: req => ipcRenderer.invoke('ed:export', req),
  track: (a, b) => ipcRenderer.invoke('ed:track', a, b),
  stopExport: () => ipcRenderer.invoke('ed:stopExport'),
  cancelExport: () => ipcRenderer.invoke('ed:cancelExport'),
  presets: () => ipcRenderer.invoke('ed:presets'),
  presetSave: (name, chain, replace) => ipcRenderer.invoke('ed:presetSave', name, chain, !!replace),
  presetDelete: name => ipcRenderer.invoke('ed:presetDelete', name),
  presetRestore: (preset, index) => ipcRenderer.invoke('ed:presetRestore', preset, index),
  openPresets: () => ipcRenderer.invoke('ed:openPresets'),
  set: (key, value) => ipcRenderer.invoke('ed:set', key, value),
  dirty: (n, whole) => ipcRenderer.invoke('ed:dirty', n, !!whole),
  closeNow: () => ipcRenderer.invoke('ed:closeNow'),
  chooseFolder: current => ipcRenderer.invoke('ed:chooseFolder', current),
  chooseImport: () => ipcRenderer.invoke('ed:chooseImport'),
  reveal: file => ipcRenderer.invoke('ed:reveal', file),
  openSettings: () => ipcRenderer.invoke('ed:openSettings'),
  logTail: n => ipcRenderer.invoke('ed:logTail', n),
  pathForFile: f => { try { return webUtils.getPathForFile(f); } catch { return ''; } },
  onLoading: on('ed:loading'),
  onExport: on('ed:export'),
  onSettings: on('ed:settings'),
  onOpenFile: on('ed:openFile'),
  onExportThenClose: on('ed:exportThenClose'),
});
