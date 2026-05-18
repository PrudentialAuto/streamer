const {
  app, BrowserWindow, BrowserView, ipcMain, shell,
  globalShortcut, Menu
} = require('electron');
const path = require('path');
const fs = require('fs');

// ─── Constants ────────────────────────────────────────────────────────────────

const SIDEBAR_W = 80;
const TOPBAR_H  = 48;

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/124.0.0.0 Safari/537.36';

const SERVICES = [
  { id: 'netflix',     name: 'Netflix',      url: 'https://www.netflix.com',         color: '#E50914', abbr: 'N'  },
  { id: 'youtube',     name: 'YouTube',      url: 'https://www.youtube.com',         color: '#FF0000', abbr: 'YT' },
  { id: 'disney',      name: 'Disney+',      url: 'https://www.disneyplus.com',      color: '#0033A0', abbr: 'D+' },
  { id: 'hulu',        name: 'Hulu',         url: 'https://www.hulu.com',            color: '#1CE783', abbr: 'H'  },
  { id: 'max',         name: 'Max',          url: 'https://www.max.com',             color: '#002BE7', abbr: 'M'  },
  { id: 'prime',       name: 'Prime Video',  url: 'https://www.primevideo.com',      color: '#00A8E1', abbr: 'PV' },
  { id: 'peacock',     name: 'Peacock',      url: 'https://www.peacocktv.com',       color: '#2D2D2D', abbr: 'Pk' },
  { id: 'paramount',   name: 'Paramount+',   url: 'https://www.paramountplus.com',   color: '#0064FF', abbr: 'P+' },
  { id: 'appletv',     name: 'Apple TV+',    url: 'https://tv.apple.com',            color: '#555555', abbr: 'TV' },
  { id: 'youtubetv',   name: 'YouTube TV',   url: 'https://tv.youtube.com',          color: '#CC0000', abbr: 'YTV'},
  { id: 'crunchyroll', name: 'Crunchyroll',  url: 'https://www.crunchyroll.com',     color: '#F47521', abbr: 'CR' },
  { id: 'espnplus',    name: 'ESPN+',        url: 'https://www.espnplus.com',        color: '#FC2B00', abbr: 'E+' },
  { id: 'tubi',        name: 'Tubi',         url: 'https://tubitv.com',              color: '#9B5CF5', abbr: 'Tu' },
];

// ─── Config ───────────────────────────────────────────────────────────────────

const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');

const DEFAULT_CONFIG = {
  gpuAcceleration: true,
  alwaysOnTop: false,
  lastService: 'netflix',
  windowBounds: { width: 1280, height: 800 },
};

