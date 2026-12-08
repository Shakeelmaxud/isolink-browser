const { app, BrowserWindow, ipcMain, session, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');

let mainWindow;
const guestPartitions = new Map(); // guest webContentsId -> partition name
const proxyCreds = new Map();      // partition -> {username, password}
const vpnProcesses = new Map();    // profileId -> child process

function configPath() { return path.join(app.getPath('userData'), 'isolink-config.json'); }
function statePath() { return path.join(app.getPath('userData'), 'session-state.json'); }
function vpnDir() { const d = path.join(app.getPath('userData'), 'vpn-profiles'); fs.mkdirSync(d, { recursive: true }); return d; }

function defaultConfig() {
  return {
    containers: [
      { id: 'default', name: 'Default', color: '#6a3df0' }
    ],
    links: {
      google:    { mode: 'own' },
      facebook:  { mode: 'own' },
      whatsapp:  { mode: 'own' },
      instagram: { mode: 'own' }
    },
    extensions: [],   // {path, name, id, scope: 'all' | containerId}
    vpnProfiles: [],  // {id, name, type: 'openvpn'|'wireguard', path}
    lastContainer: 'default'
  };
}

function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    const cfg = defaultConfig();
    return { ...cfg, ...raw, links: { ...cfg.links, ...(raw.links || {}) } };
  } catch { return defaultConfig(); }
}

function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2));
}

function tuneSessionObject(ses) {
  if (!ses || ses.__isolinkTuned) return ses;
  ses.__isolinkTuned = true;
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    const allowed = ['media', 'notifications', 'fullscreen', 'clipboard-read', 'clipboard-sanitized-write', 'geolocation'];
    callback(allowed.includes(permission));
  });
  ses.on('will-download', (event, item) => {
    const dir = app.getPath('downloads');
    const filename = item.getFilename();
    const ext = path.extname(filename);
    const base = path.basename(filename, ext);
    let dest = path.join(dir, filename);
    let i = 1;
    while (fs.existsSync(dest)) dest = path.join(dir, `${base} (${i++})${ext}`);
    item.setSavePath(dest);
  });
  return ses;
}

function tunePartition(partition) {
  if (!partition) return tuneSessionObject(session.defaultSession);
  return tuneSessionObject(session.fromPartition(partition));
}

// Proxy authentication (per partition)
app.on('login', (event, webContents, request, authInfo, callback) => {
  if (!authInfo.isProxy) return;
  for (const [partition, creds] of proxyCreds.entries()) {
    try {
      if (session.fromPartition(partition) === webContents.session) {
        event.preventDefault();
        callback(creds.username, creds.password);
        return;
      }
    } catch {}
  }
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440, height: 920, minWidth: 900, minHeight: 600,
    title: 'IsoLink Browser', backgroundColor: '#12121a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      webviewTag: true, contextIsolation: true, nodeIntegration: false
    }
  });
  mainWindow.loadFile('index.html');

  if (process.env.ISOLINK_SHOT) {
    const shoot = async (name) => {
      try {
        const img = await mainWindow.webContents.capturePage();
        fs.writeFileSync(path.join(__dirname, name), img.toPNG());
        console.log('SHOT SAVED', name);
      } catch (e) { console.log('SHOT FAIL', name, e.message); }
    };
    setTimeout(async () => {
      await shoot('screenshot-start.png');
      try { await mainWindow.webContents.executeJavaScript("var q=document.querySelectorAll('.quick-grid .quick')[2]; if(q){q.click(); 'clicked'} else 'no-quick'"); } catch (e) { console.log('CLICK FAIL', e.message); }
      setTimeout(async () => { await shoot('screenshot-google.png'); app.quit(); }, 20000);
    }, 4500);
  }
  mainWindow.webContents.on('did-attach-webview', (event, guest) => {
    tuneSessionObject(guest.session);
    guest.setWindowOpenHandler(({ url }) => {
      const partition = guestPartitions.get(guest.id) || null;
      mainWindow.webContents.send('new-tab', { url, partition });
      return { action: 'deny' };
    });
  });
}

/* ---------- IPC: config + session state ---------- */
ipcMain.handle('config:get', () => loadConfig());
ipcMain.handle('config:save', (e, cfg) => { saveConfig(cfg); return true; });
ipcMain.handle('state:get', () => {
  try { return JSON.parse(fs.readFileSync(statePath(), 'utf8')); } catch { return null; }
});
ipcMain.handle('state:save', (e, state) => {
  fs.mkdirSync(path.dirname(statePath()), { recursive: true });
  fs.writeFileSync(statePath(), JSON.stringify(state));
  return true;
});
ipcMain.handle('tune-partition', (e, partition) => { tunePartition(partition); return true; });
ipcMain.on('guest-partition', (e, data) => { guestPartitions.set(data.id, data.partition); });

