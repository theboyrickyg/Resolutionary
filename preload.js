const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  pickImages: () => ipcRenderer.invoke('pick-image'),
  readFile: (p) => ipcRenderer.invoke('read-file', p),
  makePdf: (args) => ipcRenderer.invoke('make-pdf', args),
  recycle: (p) => ipcRenderer.invoke('recycle', p),
  download: (files) => ipcRenderer.invoke('download', files),
  saveChoose: (names) => ipcRenderer.invoke('save-choose', names),
  saveWrite: (items) => ipcRenderer.invoke('save-write', items),
  pathForFile: (f) => webUtils.getPathForFile(f),
});