function loadConfig() {
  try {
    return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function saveConfig(cfg) {
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  } catch (e) {
    console.error('Failed to save config:', e.message);
  }
}

// Must load config and optionally disable GPU BEFORE app.ready
const config = loadConfig();

if (!config.gpuAcceleration) {
  app.disableHardwareAcceleration();
}

// Key flags for smooth video while gaming:
// Prevent Chromium from throttling renderers when window loses focus / goes behind game
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
// Ensure smooth media playback
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// Force color accuracy
app.commandLine.appendSwitch('force-color-profile', 'srgb');

// ─── App State ────────────────────────────────────────────────────────────────

let mainWindow  = null;
let activeId    = config.lastService || SERVICES[0].id;
const views     = {}; // serviceId → BrowserView

// ─── Helpers ─────────────────────────────────────────────────────────────────

function viewBounds() {
  const [w, h] = mainWindow.getContentSize();
  return { x: SIDEBAR_W, y: TOPBAR_H, width: w - SIDEBAR_W, height: h - TOPBAR_H };
}

function sendNavState(serviceId) {
  const v = views[serviceId];
  if (!v || !mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('nav-state', {
    canGoBack:    v.webContents.canGoBack(),
    canGoForward: v.webContents.canGoForward(),
  });
}

function getOrCreateView(serviceId) {
  if (views[serviceId]) return views[serviceId];

  const svc = SERVICES.find(s => s.id === serviceId);
  if (!svc) return null;

  const view = new BrowserView({
    webPreferences: {
      partition:                  `persist:${serviceId}`,
      contextIsolation:           true,
      nodeIntegration:            false,
      plugins:                    true,   // enables Widevine CDM
      allowRunningInsecureContent: false,
    },
  });

  view.webContents.setUserAgent(CHROME_UA);

  // Intercept headers so UA is always correct (some sites re-check)
  view.webContents.session.webRequest.onBeforeSendHeaders((details, cb) => {
    details.requestHeaders['User-Agent'] = CHROME_UA;
    cb({ requestHeaders: details.requestHeaders });
  });

  view.webContents.loadURL(svc.url);

  view.webContents.on('did-navigate',         () => sendNavState(serviceId));
  view.webContents.on('did-navigate-in-page', () => sendNavState(serviceId));

  // Open external links (OAuth popups, etc.) in the default browser
  view.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  views[serviceId] = view;
  return view;
}

function activateService(serviceId) {
  const svc = SERVICES.find(s => s.id === serviceId);
  if (!svc || !mainWindow) return;

  // Detach current view
  const prev = mainWindow.getBrowserView();
  if (prev) mainWindow.removeBrowserView(prev);

  activeId             = serviceId;
  config.lastService   = serviceId;
  saveConfig(config);

  const view = getOrCreateView(serviceId);
  mainWindow.setBrowserView(view);
  view.setBounds(viewBounds());
  view.setAutoResize({ width: true, height: true });

  sendNavState(serviceId);
  mainWindow.webContents.send('service-changed', { serviceId, serviceName: svc.name });
}

// ─── Window ───────────────────────────────────────────────────────────────────

function createWindow() {
  const b = config.windowBounds || DEFAULT_CONFIG.windowBounds;

  mainWindow = new BrowserWindow({
    width:        b.width  ?? 1280,
    height:       b.height ?? 800,
    x:            b.x,
    y:            b.y,
    minWidth:     800,
    minHeight:    600,
    backgroundColor: '#0f0f1a',
    alwaysOnTop:  !!config.alwaysOnTop,
    webPreferences: {
      preload:          path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration:  false,
    },
    title: 'Streamer',
  });

  // Remove default menu to keep things clean
  Menu.setApplicationMenu(null);

  mainWindow.loadFile('renderer.html');

  // Sync view bounds on resize
  mainWindow.on('resize', () => {
    const v = views[activeId];
    if (v) v.setBounds(viewBounds());
    config.windowBounds = mainWindow.getBounds();
    saveConfig(config);
  });

  mainWindow.on('move', () => {
    config.windowBounds = mainWindow.getBounds();
    saveConfig(config);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.send('init', {
      services:      SERVICES,
      activeServiceId: activeId,
      gpuAcceleration: config.gpuAcceleration,
      alwaysOnTop:   !!config.alwaysOnTop,
    });
    activateService(activeId);
  });

  // Register media keys when focused
  mainWindow.on('focus', registerMediaKeys);
  mainWindow.on('blur',  () => globalShortcut.unregisterAll());

  mainWindow.on('closed', () => {
    globalShortcut.unregisterAll();
  });
}

function registerMediaKeys() {
  const tryRegister = (key, fn) => {
    try { globalShortcut.register(key, fn); } catch {}
  };

  tryRegister('MediaPlayPause', () => {
    const v = views[activeId];
    if (!v) return;
    v.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
    v.webContents.sendInputEvent({ type: 'keyUp',   keyCode: 'Space' });
  });

  tryRegister('MediaNextTrack', () => {
    views[activeId]?.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
    views[activeId]?.webContents.sendInputEvent({ type: 'keyUp',   keyCode: 'Right' });
  });

  tryRegister('MediaPreviousTrack', () => {
    views[activeId]?.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Left' });
    views[activeId]?.webContents.sendInputEvent({ type: 'keyUp',   keyCode: 'Left' });
  });
}

// ─── IPC Handlers ─────────────────────────────────────────────────────────────

ipcMain.on('switch-service', (_, id) => activateService(id));

ipcMain.on('nav-back',    () => views[activeId]?.webContents.goBack());
ipcMain.on('nav-forward', () => views[activeId]?.webContents.goForward());
ipcMain.on('nav-reload',  () => views[activeId]?.webContents.reload());

ipcMain.on('open-in-browser', () => {
  const v   = views[activeId];
  const url = v?.webContents.getURL() || SERVICES.find(s => s.id === activeId)?.url;
  if (url) shell.openExternal(url);
});

ipcMain.on('home', () => {
  const svc = SERVICES.find(s => s.id === activeId);
  if (svc) views[activeId]?.webContents.loadURL(svc.url);
});

ipcMain.on('set-gpu', (_, enabled) => {
  config.gpuAcceleration = enabled;
  saveConfig(config);
  // Restart required for GPU flag to take effect
  app.relaunch();
  app.exit(0);
});

ipcMain.on('set-always-on-top', (_, enabled) => {
  config.alwaysOnTop = enabled;
  saveConfig(config);
  mainWindow?.setAlwaysOnTop(enabled);
});

// ─── Lifecycle ────────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => globalShortcut.unregisterAll());
