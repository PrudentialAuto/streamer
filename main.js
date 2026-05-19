const {
  app, BrowserWindow, BrowserView, ipcMain, shell,
  globalShortcut, Menu, session
} = require('electron');
const path = require('path');
const fs   = require('fs');

// ─── Constants ────────────────────────────────────────────────────────────────

const SIDEBAR_W = 80;
const TOPBAR_H  = 48;

// Chrome version MUST match Electron 28's bundled Chromium (120) so
// feature-detection checks don't reveal a version mismatch.
const CHROME_VER = '120';
const CHROME_UA  =
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ` +
  `AppleWebKit/537.36 (KHTML, like Gecko) ` +
  `Chrome/${CHROME_VER}.0.0.0 Safari/537.36`;
const SEC_CH_UA  =
  `"Not_A Brand";v="8", "Chromium";v="${CHROME_VER}", "Google Chrome";v="${CHROME_VER}"`;

const ALL_SERVICES = [
  { id: 'netflix',     name: 'Netflix',      url: 'https://www.netflix.com',         color: '#E50914', abbr: 'N'   },
  { id: 'youtube',     name: 'YouTube',      url: 'https://www.youtube.com',         color: '#FF0000', abbr: 'YT'  },
  { id: 'disney',      name: 'Disney+',      url: 'https://www.disneyplus.com',      color: '#0033A0', abbr: 'D+'  },
  { id: 'hulu',        name: 'Hulu',         url: 'https://www.hulu.com',            color: '#1CE783', abbr: 'H'   },
  { id: 'max',         name: 'HBO Max',      url: 'https://www.max.com',             color: '#002BE7', abbr: 'HBO' },
  { id: 'prime',       name: 'Prime Video',  url: 'https://www.primevideo.com',      color: '#00A8E1', abbr: 'PV'  },
  { id: 'peacock',     name: 'Peacock',      url: 'https://www.peacocktv.com',       color: '#2D2D2D', abbr: 'Pk'  },
  { id: 'paramount',   name: 'Paramount+',   url: 'https://www.paramountplus.com',   color: '#0064FF', abbr: 'P+'  },
  { id: 'appletv',     name: 'Apple TV+',    url: 'https://tv.apple.com',            color: '#555555', abbr: 'TV'  },
  { id: 'youtubetv',   name: 'YouTube TV',   url: 'https://tv.youtube.com',          color: '#CC0000', abbr: 'YTV' },
  { id: 'crunchyroll', name: 'Crunchyroll',  url: 'https://www.crunchyroll.com',     color: '#F47521', abbr: 'CR'  },
  { id: 'espnplus',    name: 'ESPN+',        url: 'https://www.espnplus.com',        color: '#FC2B00', abbr: 'E+'  },
  { id: 'tubi',        name: 'Tubi',         url: 'https://tubitv.com',              color: '#9B5CF5', abbr: 'Tu'  },
];

const DEFAULT_HIDDEN = new Set(['youtubetv', 'crunchyroll', 'espnplus', 'tubi']);

// ─── Config ───────────────────────────────────────────────────────────────────

const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');
const DEFAULT_CONFIG = {
  gpuAcceleration:  true,
  alwaysOnTop:      false,
  sidebarCollapsed: false,
  lastService:      'netflix',
  hiddenServiceIds: [...DEFAULT_HIDDEN],
  customServices:   [],
  windowBounds:     { width: 1280, height: 800 },
};

function loadConfig() {
  try { return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) }; }
  catch { return { ...DEFAULT_CONFIG }; }
}

function saveConfig(cfg) {
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  } catch (e) { console.error('config save:', e.message); }
}

const config = loadConfig();

// GPU flag must be set BEFORE app.ready
if (!config.gpuAcceleration) app.disableHardwareAcceleration();

// ─── Chromium flags ───────────────────────────────────────────────────────────

// Remove navigator.webdriver — Google's primary Electron/automation detector
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');

// Keep video playing when a game window is in front
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

// Misc quality flags
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('force-color-profile', 'srgb');

// ─── App state ────────────────────────────────────────────────────────────────

let mainWindow   = null;
let activeId     = null;
let settingsOpen = false;
const views      = {};      // serviceId → BrowserView
const authPopups = new Map(); // partition → BrowserWindow (Google sign-in popup)

// ─── Helpers ──────────────────────────────────────────────────────────────────

function isGoogleAuthUrl(url) {
  try {
    const h = new URL(url).hostname;
    return h === 'accounts.google.com' || h === 'accounts.youtube.com';
  } catch { return false; }
}

function getServiceList() {
  const hidden = new Set(config.hiddenServiceIds || []);
  const all    = [...ALL_SERVICES, ...(config.customServices || [])];
  return { all, visible: all.filter(s => !hidden.has(s.id)), hiddenIds: [...hidden] };
}

function broadcastServicesUpdate() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('services-updated', getServiceList());
}

// ─── Session setup — called once per partition ────────────────────────────────

function configureSession(partition) {
  const ses = session.fromPartition(partition);

  // Set UA at the session level (covers requests made before webContents UA kicks in)
  ses.setUserAgent(CHROME_UA);

  // Spoof request headers so Google / streaming services see a real Chrome
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const h = details.requestHeaders;
    h['User-Agent']         = CHROME_UA;
    h['sec-ch-ua']          = SEC_CH_UA;
    h['sec-ch-ua-mobile']   = '?0';
    h['sec-ch-ua-platform'] = '"Windows"';
    delete h['X-Electron-AppVersion'];
    cb({ requestHeaders: h });
  });

  // Grant ALL media permissions including Widevine / EME (fixes black screen on
  // Disney+, Netflix, etc. — Electron doesn't auto-grant mediaKeySystem)
  ses.setPermissionRequestHandler((_wc, _perm, callback) => callback(true));
  ses.setPermissionCheckHandler(() => true);
}

// ─── Google auth popup ────────────────────────────────────────────────────────
// Opens accounts.google.com in a standalone BrowserWindow that shares the same
// session partition as the originating service. Google treats a top-level window
// differently from an embedded webview, so sign-in works here. Because the
// partition is identical, any auth cookies are immediately available to the
// BrowserView that triggered it.

function openGoogleAuthPopup(url, partition) {
  const existing = authPopups.get(partition);
  if (existing && !existing.isDestroyed()) {
    existing.loadURL(url);
    existing.focus();
    return;
  }

  const popup = new BrowserWindow({
    width:       480,
    height:      660,
    parent:      mainWindow,
    modal:       false,
    center:      true,
    resizable:   true,
    minimizable: false,
    maximizable: false,
    title:       'Sign In',
    backgroundColor: '#ffffff',
    webPreferences: {
      partition,               // same cookies as the service BrowserView
      contextIsolation: false, // allows service-preload.js patches to work
      nodeIntegration: false,
      preload: path.join(__dirname, 'service-preload.js'),
    },
  });

  popup.setMenuBarVisibility(false);
  popup.webContents.setUserAgent(CHROME_UA);
  authPopups.set(partition, popup);
  popup.loadURL(url);

  // Once auth finishes Google redirects away from accounts.google.com
  popup.webContents.on('will-navigate', (_, navUrl) => {
    if (!isGoogleAuthUrl(navUrl)) popup.close();
  });
  popup.webContents.on('did-navigate', (_, navUrl) => {
    if (!isGoogleAuthUrl(navUrl)) popup.close();
  });

  popup.on('closed', () => {
    authPopups.delete(partition);
    // Reload the service — it now has the auth cookies from the popup's session
    views[activeId]?.webContents.reload();
  });
}

// ─── BrowserView helpers ──────────────────────────────────────────────────────

function viewBounds() {
  const [w, h] = mainWindow.getContentSize();
  const sw = config.sidebarCollapsed ? 0 : SIDEBAR_W;
  return { x: sw, y: TOPBAR_H, width: w - sw, height: h - TOPBAR_H };
}

function sendNavState(id) {
  const v = views[id];
  if (!v || !mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('nav-state', {
    canGoBack:    v.webContents.canGoBack(),
    canGoForward: v.webContents.canGoForward(),
  });
}

function getOrCreateView(serviceId) {
  if (views[serviceId]) return views[serviceId];

  const allSvcs = [...ALL_SERVICES, ...(config.customServices || [])];
  const svc     = allSvcs.find(s => s.id === serviceId);
  if (!svc) return null;

  const partition = `persist:${serviceId}`;

  // Configure the session (UA, headers, permissions) before the view is created
  configureSession(partition);

  const view = new BrowserView({
    webPreferences: {
      partition,
      contextIsolation: false,  // lets service-preload.js patch window.chrome etc.
      nodeIntegration:  false,  // no Node.js access in the page
      plugins:          true,   // required for Widevine CDM
      preload:          path.join(__dirname, 'service-preload.js'),
    },
  });

  view.webContents.setUserAgent(CHROME_UA);
  view.webContents.loadURL(svc.url);

  view.webContents.on('did-navigate',         () => sendNavState(serviceId));
  view.webContents.on('did-navigate-in-page', () => sendNavState(serviceId));

  // Intercept navigations to accounts.google.com → open in popup instead
  view.webContents.on('will-navigate', (event, url) => {
    if (isGoogleAuthUrl(url)) {
      event.preventDefault();
      openGoogleAuthPopup(url, partition);
    }
  });

  // Intercept window.open() calls to accounts.google.com → same popup
  view.webContents.setWindowOpenHandler(({ url }) => {
    if (isGoogleAuthUrl(url)) {
      openGoogleAuthPopup(url, partition);
      return { action: 'deny' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  views[serviceId] = view;
  return view;
}

function attachView(id) {
  if (settingsOpen || !mainWindow) return;
  const v = views[id];
  if (!v) return;
  mainWindow.setBrowserView(v);
  v.setBounds(viewBounds());
  v.setAutoResize({ width: true, height: true });
}

function detachView() {
  const v = mainWindow?.getBrowserView();
  if (v) mainWindow.removeBrowserView(v);
}

function activateService(serviceId) {
  const allSvcs = [...ALL_SERVICES, ...(config.customServices || [])];
  const svc     = allSvcs.find(s => s.id === serviceId);
  if (!svc || !mainWindow) return;

  detachView();
  activeId           = serviceId;
  config.lastService = serviceId;
  saveConfig(config);

  getOrCreateView(serviceId);
  attachView(serviceId);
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
    backgroundColor: '#0a0a14',
    alwaysOnTop:  !!config.alwaysOnTop,
    webPreferences: {
      preload:          path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration:  false,
    },
    title: 'Streamer',
  });

  Menu.setApplicationMenu(null);
  mainWindow.loadFile('renderer.html');

  mainWindow.on('resize', () => {
    if (!settingsOpen) {
      const v = views[activeId];
      if (v) v.setBounds(viewBounds());
    }
    config.windowBounds = mainWindow.getBounds();
    saveConfig(config);
  });

  mainWindow.on('move', () => {
    config.windowBounds = mainWindow.getBounds();
    saveConfig(config);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    const svcList = getServiceList();
    activeId = config.lastService || svcList.visible[0]?.id || ALL_SERVICES[0].id;

    mainWindow.webContents.send('init', {
      ...svcList,
      activeServiceId:  activeId,
      gpuAcceleration:  config.gpuAcceleration,
      alwaysOnTop:      !!config.alwaysOnTop,
      sidebarCollapsed: !!config.sidebarCollapsed,
    });

    activateService(activeId);
  });

  mainWindow.on('focus', registerMediaKeys);
  mainWindow.on('blur',  () => globalShortcut.unregisterAll());
  mainWindow.on('closed', () => globalShortcut.unregisterAll());
}

function registerMediaKeys() {
  const reg = (key, fn) => { try { globalShortcut.register(key, fn); } catch {} };

  reg('MediaPlayPause', () => {
    const v = views[activeId];
    v?.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
    v?.webContents.sendInputEvent({ type: 'keyUp',   keyCode: 'Space' });
  });
  reg('MediaNextTrack', () => {
    views[activeId]?.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
    views[activeId]?.webContents.sendInputEvent({ type: 'keyUp',   keyCode: 'Right' });
  });
  reg('MediaPreviousTrack', () => {
    views[activeId]?.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Left' });
    views[activeId]?.webContents.sendInputEvent({ type: 'keyUp',   keyCode: 'Left' });
  });
}

// ─── IPC ──────────────────────────────────────────────────────────────────────

ipcMain.on('switch-service', (_, id) => activateService(id));
ipcMain.on('nav-back',    () => views[activeId]?.webContents.goBack());
ipcMain.on('nav-forward', () => views[activeId]?.webContents.goForward());
ipcMain.on('nav-reload',  () => views[activeId]?.webContents.reload());
ipcMain.on('home', () => {
  const svc = [...ALL_SERVICES, ...(config.customServices||[])].find(s => s.id === activeId);
  if (svc) views[activeId]?.webContents.loadURL(svc.url);
});

ipcMain.on('open-in-browser', () => {
  const url = views[activeId]?.webContents.getURL()
    || [...ALL_SERVICES, ...(config.customServices||[])].find(s => s.id === activeId)?.url;
  if (url) shell.openExternal(url);
});

ipcMain.on('settings-opened', () => { settingsOpen = true;  detachView(); });
ipcMain.on('settings-closed', () => { settingsOpen = false; attachView(activeId); });

ipcMain.on('set-sidebar-collapsed', (_, collapsed) => {
  config.sidebarCollapsed = collapsed;
  saveConfig(config);
  setTimeout(() => { if (!settingsOpen) attachView(activeId); }, 280);
});

ipcMain.on('set-gpu', (_, enabled) => {
  config.gpuAcceleration = enabled;
  saveConfig(config);
  app.relaunch();
  app.exit(0);
});

ipcMain.on('set-always-on-top', (_, enabled) => {
  config.alwaysOnTop = enabled;
  saveConfig(config);
  mainWindow?.setAlwaysOnTop(enabled);
});

ipcMain.on('toggle-service', (_, { id, visible }) => {
  const hidden = new Set(config.hiddenServiceIds || []);
  visible ? hidden.delete(id) : hidden.add(id);
  config.hiddenServiceIds = [...hidden];
  saveConfig(config);
  if (!visible && id === activeId) {
    const list = getServiceList();
    if (list.visible.length > 0) activateService(list.visible[0].id);
  }
  broadcastServicesUpdate();
});

ipcMain.on('add-custom-service', (_, svc) => {
  const newSvc = { ...svc, id: `custom_${Date.now()}` };
  config.customServices = [...(config.customServices || []), newSvc];
  saveConfig(config);
  broadcastServicesUpdate();
});

ipcMain.on('remove-custom-service', (_, id) => {
  config.customServices = (config.customServices || []).filter(s => s.id !== id);
  if (views[id]) {
    if (activeId === id) {
      const list = getServiceList();
      if (list.visible.length > 0) activateService(list.visible[0].id);
    }
    if (mainWindow?.getBrowserView() === views[id]) mainWindow.removeBrowserView(views[id]);
    views[id].webContents.destroy?.();
    delete views[id];
  }
  saveConfig(config);
  broadcastServicesUpdate();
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
