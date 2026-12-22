const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('reeluxPresenter', {
  searchLyrics: (q, lang, refresh, offset = 0, limit = 250) =>
    ipcRenderer.invoke('lyrics:search', { q, lang, offset, limit, refresh }),
  fetchSong: (url, linesPerSlide = 2) => ipcRenderer.invoke('lyrics:song', { url, linesPerSlide }),
  loadBible: (translation, book, chapter) => ipcRenderer.invoke('bible:chapter', { translation, book, chapter }),
  publishLive: (payload) => ipcRenderer.send('live:publish', payload),
  toggleAudienceDisplay: () => ipcRenderer.invoke('display:toggleAudience'),
  toggleStageDisplay: () => ipcRenderer.invoke('display:toggleStage'),
  syncToStream: () => ipcRenderer.invoke('stream:autoSync'),
  getStatus: () => ipcRenderer.invoke('app:status'),
  onLiveUpdate: (cb) => ipcRenderer.on('live:state', (_, data) => cb(data)),
  onRemoteCommand: (cb) => ipcRenderer.on('remote:cmd', (_, cmd) => cb(cmd)),
});
