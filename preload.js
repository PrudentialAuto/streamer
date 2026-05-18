const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('streamer', {
  // Events from main → renderer
  onInit:           (cb) => ipcRenderer.on('init',            (_, d) => cb(d)),
  onServiceChanged: (cb) => ipcRenderer.on('service-changed', (_, d) => cb(d)),
  onNavState:       (cb) => ipcRenderer.on('nav-state',       (_, d) => cb(d)),

  // Commands renderer → main
  switchService:  (id)      => ipcRenderer.send('switch-service', id),
  navBack:        ()        => ipcRenderer.send('nav-back'),
  navForward:     ()        => ipcRenderer.send('nav-forward'),
  navReload:      ()        => ipcRenderer.send('nav-reload'),
  home:           ()        => ipcRenderer.send('home'),
  openInBrowser:  ()        => ipcRenderer.send('open-in-browser'),
  setGPU:         (enabled) => ipcRenderer.send('set-gpu',          enabled),
  setAlwaysOnTop: (enabled) => ipcRenderer.send('set-always-on-top', enabled),
});
