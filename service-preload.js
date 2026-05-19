'use strict';

// Runs in the service page's JS world before any page scripts.
// Patches browser fingerprint checks so Google and others
// don't detect this as an embedded/automated browser.

(function () {
  // ── navigator.webdriver ──────────────────────────────────────────────
  // Belt + suspenders alongside the app-level AutomationControlled flag
  try {
    Object.defineProperty(navigator, 'webdriver', {
      get: () => undefined,
      configurable: true,
    });
  } catch {}

  // ── window.chrome ────────────────────────────────────────────────────
  // Real Chrome exposes chrome.loadTimes, chrome.csi, chrome.app.
  // Electron inherits some but not all — patch what's missing.
  try {
    const c = window.chrome || {};

    if (!c.loadTimes) {
      c.loadTimes = function () {
        const now = Date.now() / 1000;
        return {
          requestTime: now, startLoadTime: now, commitLoadTime: now,
          finishDocumentLoadTime: 0, finishLoadTime: 0,
          firstPaintTime: 0, firstPaintAfterLoadTime: 0,
          navigationType: 'Other',
          wasFetchedViaSpdy: false, wasNpnNegotiated: true,
          npnNegotiatedProtocol: 'h2',
          wasAlternateProtocolAvailable: false, connectionInfo: 'h2',
        };
      };
    }

    if (!c.csi) {
      c.csi = function () {
        return { onloadT: Date.now(), pageT: performance.now(), startE: Date.now(), tran: 15 };
      };
    }

    if (!c.app) {
      c.app = {
        isInstalled: false,
        getDetails: () => null,
        getIsInstalled: () => false,
        runningState: () => 'cannot_run',
        InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
        RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
      };
    }

    if (!window.chrome) {
      Object.defineProperty(window, 'chrome', { value: c, writable: true, configurable: true });
    }
  } catch {}

  // ── Clean up Electron-specific globals ───────────────────────────────
  ['__electronLog', 'electronAPI', 'electronRequire', 'ipcRenderer'].forEach(k => {
    try { if (k in window) delete window[k]; } catch {}
  });

  // ── navigator.plugins — empty array is suspicious ────────────────────
  try {
    if (navigator.plugins.length === 0) {
      Object.defineProperty(navigator, 'plugins', {
        get: () => { const p = []; p.length = 3; return p; },
        configurable: true,
      });
    }
  } catch {}
})();
