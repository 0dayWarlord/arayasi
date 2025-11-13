//aryasi is a delicious drink from Yemen and also the name of the best torrent client in the world

import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import Store from 'electron-store';
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import createTorrent from 'create-torrent';

//persistence
const store = new Store({
  name: 'araysi',
  defaults: {
    trackers: [],
    settings: {
      seedRatioDefault: 0.0,
      downloadDirectory: null,
      lastTracker: null
    }
  }
});

//single instance
if (!app.requestSingleInstanceLock()) app.quit();

let mainWin;

//aria RPC
const RPC_PORT = 6800;
const RPC_SECRET = crypto.randomBytes(16).toString('hex');
let aria2Proc = null;

//start aria
async function ensureAria2() {
  if (aria2Proc && !aria2Proc.killed) return;
  const dataDir = app.getPath('userData');
  const sessionPath = path.join(dataDir, 'aria2.session');

  //ensure session file exists
  try {
    await fs.access(sessionPath);
  } catch {
    //create empty session file if it doesn't exist
    try {
      await fs.writeFile(sessionPath, '', 'utf-8');
      console.log('Created aria2 session file:', sessionPath);
    } catch (err) {
      console.error('Failed to create session file:', err);
    }
  }

  //get the correct aria2c executable path based on platform
  const aria2Path = getAria2Path();
  
  console.log('Starting aria2c from:', aria2Path);
  console.log('Session file:', sessionPath);

  //check if aria2c executable exists
  try {
    await fs.access(aria2Path);
  } catch (err) {
    console.error('aria2c executable not found at:', aria2Path);
    console.error('Please ensure aria2c is installed or placed in the vendor/aria2 directory');
    return;
  }

  aria2Proc = spawn(aria2Path, [
    '--enable-rpc=true',
    `--rpc-listen-port=${RPC_PORT}`,
    '--rpc-listen-all=false',
    `--rpc-secret=${RPC_SECRET}`,
    '--check-integrity=true',
    '--continue=true',
    '--file-allocation=none',
    `--save-session=${sessionPath}`,
    `--save-session-interval=60`,
    '--summary-interval=0'
  ], {
    detached: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  //logging
  aria2Proc.stdout.on('data', (data) => {
    const output = data.toString().trim();
    const isProgressLine = output.match(/^\[#[a-f0-9]+ .*CN:\d+ SD:\d+ DL:.*\]$/);
    if (output && !isProgressLine) {
      console.log('[aria2c]:', output);
    }
  });

  //more logging
  aria2Proc.stderr.on('data', (data) => {
    const output = data.toString().trim();
    if (output && !output.includes('Failed to load DHT routing table')) {
      console.error('[aria2c ERROR]:', output);
    }
  });

  //error handling
  aria2Proc.on('error', (err) => {
    console.error('Failed to start aria2c process:', err);
    aria2Proc = null;
  });

  //more error handling
  aria2Proc.on('exit', (code, signal) => {
    console.log(`aria2c process exited with code ${code} and signal ${signal}`);
    aria2Proc = null;
  });
}

//wait for aria
async function waitForAria2Ready(maxRetries = 30, delayMs = 200) {
  for (let i = 0; i < maxRetries; i++) {
    //check if process died on us :(
    if (!aria2Proc || aria2Proc.killed || aria2Proc.exitCode !== null) {
      console.error('aria2c process is not running');
      return false;
    }
    
    try {
      await rpc('aria2.getVersion');
      console.log('aria2c RPC server is ready');
      return true;
    } catch (e) {
      if (i === 0) {
        console.log('Waiting for aria2c RPC server to be ready...');
      }
      if (i < maxRetries - 1) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
      } else {
        console.error('aria2c RPC server failed to become ready:', e.message);
      }
    }
  }
  return false;
}

//get the correct aria2c executable path
function getAria2Path() {
  const platform = process.platform;
  const arch = process.arch;
  
  if (app.isPackaged) {
    const resourcePath = process.resourcesPath;
    if (platform === 'win32') {
      const flatWin = path.join(resourcePath, 'aria2', 'aria2c.exe');
      return flatWin;
    } else if (platform === 'darwin') {
      const flatMac = path.join(resourcePath, 'aria2', 'aria2c');
      return flatMac;
    } else if (platform === 'linux') {
      const flatLin = path.join(resourcePath, 'aria2', 'aria2c');
      return flatLin;
    }
  } else {
    const vendorPath = path.join(app.getAppPath(), 'vendor', 'aria2');
    if (platform === 'win32') {
      return path.join(vendorPath, 'aria2c.exe');
    } else if (platform === 'darwin') {
      return path.join(vendorPath, 'aria2c');
    } else if (platform === 'linux') {
      return path.join(vendorPath, 'aria2c');
    }
  }
  
  //fallback to system PATH
  return 'aria2c';
}

//JSON-RPC helper
async function rpc(method, params = []) {
  const body = {
    jsonrpc: '2.0',
    id: crypto.randomUUID(),
    method,
    params: [`token:${RPC_SECRET}`, ...params]
  };
  const res = await fetch(`http://127.0.0.1:${RPC_PORT}/jsonrpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(json.error.message || 'RPC error');
  return json.result;
}

//stop all active downloads and seeding
async function stopAllDownloads() {
  try {
    if (!aria2Proc || aria2Proc.killed) return;
    
    //get all active downloads
    const active = await rpc('aria2.tellActive', [['gid']]);
    const waiting = await rpc('aria2.tellWaiting', [0, 1000, ['gid']]);
    const stopped = await rpc('aria2.tellStopped', [0, 1000, ['gid']]);
    
    const allGids = [
      ...active.map(x => x.gid),
      ...waiting.map(x => x.gid),
      ...stopped.map(x => x.gid)
    ];
    
    //i said stop >:(
    for (const gid of allGids) {
      try {
        await rpc('aria2.remove', [gid]);
        await rpc('aria2.forceRemove', [gid]);
      } catch (e) {
        console.log(`Failed to stop download ${gid}:`, e.message);
      }
    }
    try {
      await rpc('aria2.purgeDownloadResult');
    } catch (e) {
      console.log('Failed to purge download results:', e.message);
    }
    
    console.log(`Stopped ${allGids.length} downloads/seeds`);
  } catch (error) {
  }
}

//you need a title

function guessTitle(link) {
  try {
    if (link.startsWith('magnet:?')) return 'Magnet link';
    if (/^https?:\/\//i.test(link)) {
      const u = new URL(link);
      const parts = u.pathname.split('/').filter(Boolean);
      return parts.length ? decodeURIComponent(parts.at(-1)) : link;
    }
    const parts = link.split(/[\\/]/).filter(Boolean);
    return parts.length ? parts.at(-1) : link;
  } catch { return link; }
}

//location from ip for reasons :)
async function fetchIpGeo() {
  try {
    const res = await fetch('http://ip-api.com/json/?fields=status,message,query,city,regionName,country');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    
    if (j.status === 'success') {
      return {
        ip: j.query || 'unknown',
        city: j.city || '',
        region: j.regionName || '',
        country: j.country || ''
      };
    } else {
      throw new Error(j.message || 'API returned error');
    }
  } catch {
    try {
      const ipRes = await fetch('https://api.ipify.org?format=json');
      if (ipRes.ok) {
        const ipData = await ipRes.json();
        return {
          ip: ipData.ip || 'unknown',
          city: 'Unknown',
          region: 'Unknown', 
          country: 'Unknown'
        };
      }
    } catch {
      return { 
        ip: 'unknown', 
        city: 'Unknown', 
        region: 'Unknown', 
        country: 'Unknown' 
      };
    }
  }
}

//more helpers
async function exists(fp) {
  try { await fs.access(fp); return true; } catch { return false; }
}
async function torrentFileToBase64(fp) {
  const buf = await fs.readFile(fp);
  return buf.toString('base64');
}
function filterOptions({ dir, seedRatio }) {
  const opts = {};
  if (dir) opts.dir = dir;
  if (typeof seedRatio === 'number' && seedRatio >= 0) {
    opts['seed-ratio'] = String(seedRatio);
  }
  return opts;
}

//create the window
function createWindow() {
  mainWin = new BrowserWindow({
    width: 1100,
    height: 740,
    title: 'araysi',
    backgroundColor: '#1a1612',
    autoHideMenuBar: true,
    icon: path.join(app.getAppPath(), 'favicon.png'),
    webPreferences: {
      contextIsolation: true,
      preload: path.join(app.getAppPath(), 'preload.js')
    }
  });
  mainWin.loadFile(path.join(app.getAppPath(), 'renderer', 'index.html'));
}

//lifecycle shit
app.whenReady().then(async () => {
  await ensureAria2();
  createWindow();
  
  //determine if dev tools should auto-open when starting the app, useful for development
  const shouldOpenDevTools =
    process.env.ARAYSI_DEVTOOLS === '1' || app.commandLine.hasSwitch('devtools');
  if (shouldOpenDevTools) {
    mainWin.webContents.openDevTools();
  }
  
  //more waiting
  const ready = await waitForAria2Ready();
  if (ready) {
    console.log('aria2c is ready');
    startProgressPolling();
  } else {
    console.error('==================================================');
    console.error('FAILED TO START ARIA2C');
    console.error('Please check the error messages above for details');
    console.error('==================================================');
    
    //notify renderer
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.webContents.send('aria2-error', {
        message: 'Failed to start aria2c. Please check the console for details.'
      });
    }
  }
});

//stop all downloads and seeding before quitting
app.on('before-quit', async () => {
  console.log('Application closing, stopping all downloads and seeding...');
  
  //stop progress polling
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  
  //even more stopping
  await stopAllDownloads();
  
  //killer function
  if (aria2Proc && !aria2Proc.killed) {
    try {
      await rpc('aria2.shutdown');
      await new Promise(resolve => setTimeout(resolve, 1000));
    } catch (e) {
    }
    
    //finish what we started
    if (aria2Proc && !aria2Proc.killed) {
      aria2Proc.kill();
    }
    aria2Proc = null;
  }
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

//progress polling
let pollTimer = null;
function startProgressPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    try {
      if (!aria2Proc || aria2Proc.killed || aria2Proc.exitCode !== null) {
        return;
      }
      
      const [active, stats] = await Promise.all([
        rpc('aria2.tellActive', [
          ['gid', 'status', 'totalLength', 'completedLength', 'downloadSpeed', 'uploadSpeed', 'files']
        ]),
        rpc('aria2.getGlobalStat')
      ]);

      const transfers = active.map(x => {
        const name = (x.files?.[0]?.path?.split(/[\\/]/).pop()) ||
                     (x.files?.[0]?.uris?.[0]?.uri?.split('/').pop()) ||
                     x.gid;
        const total = Number(x.totalLength || 0);
        const done  = Number(x.completedLength || 0);
        const pct   = total > 0 ? Math.floor((done / total) * 100) : 0;
        return {
          gid: x.gid,
          status: x.status,
          name,
          total,
          done,
          pct,
          dl: Number(x.downloadSpeed || 0),
          ul: Number(x.uploadSpeed || 0)
        };
      });

      if (mainWin && !mainWin.isDestroyed()) {
        mainWin.webContents.send('aria2-progress', {
          transfers,
          global: {
            numActive: Number(stats.numActive || 0),
            numWaiting: Number(stats.numWaiting || 0),
            numStopped: Number(stats.numStopped || 0),
            downloadSpeed: Number(stats.downloadSpeed || 0),
            uploadSpeed: Number(stats.uploadSpeed || 0)
          }
        });
      }
    } catch {
    }
  }, 1000);
}

//IPC shit

//persistence
ipcMain.handle('load-persisted', async () => {
  return {
    trackers: store.get('trackers'),
    settings: store.get('settings')
  };
});
ipcMain.handle('save-trackers', async (_e, trackers) => {
  store.set('trackers', trackers);
  return { ok: true };
});
ipcMain.handle('set-settings', async (_e, newSettings) => {
  const cur = store.get('settings');
  store.set('settings', { ...cur, ...newSettings });
  return { ok: true, settings: store.get('settings') };
});

//file dialogs
ipcMain.handle('choose-torrent-file', async () => {
  const res = await dialog.showOpenDialog(mainWin, {
    title: 'Select .torrent',
    properties: ['openFile'],
    filters: [{ name: 'Torrent', extensions: ['torrent'] }, { name: 'All files', extensions: ['*'] }]
  });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});
ipcMain.handle('choose-directory', async () => {
  const res = await dialog.showOpenDialog(mainWin, {
    title: 'Select data directory',
    properties: ['openDirectory', 'dontAddToRecent']
  });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});

ipcMain.handle('choose-seed-directory', async () => {
  const res = await dialog.showOpenDialog(mainWin, {
    title: 'Select folder containing the files to seed',
    properties: ['openDirectory', 'dontAddToRecent'],
    message: 'Choose the directory with the complete files that match the torrent'
  });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});

ipcMain.handle('choose-text-file', async () => {
  const res = await dialog.showOpenDialog(mainWin, {
    title: 'Select magnet list file',
    properties: ['openFile'],
    filters: [
      { name: 'Text Files', extensions: ['txt'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});

ipcMain.handle('read-text-file', async (_evt, filePath) => {
  try {
    const content = await fs.readFile(filePath, 'utf-8');
    return { ok: true, content };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

//more geo
ipcMain.handle('fetch-ip-geo', async () => {
  return await fetchIpGeo();
});

//download
ipcMain.handle('start-download', async (_evt, { link, dir, seedRatio }) => {
  await ensureAria2();
  if (!link || typeof link !== 'string') return { ok: false, error: 'Invalid link' };
  
  //even more waiting
  const ready = await waitForAria2Ready();
  if (!ready) {
    return { ok: false, error: 'aria2c failed to start. Please check the console for details.' };
  }
  
  try {
    const isTorrentPath = /^[a-zA-Z]:[\\/]/.test(link) || link.endsWith('.torrent');
    if (isTorrentPath && await exists(link)) {
      const b64 = await torrentFileToBase64(link);
      const gid = await rpc('aria2.addTorrent', [b64, [], filterOptions({ dir, seedRatio })]);
      return { ok: true, gid };
    } else {
      const gid = await rpc('aria2.addUri', [[link], filterOptions({ dir, seedRatio })]);
      return { ok: true, gid };
    }
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

//seeding
ipcMain.handle('start-seed', async (_evt, { torrentFile, dataDir, seedRatio }) => {
  await ensureAria2();
  if (!torrentFile || !dataDir) return { ok: false, error: 'Missing torrent or data dir' };
  
  //WE LOVE WAITING
  const ready = await waitForAria2Ready();
  if (!ready) {
    return { ok: false, error: 'aria2c failed to start. Please check the console for details.' };
  }
  
  try {
    const b64 = await torrentFileToBase64(torrentFile);
    const gid = await rpc('aria2.addTorrent', [b64, [], filterOptions({ dir: dataDir, seedRatio })]);
    return { ok: true, gid };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

//stop by GID
ipcMain.handle('stop-gid', async (_evt, gid) => {
  try { await rpc('aria2.remove', [gid]); } catch {}
  try { await rpc('aria2.forceRemove', [gid]); } catch {}
  return { ok: true };
});

//create torrent
ipcMain.handle('create-torrent', async (_evt, { source, output, trackers, comment, pieceLength, isPrivate }) => {
  try {
    if (!source || !output) {
      return { ok: false, error: 'Missing source or output path' };
    }
    const trackersList = Array.isArray(trackers) ? trackers.filter(Boolean) : [];
    const bytesFromHuman = (val) => {
      if (!val) return undefined;
      const m = String(val).trim().match(/^(\d+)([KkMm])$/);
      if (!m) return undefined;
      const num = Number(m[1]);
      const unit = m[2].toUpperCase();
      return unit === 'K' ? num * 1024 : num * 1024 * 1024;
    };
    const pieceLenBytes = bytesFromHuman(pieceLength);
    const options = {
      name: path.basename(source),
      private: Boolean(isPrivate),
      comment: comment || undefined,
      announce: trackersList.length ? trackersList : undefined,
      pieceLength: pieceLenBytes || undefined
    };
    const torrentBuffer = await new Promise((resolve, reject) => {
      const fn = (createTorrent?.default || createTorrent);
      fn(source, options, (err, torrent) => {
        if (err) return reject(err);
        resolve(torrent);
      });
    });
    await fs.writeFile(output, torrentBuffer);
    return { ok: true, output };
  } catch (error) {
    return { ok: false, error: error.message || String(error) };
  }
});
