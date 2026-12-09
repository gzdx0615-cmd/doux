'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  platform: process.platform,
  loadSettings: () => ipcRenderer.invoke('load-settings'),
  saveSettings: (s) => ipcRenderer.invoke('save-settings', s),
  detectLinks: (text) => ipcRenderer.invoke('detect-links', text),
  parseLink: (link, settings, jobId) => ipcRenderer.invoke('parse-link', { link, settings, jobId }),
  fetchThumb: (url) => ipcRenderer.invoke('fetch-thumb', url),
  chooseDirectory: () => ipcRenderer.invoke('choose-directory'),
  defaultDownloadDir: () => ipcRenderer.invoke('default-download-dir'),
  openPath: (p) => ipcRenderer.invoke('open-path', p),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  downloadMedia: (items, dir, prefix, settings) =>
    ipcRenderer.invoke('download-media', { items, dir, prefix, settings }),
  onParseStage: (cb) => {
    const handler = (_evt, payload) => cb(payload);
    ipcRenderer.on('parse-stage', handler);
    return () => ipcRenderer.removeListener('parse-stage', handler);
  },
  onDownloadProgress: (cb) => {
    const handler = (_evt, payload) => cb(payload);
    ipcRenderer.on('download-progress', handler);
    return () => ipcRenderer.removeListener('download-progress', handler);
  },
  onMenuAction: (cb) => {
    const handler = (_evt, action) => cb(action);
    ipcRenderer.on('menu-action', handler);
    return () => ipcRenderer.removeListener('menu-action', handler);
  },
});
