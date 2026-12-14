const {
  app, BrowserWindow, ipcMain, session, desktopCapturer, screen,
  Tray, Menu, nativeImage, powerSaveBlocker
} = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { autoUpdater } = require('electron-updater');
const input = require('./input');

// Mantém a transmissão rodando mesmo com a janela minimizada ou escondida
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  start();
}

function start() {
  let win = null;
  let tray = null;
  let isQuitting = false;
  let hosting = false;
  let viewers = 0;
  let powerBlock = null;
  let updateReady = false;
  const startHidden = process.argv.includes('--hidden');

  // ---------- configurações ----------
  const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
  function loadSettings() {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch (e) {}
    let changed = false;
    if (!s.hostId) { s.hostId = String(crypto.randomInt(100000000, 1000000000)); changed = true; }
    if (s.allowControl === undefined) { s.allowControl = true; changed = true; }
    if (s.autoStart === undefined) { s.autoStart = false; changed = true; }
    if (s.startWithWindows === undefined) { s.startWithWindows = false; changed = true; }
    if (changed) saveSettings(s);
    return s;
  }
  function saveSettings(s) {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
  }
  function hashPw(pw, salt) {
    return crypto.createHash('sha256').update(salt + ':' + pw).digest('hex');
  }
  function publicSettings() {
    const s = loadSettings();
    return {
      hostId: s.hostId, allowControl: s.allowControl, autoStart: s.autoStart,
      startWithWindows: s.startWithWindows, hasPassword: !!s.pwHash, lastId: s.lastId || ''
    };
  }

  // ---------- janela ----------
  function iconPath() { return path.join(__dirname, 'build', 'icon.png'); }

  function createWindow() {
    win = new BrowserWindow({
      width: 980, height: 640, minWidth: 760, minHeight: 520,
      frame: false, backgroundColor: '#0d0e12', show: false,
      icon: iconPath(),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true, nodeIntegration: false, backgroundThrottling: false
      }
    });
    win.loadFile(path.join(__dirname, 'src', 'index.html'));
    win.once('ready-to-show', () => { if (!startHidden) win.show(); });
    win.on('close', e => {
      // Se está transmitindo, fechar só esconde na bandeja (perto do relógio)
      if (!isQuitting && hosting) { e.preventDefault(); win.hide(); }
    });
    win.on('enter-full-screen', () => send('win:fullscreen', true));
    win.on('leave-full-screen', () => send('win:fullscreen', false));
  }

  function send(ch, data) {
    if (win && !win.isDestroyed()) win.webContents.send(ch, data);
  }

  function createTray() {
    tray = new Tray(nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 }));
    const menu = Menu.buildFromTemplate([
      { label: 'Abrir o Nexo', click: () => { win.show(); win.focus(); } },
      { type: 'separator' },
      { label: 'Sair', click: () => { isQuitting = true; app.quit(); } }
    ]);
    tray.setToolTip('Nexo');
    tray.setContextMenu(menu);
    tray.on('click', () => { win.show(); win.focus(); });
  }

  // ---------- atualização automática ----------
  function maybeInstallUpdate() {
    if (updateReady && viewers === 0) {
      isQuitting = true;
      send('update', { state: 'installing' });
      setTimeout(() => autoUpdater.quitAndInstall(true, true), 800);
    }
  }
  function setupUpdater() {
    if (!app.isPackaged) return;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('checking-for-update', () => send('update', { state: 'checking' }));
    autoUpdater.on('update-available', i => send('update', { state: 'downloading', version: i.version }));
    autoUpdater.on('update-not-available', () => send('update', { state: 'latest' }));
    autoUpdater.on('download-progress', p => send('update', { state: 'downloading', percent: Math.round(p.percent) }));
    autoUpdater.on('update-downloaded', i => {
      updateReady = true;
      send('update', { state: 'ready', version: i.version });
      maybeInstallUpdate();
    });
    autoUpdater.on('error', () => send('update', { state: 'error' }));
    autoUpdater.checkForUpdates().catch(() => {});
    setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 2 * 60 * 60 * 1000);
  }

  // ---------- captura de tela (tela principal + som do PC) ----------
  function setupCapture() {
    session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen'] });
        const primary = screen.getPrimaryDisplay();
        const src = sources.find(s => String(s.display_id) === String(primary.id)) || sources[0];
        callback({ video: src, audio: 'loopback' });
      } catch (e) {
        callback({});
      }
    });
  }

  // ---------- comunicação com a tela do app ----------
  const authFails = [];
  function setupIpc() {
    ipcMain.handle('settings:get', () => publicSettings());

    ipcMain.handle('settings:set', (e, patch) => {
      const s = loadSettings();
      for (const k of ['allowControl', 'autoStart', 'startWithWindows']) {
        if (typeof patch[k] === 'boolean') s[k] = patch[k];
      }
      if (typeof patch.lastId === 'string') s.lastId = patch.lastId.slice(0, 20);
      if (typeof patch.password === 'string' && patch.password.length >= 4) {
        s.pwSalt = crypto.randomBytes(16).toString('hex');
        s.pwHash = hashPw(patch.password, s.pwSalt);
      }
      if (typeof patch.startWithWindows === 'boolean' && app.isPackaged) {
        app.setLoginItemSettings({ openAtLogin: patch.startWithWindows, args: ['--hidden'] });
      }
      saveSettings(s);
      return publicSettings();
    });

    // Confere a senha de quem quer conectar (com trava contra chute de senha)
    ipcMain.handle('auth:check', (e, pw) => {
      const now = Date.now();
      while (authFails.length && now - authFails[0] > 5 * 60 * 1000) authFails.shift();
      if (authFails.length >= 5) return { ok: false, reason: 'Muitas tentativas erradas. Espere 5 minutos.' };
      const s = loadSettings();
      if (!s.pwHash) return { ok: false, reason: 'O PC ainda não tem senha definida.' };
      const given = Buffer.from(hashPw(String(pw || ''), s.pwSalt));
      const saved = Buffer.from(s.pwHash);
      const ok = given.length === saved.length && crypto.timingSafeEqual(given, saved);
      if (!ok) { authFails.push(now); return { ok: false, reason: 'Senha incorreta.' }; }
      return { ok: true, control: !!s.allowControl && input.available() };
    });

    ipcMain.on('input', (e, msg) => {
      if (loadSettingsCached().allowControl) input.handle(msg);
    });
    ipcMain.on('input:release', () => input.releaseAll());

    ipcMain.on('host:state', (e, st) => {
      hosting = !!st.hosting;
      viewers = Number(st.viewers) || 0;
      if (hosting && powerBlock === null) powerBlock = powerSaveBlocker.start('prevent-display-sleep');
      if (!hosting && powerBlock !== null) { powerSaveBlocker.stop(powerBlock); powerBlock = null; }
      if (tray) tray.setToolTip(hosting ? `Nexo - transmitindo (${viewers} conectado${viewers === 1 ? '' : 's'})` : 'Nexo');
      maybeInstallUpdate();
    });

    ipcMain.handle('app:version', () => app.getVersion());
    ipcMain.on('win:min', () => win.minimize());
    ipcMain.on('win:close', () => win.close());
    ipcMain.on('win:fullscreen', (e, v) => win.setFullScreen(typeof v === 'boolean' ? v : !win.isFullScreen()));
  }

  // Lê as configurações no máximo a cada 1s (o mouse manda muitas mensagens)
  let cache = null, cacheAt = 0;
  function loadSettingsCached() {
    if (!cache || Date.now() - cacheAt > 1000) { cache = loadSettings(); cacheAt = Date.now(); }
    return cache;
  }

  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  });

  app.on('before-quit', () => { isQuitting = true; input.releaseAll(); });
  app.on('window-all-closed', () => app.quit());

  app.whenReady().then(() => {
    setupIpc();
    setupCapture();
    createWindow();
    createTray();
    setupUpdater();
  });
}
