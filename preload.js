const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('streamer', {
  // Main → Renderer events
  onInit:             (cb) => ipcRenderer.on('init',             (_, d) => cb(d)),
  onServiceChanged:   (cb) => ipcRenderer.on('service-changed',  (_, d) => cb(d)),
  onNavState:         (cb) => ipcRenderer.on('nav-state',        (_, d) => cb(d)),
  onServicesUpdated:  (cb) => ipcRenderer.on('services-updated', (_, d) => cb(d)),

  // Renderer → Main commands
  switchService:       (id)      => ipcRenderer.send('switch-service',       id),
  navBack:             ()        => ipcRenderer.send('nav-back'),
  navForward:          ()        => ipcRenderer.send('nav-forward'),
  navReload:           ()        => ipcRenderer.send('nav-reload'),
  home:                ()        => ipcRenderer.send('home'),
  openInBrowser:       ()        => ipcRenderer.send('open-in-browser'),
  setGPU:              (enabled) => ipcRenderer.send('set-gpu',              enabled),
  setAlwaysOnTop:      (enabled) => ipcRenderer.send('set-always-on-top',    enabled),
  settingsOpened:      ()        => ipcRenderer.send('settings-opened'),
  settingsClosed:      ()        => ipcRenderer.send('settings-closed'),
  setSidebarCollapsed: (v)       => ipcRenderer.send('set-sidebar-collapsed', v),
  toggleService:       (id, vis) => ipcRenderer.send('toggle-service',        { id, visible: vis }),
  addCustomService:    (svc)     => ipcRenderer.send('add-custom-service',    svc),
  removeCustomService: (id)      => ipcRenderer.send('remove-custom-service', id),
});
