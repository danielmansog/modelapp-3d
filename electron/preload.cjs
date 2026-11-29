const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  openFile: () => ipcRenderer.invoke('file:open'),
  saveFile: (payload) => ipcRenderer.invoke('file:save', payload),
  saveFileAs: (payload) => ipcRenderer.invoke('file:saveAs', payload),
  exportFile: (payload) => ipcRenderer.invoke('file:export', payload),
  importObject: () => ipcRenderer.invoke('file:import'),
  resetCurrentPath: () => ipcRenderer.invoke('file:resetCurrentPath'),
  setWindowTitle: (title) => ipcRenderer.invoke('window:setTitle', title),
});
