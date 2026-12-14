const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nexo', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: patch => ipcRenderer.invoke('settings:set', patch),
  checkPassword: pw => ipcRenderer.invoke('auth:check', pw),
  input: msg => ipcRenderer.send('input', msg),
  releaseAll: () => ipcRenderer.send('input:release'),
  hostState: st => ipcRenderer.send('host:state', st),
  version: () => ipcRenderer.invoke('app:version'),
  info: () => ipcRenderer.invoke('app:info'),
  checkUpdate: () => ipcRenderer.send('update:check'),
  installUpdate: () => ipcRenderer.send('update:install'),
  minimize: () => ipcRenderer.send('win:min'),
  close: () => ipcRenderer.send('win:close'),
  fullscreen: v => ipcRenderer.send('win:fullscreen', v),
  onFullscreen: cb => ipcRenderer.on('win:fullscreen', (e, v) => cb(v)),
  onUpdate: cb => ipcRenderer.on('update', (e, d) => cb(d))
});
