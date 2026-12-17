// The only bridge between the Alload page and the desktop app. Nothing else from Node/Electron is exposed.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('alloadDesktop', {
  isDesktop: true,
  setSparkShortcut: accel => ipcRenderer.invoke('spark:setShortcut', accel ?? null),
  captureNow: () => ipcRenderer.invoke('spark:capture'),
  onSparkCapture: cb => {
    const h = (_e, shot) => cb(shot);
    ipcRenderer.on('spark:captured', h);
    return () => ipcRenderer.removeListener('spark:captured', h);
  },
  notify: (title, body) => ipcRenderer.invoke('app:notify', String(title), String(body)),
});
