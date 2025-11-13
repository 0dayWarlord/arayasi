//safe API surface for the renderer (no Node.js access)

const { contextBridge, ipcRenderer } = require('electron');

console.log('Preload script loading...');

contextBridge.exposeInMainWorld('araysi', {
  //persistence
  loadPersisted:   () => ipcRenderer.invoke('load-persisted'),
  saveTrackers:    (trackers) => ipcRenderer.invoke('save-trackers', trackers),
  setSettings:     (settings) => ipcRenderer.invoke('set-settings', settings),

  //dialogs
  chooseTorrentFile:  () => ipcRenderer.invoke('choose-torrent-file'),
  chooseDirectory:    () => ipcRenderer.invoke('choose-directory'),
  chooseSeedDirectory: () => ipcRenderer.invoke('choose-seed-directory'),
  chooseTextFile:     () => ipcRenderer.invoke('choose-text-file'),
  readTextFile:       (filePath) => ipcRenderer.invoke('read-text-file', filePath),

  //ip/geo
  fetchIpGeo: () => ipcRenderer.invoke('fetch-ip-geo'),

  //transfers
  startDownload: (payload) => ipcRenderer.invoke('start-download', payload),
  startSeed:     (payload) => ipcRenderer.invoke('start-seed', payload),
  stopGid:       (gid) => ipcRenderer.invoke('stop-gid', gid),
  createTorrent: (payload) => ipcRenderer.invoke('create-torrent', payload),

  //progress stream
  onProgress: (cb) => {
    const sub = (_e, data) => cb(data);
    ipcRenderer.on('aria2-progress', sub);
    return () => ipcRenderer.off('aria2-progress', sub);
  },

  //aria2 error stream
  onAria2Error: (cb) => {
    const sub = (_e, data) => cb(data);
    ipcRenderer.on('aria2-error', sub);
    return () => ipcRenderer.off('aria2-error', sub);
  }
});

console.log('Preload script loaded successfully, araysi API exposed');
