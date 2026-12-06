'use strict';
/** The renderer's only door to the system. Everything goes through main over IPC. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tape', {
  init: () => ipcRenderer.invoke('init'),
  ready: () => ipcRenderer.send('ui-ready'),
  log: (level, where, msg) => ipcRenderer.send('ui-log', level, where, msg),
  helper: cmd => ipcRenderer.send('helper', cmd),
  onHelper: cb => ipcRenderer.on('helper-event', (_e, evt) => cb(evt)),
  setSetting: (key, value) => ipcRenderer.invoke('settings:set', key, value),
  resetSettings: section => ipcRenderer.invoke('settings:reset', section),
  exportSettings: () => ipcRenderer.invoke('settings:export'),
  importSettings: () => ipcRenderer.invoke('settings:import'),
  chooseFolder: current => ipcRenderer.invoke('dialog:folder', current),
  openFolder: dir => ipcRenderer.invoke('shell:openFolder', dir),
  reveal: file => ipcRenderer.invoke('shell:reveal', file),
  openLogs: () => ipcRenderer.invoke('shell:openLogs'),
  openPresets: () => ipcRenderer.invoke('shell:openPresets'),
  openBrowser: name => ipcRenderer.invoke('openBrowser', name),
  logTail: n => ipcRenderer.invoke('logTail', n),
  diagnostics: () => ipcRenderer.invoke('diagnostics'),
  chooseIcon: () => ipcRenderer.invoke('icon:choose'),
  setIconPng: (dataUrl, source) => ipcRenderer.invoke('icon:setPng', dataUrl, source),
  resetIcon: () => ipcRenderer.invoke('icon:reset'),
  openEditor: file => ipcRenderer.invoke('editor:open', file || null),
  onOpenSettings: cb => ipcRenderer.on('open-settings', (_e, section) => cb(section)),
  // splash window
  onSplash: cb => ipcRenderer.on('splash', (_e, msg) => cb(msg)),
  splashRetry: () => ipcRenderer.invoke('splash:retry'),
});