/* ---------- IPC: proxy per partition ---------- */
ipcMain.handle('proxy:set', async (e, { partition, rules, username, password }) => {
  const ses = tunePartition(partition);
  if (rules) await ses.setProxy({ proxyRules: rules });
  else await ses.setProxy({ mode: 'direct' });
  if (username) proxyCreds.set(partition, { username, password: password || '' });
  else proxyCreds.delete(partition);
  return true;
});

/* ---------- IPC: dialogs ---------- */
ipcMain.handle('dialog:pickFolder', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('dialog:pickVpnFile', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [{ name: 'VPN config (OpenVPN / WireGuard)', extensions: ['ovpn', 'conf'] }]
  });
  return r.canceled ? null : r.filePaths[0];
});

/* ---------- IPC: Chrome extensions (per session/partition) ---------- */
ipcMain.handle('ext:load', async (e, { partition, extPath }) => {
  const ses = tunePartition(partition);
  const ext = await ses.loadExtension(extPath, { allowFileAccess: true });
  return { id: ext.id, name: (ext.manifest && ext.manifest.name) || ext.name || path.basename(extPath), version: ext.version || '' };
});
ipcMain.handle('ext:remove', async (e, { partition, id }) => {
  try { session.fromPartition(partition).removeExtension(id); } catch {}
  return true;
});

/* ---------- IPC: VPN profiles ---------- */
ipcMain.handle('vpn:import', async (e, srcPath) => {
  const ext = path.extname(srcPath).toLowerCase();
  const type = ext === '.ovpn' ? 'openvpn' : 'wireguard';
  const dest = path.join(vpnDir(), Date.now().toString(36) + '-' + path.basename(srcPath));
  fs.copyFileSync(srcPath, dest);
  return { id: 'vpn-' + Date.now().toString(36), name: path.basename(srcPath), type, path: dest };
});

function findBinary(name) {
  return new Promise((resolve) => {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    execFile(cmd, [name], (err, stdout) => {
      if (err || !stdout) return resolve(null);
      resolve(stdout.split(/\r?\n/)[0].trim() || null);
    });
  });
}

ipcMain.handle('vpn:connect', async (e, profile) => {
  if (vpnProcesses.has(profile.id)) return { ok: true, note: 'Ye profile pehle se connected hai.' };
  if (profile.type === 'openvpn') {
    let bin = await findBinary('openvpn');
    if (!bin && process.platform === 'win32') {
      const candidates = [
        'C:\\Program Files\\OpenVPN\\bin\\openvpn.exe',
        'C:\\Program Files (x86)\\OpenVPN\\bin\\openvpn.exe'
      ];
      bin = candidates.find(p => fs.existsSync(p)) || null;
    }
    if (!bin) return { ok: false, error: 'Is PC par OpenVPN client installed nahi mila. Profile save ho gaya hai — pehle OpenVPN Community/Connect install karein, phir Connect dabayein. Tab tak is container ke liye Proxy mode istemal ho sakta hai.' };
    try {
      const child = spawn(bin, ['--config', profile.path], { windowsHide: true });
      vpnProcesses.set(profile.id, child);
      child.on('exit', () => vpnProcesses.delete(profile.id));
      child.on('error', () => vpnProcesses.delete(profile.id));
      return { ok: true, note: 'OpenVPN start ho gaya hai. Agar Windows admin permission mange to Allow karein.' };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  }
  if (profile.type === 'wireguard') {
    return { ok: false, error: 'WireGuard profile save ho gaya hai. Connect ke liye WireGuard app me ye .conf file import karein (profile ki file app ke data folder me copy ho chuki hai), ya is container ke liye Proxy mode use karein.' };
  }
  return { ok: false, error: 'Unknown VPN profile type.' };
});

ipcMain.handle('vpn:disconnect', async (e, profileId) => {
  const child = vpnProcesses.get(profileId);
  if (child) { try { child.kill(); } catch {} vpnProcesses.delete(profileId); }
  return true;
});
ipcMain.handle('vpn:status', async () => [...vpnProcesses.keys()]);

async function loadBundledPsono() {
  const psonoPath = path.join(__dirname, 'extensions', 'psono');
  if (!fs.existsSync(path.join(psonoPath, 'manifest.json'))) { console.log('PSONO_BUNDLED_MISSING'); return; }
  const cfg = loadConfig();
  const partitions = cfg.containers.map(c => 'persist:container-' + c.id)
    .concat(['google', 'facebook', 'whatsapp', 'instagram'].map(s => 'persist:global-' + s));
  for (const p of partitions) {
    try {
      const ext = await tunePartition(p).loadExtension(psonoPath, { allowFileAccess: true });
      console.log('PSONO_LOAD_OK', p, ext.id);
    } catch (e) {
      console.log('PSONO_LOAD_FAIL', p, e.message);
    }
  }
}

app.whenReady().then(async () => {
  tunePartition(null);
  await loadBundledPsono();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
