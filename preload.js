const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  pickImages: () => ipcRenderer.invoke('pick-image'),
  readFile: (p) => ipcRenderer.invoke('read-file', p),
  specialKind: (p) => ipcRenderer.invoke('special-kind', p),
  decodeSpecial: (p) => ipcRenderer.invoke('decode-special', p),
  makeOutPdf: (args) => ipcRenderer.invoke('make-out-pdf', args),
  makePdf: (args) => ipcRenderer.invoke('make-pdf', args),
  recycle: (p) => ipcRenderer.invoke('recycle', p),
  download: (files) => ipcRenderer.invoke('download', files),
  saveChoose: (args) => ipcRenderer.invoke('save-choose', args),
  saveWrite: (items) => ipcRenderer.invoke('save-write', items),
  pathForFile: (f) => webUtils.getPathForFile(f),
});
