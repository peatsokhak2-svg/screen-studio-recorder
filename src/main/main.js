const {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
  Tray
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { SettingsStore } = require('./store');
const {
  buildRecordingFilename,
  buildTrimmedFilename,
  sanitizeFilename,
  clamp
} = require('../shared/utils');

let mainWindow = null;
let tray = null;
let settingsStore = null;
let isQuitting = false;
let currentRecordingState = 'idle'; // 'idle' | 'countdown' | 'recording' | 'paused'
let cursorPollTimer = null;
let clickMonitorProcess = null;
let lastCursorPayload = { x: -1, y: -1 };

// Selected capture target used by setDisplayMediaRequestHandler
let pendingCaptureTarget = {
  sourceId: null,
  displayId: '',
  includeSystemAudio: true
};

// Active file write streams keyed by sessionId
const activeStreams = new Map();

function getDefaultOutputDir() {
  const videosDir = app.getPath('videos');
  return path.join(videosDir, 'Screen Studio');
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function getAppIcon() {
  const pngPath = path.join(__dirname, '../../assets/icon.png');
  if (fs.existsSync(pngPath)) {
    const img = nativeImage.createFromPath(pngPath);
    if (!img.isEmpty()) return img;
  }
  // Fallback minimal 16x16 crimson dot PNG icon (base64)
  const fallbackDataUrl =
    'data:image/svg+xml;base64,' +
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
        '<rect width="64" height="64" rx="16" fill="#14171c"/>' +
        '<circle cx="32" cy="32" r="14" fill="#ef4444"/>' +
        '</svg>'
    ).toString('base64');
  return nativeImage.createFromDataURL(fallbackDataUrl);
}

function sendCommand(command) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('studio:command', command);
  }
}

function updateTrayMenu() {
  if (!tray) return;
  const isRecording =
    currentRecordingState === 'recording' || currentRecordingState === 'paused';
  const isPaused = currentRecordingState === 'paused';

  const template = [
    {
      label: isRecording ? 'Stop Recording (Ctrl+Shift+R)' : 'Start Recording (Ctrl+Shift+R)',
      click: () => sendCommand('toggle-record')
    },
    ...(isRecording
      ? [
          {
            label: isPaused ? 'Resume Recording (Ctrl+Shift+P)' : 'Pause Recording (Ctrl+Shift+P)',
            click: () => sendCommand('toggle-pause')
          },
          {
            label: 'Toggle Zoom on Mouse (Ctrl+Shift+Z)',
            click: () => sendCommand('zoom-toggle')
          }
        ]
      : []),
    { type: 'separator' },
    {
      label: 'Open Recordings Folder',
      click: () => {
        const dir = settingsStore.getAll().outputDir;
        ensureDir(dir);
        shell.openPath(dir);
      }
    },
    {
      label: 'Show Screen Studio',
      click: () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ];

  tray.setContextMenu(Menu.buildFromTemplate(template));
  tray.setToolTip(
    currentRecordingState === 'recording'
      ? 'Screen Studio — Recording...'
      : currentRecordingState === 'paused'
        ? 'Screen Studio — Paused'
        : 'Screen Studio'
  );
}

function resolveCapturedDisplay() {
  const displays = screen.getAllDisplays();
  if (pendingCaptureTarget.displayId) {
    const matched = displays.find(
      (d) => String(d.id) === String(pendingCaptureTarget.displayId)
    );
    if (matched) return matched;
  }
  return screen.getPrimaryDisplay();
}

function getNormalizedCursor() {
  const point = screen.getCursorScreenPoint();
  const display = resolveCapturedDisplay();
  const bounds =
    display && display.bounds ? display.bounds : { x: 0, y: 0, width: 1920, height: 1080 };
  return {
    x: clamp((point.x - bounds.x) / Math.max(1, bounds.width), 0, 1),
    y: clamp((point.y - bounds.y) / Math.max(1, bounds.height), 0, 1)
  };
}

function startCursorTracking() {
  if (cursorPollTimer) return;
  lastCursorPayload = { x: -1, y: -1 };
  cursorPollTimer = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      const { x: nx, y: ny } = getNormalizedCursor();
      if (
        Math.abs(nx - lastCursorPayload.x) > 0.0005 ||
        Math.abs(ny - lastCursorPayload.y) > 0.0005
      ) {
        lastCursorPayload = { x: nx, y: ny };
        mainWindow.webContents.send('studio:cursor', lastCursorPayload);
      }
    } catch {
      // Ignore transient cursor query errors
    }
  }, 16);
}

function stopCursorTracking() {
  if (cursorPollTimer) {
    clearInterval(cursorPollTimer);
    cursorPollTimer = null;
  }
}

function startClickTracking() {
  if (clickMonitorProcess || process.platform !== 'win32') return;

  // Lightweight zero-dependency Windows click watcher using user32.dll GetAsyncKeyState
  const psScript = [
    '$sig = "[DllImport(\\"user32.dll\\")] public static extern short GetAsyncKeyState(int vKey);";',
    '$api = Add-Type -MemberDefinition $sig -Name "WinClickApi" -Namespace "ScreenStudio" -PassThru;',
    '$prevL = $false; $prevR = $false;',
    'while ($true) {',
    '  $curL = ($api::GetAsyncKeyState(0x01) -band 0x8000) -ne 0;',
    '  $curR = ($api::GetAsyncKeyState(0x02) -band 0x8000) -ne 0;',
    '  if ($curL -and -not $prevL) { [Console]::Out.WriteLine("L"); [Console]::Out.Flush(); }',
    '  if ($curR -and -not $prevR) { [Console]::Out.WriteLine("R"); [Console]::Out.Flush(); }',
    '  $prevL = $curL; $prevR = $curR;',
    '  Start-Sleep -Milliseconds 16;',
    '}'
  ].join(' ');

  try {
    clickMonitorProcess = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }
    );

    let lineBuf = '';
    clickMonitorProcess.stdout.on('data', (chunk) => {
      lineBuf += chunk.toString('utf8');
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() || '';
      for (const raw of lines) {
        const token = raw.trim();
        if (token !== 'L' && token !== 'R') continue;
        if (!mainWindow || mainWindow.isDestroyed()) continue;
        try {
          const pos = getNormalizedCursor();
          mainWindow.webContents.send('studio:click', {
            button: token === 'R' ? 'right' : 'left',
            x: pos.x,
            y: pos.y
          });
        } catch {
          // ignore
        }
      }
    });

    clickMonitorProcess.on('exit', () => {
      clickMonitorProcess = null;
    });
    clickMonitorProcess.on('error', () => {
      clickMonitorProcess = null;
    });
  } catch (err) {
    console.warn('Windows click monitor unavailable:', err.message);
    clickMonitorProcess = null;
  }
}

function stopClickTracking() {
  if (clickMonitorProcess) {
    try {
      clickMonitorProcess.kill();
    } catch {
      // ignore
    }
    clickMonitorProcess = null;
  }
}

function registerHotkeys() {
  globalShortcut.unregisterAll();
  const settings = settingsStore.getAll();
  const registered = {
    startStop: false,
    pauseResume: false,
    zoomToggle: false,
    zoomIn: false,
    zoomOut: false
  };

  const safeRegister = (accel, command) => {
    if (!accel) return false;
    try {
      return globalShortcut.register(accel, () => sendCommand(command));
    } catch (err) {
      console.warn(`Failed to register hotkey (${accel}):`, err.message);
      return false;
    }
  };

  registered.startStop = safeRegister(settings.hotkeyStartStop, 'toggle-record');
  registered.pauseResume = safeRegister(settings.hotkeyPauseResume, 'toggle-pause');
  registered.zoomToggle = safeRegister(settings.hotkeyZoomToggle, 'zoom-toggle');
  registered.zoomIn = safeRegister('CommandOrControl+Shift+Up', 'zoom-in');
  registered.zoomOut = safeRegister('CommandOrControl+Shift+Down', 'zoom-out');

  return registered;
}

function setupDisplayMediaHandler() {
  session.defaultSession.setDisplayMediaRequestHandler(
    async (_request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: 1, height: 1 }
        });

        let chosen = sources.find((s) => s.id === pendingCaptureTarget.sourceId);
        if (!chosen) {
          chosen = sources.find((s) => s.id.startsWith('screen:')) || sources[0];
        }

        if (!chosen) {
          callback({});
          return;
        }

        const grant = { video: chosen };
        if (pendingCaptureTarget.includeSystemAudio) {
          // On Windows, 'loopback' captures native WASAPI system audio directly.
          grant.audio = 'loopback';
        }
        callback(grant);
      } catch (err) {
        console.error('Display media handler error:', err);
        callback({});
      }
    },
    { useSystemPicker: false }
  );
}

function createWindow() {
  const icon = getAppIcon();

  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0e1013',
    title: 'Screen Studio',
    icon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Critical: keep canvas/timer loops running smoothly when minimized during recording
      backgroundThrottling: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  mainWindow.on('close', (event) => {
    if (!isQuitting && (currentRecordingState === 'recording' || currentRecordingState === 'paused')) {
      event.preventDefault();
      mainWindow.minimize();
    }
  });

  mainWindow.on('closed', () => {
    stopCursorTracking();
    stopClickTracking();
    mainWindow = null;
  });
}

function createTray() {
  try {
    const icon = getAppIcon().resize({ width: 16, height: 16 });
    tray = new Tray(icon);
    tray.on('double-click', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });
    updateTrayMenu();
  } catch (err) {
    console.warn('Tray initialization skipped:', err.message);
  }
}

function isPathInsideDir(targetPath, baseDir) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  return resolvedTarget.startsWith(resolvedBase + path.sep);
}

function resolveUniqueFilePath(outDir, desiredName) {
  const ext = path.extname(desiredName);
  const base = path.basename(desiredName, ext);
  let candidateName = desiredName;
  let candidatePath = path.join(outDir, candidateName);
  let counter = 2;
  while (fs.existsSync(candidatePath)) {
    candidateName = `${base}_${counter}${ext}`;
    candidatePath = path.join(outDir, candidateName);
    counter++;
  }
  return { fileName: candidateName, filePath: candidatePath };
}

function registerIpcHandlers() {
  // Capture sources
  ipcMain.handle('sources:list', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 480, height: 270 },
      fetchWindowIcons: true
    });

    return sources.map((src) => ({
      id: src.id,
      name: src.name,
      type: src.id.startsWith('screen:') ? 'screen' : 'window',
      displayId: src.display_id || '',
      thumbnail: src.thumbnail.toDataURL(),
      appIcon: src.appIcon && !src.appIcon.isEmpty() ? src.appIcon.toDataURL() : null
    }));
  });

  ipcMain.handle('sources:select-target', (_event, options) => {
    pendingCaptureTarget = {
      sourceId: options && typeof options.sourceId === 'string' ? options.sourceId : null,
      displayId: options && options.displayId ? String(options.displayId) : '',
      includeSystemAudio: Boolean(options && options.includeSystemAudio)
    };
    return { ok: true };
  });

  // Settings
  ipcMain.handle('settings:get', () => settingsStore.getAll());

  ipcMain.handle('settings:update', (_event, patch) => {
    const updated = settingsStore.update(patch);
    registerHotkeys();
    return updated;
  });

  ipcMain.handle('settings:choose-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: settingsStore.getAll().outputDir
    });
    if (result.canceled || !result.filePaths.length) {
      return null;
    }
    const chosenDir = result.filePaths[0];
    settingsStore.update({ outputDir: chosenDir });
    return chosenDir;
  });

  // Streaming file writer
  ipcMain.handle('recording:start-file', (_event, options) => {
    const settings = settingsStore.getAll();
    const outDir = settings.outputDir || getDefaultOutputDir();
    ensureDir(outDir);

    const ext = (options && options.extension) || 'webm';
    const rawName =
      options && typeof options.fileName === 'string' && options.fileName.trim()
        ? sanitizeFilename(options.fileName, ext)
        : buildRecordingFilename(ext);
    const { fileName, filePath } = resolveUniqueFilePath(outDir, rawName);
    const sessionId = crypto.randomUUID();
    const stream = fs.createWriteStream(filePath);

    activeStreams.set(sessionId, { stream, filePath, fileName, bytesWritten: 0 });
    return { sessionId, filePath, fileName };
  });

  ipcMain.handle('recording:write-chunk', (_event, { sessionId, buffer }) => {
    const entry = activeStreams.get(sessionId);
    if (!entry) return { ok: false, error: 'Unknown recording session' };

    const chunk = Buffer.from(buffer);
    entry.bytesWritten += chunk.length;

    return new Promise((resolve, reject) => {
      const canContinue = entry.stream.write(chunk, (err) => {
        if (err) reject(err);
      });
      if (canContinue) {
        resolve({ ok: true, bytesWritten: entry.bytesWritten });
      } else {
        entry.stream.once('drain', () => {
          resolve({ ok: true, bytesWritten: entry.bytesWritten });
        });
      }
    });
  });

  ipcMain.handle('recording:finish-file', (_event, sessionId) => {
    const entry = activeStreams.get(sessionId);
    if (!entry) return { ok: false };
    activeStreams.delete(sessionId);

    return new Promise((resolve) => {
      entry.stream.end(() => {
        let size = entry.bytesWritten;
        try {
          size = fs.statSync(entry.filePath).size;
        } catch {
          // ignore
        }
        resolve({
          ok: true,
          filePath: entry.filePath,
          fileName: entry.fileName,
          size
        });
      });
    });
  });

  ipcMain.handle('recording:abort-file', (_event, sessionId) => {
    const entry = activeStreams.get(sessionId);
    if (!entry) return { ok: true };
    activeStreams.delete(sessionId);

    return new Promise((resolve) => {
      entry.stream.end(() => {
        try {
          if (fs.existsSync(entry.filePath)) {
            fs.unlinkSync(entry.filePath);
          }
        } catch {
          // ignore
        }
        resolve({ ok: true });
      });
    });
  });

  ipcMain.on('recording:state-changed', (_event, state) => {
    currentRecordingState = state;
    updateTrayMenu();
  });

  // Library management
  ipcMain.handle('library:list', () => {
    const outDir = settingsStore.getAll().outputDir || getDefaultOutputDir();
    ensureDir(outDir);

    const videoExts = new Set(['.mp4', '.webm', '.mkv']);
    const entries = fs.readdirSync(outDir, { withFileTypes: true });
    const files = [];

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!videoExts.has(ext)) continue;

      const fullPath = path.join(outDir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.size === 0) continue;
        files.push({
          name: entry.name,
          path: fullPath,
          ext: ext.slice(1),
          size: stat.size,
          createdAt: stat.mtimeMs,
          fileUrl: pathToFileURL(fullPath).href
        });
      } catch {
        // skip unreadable files
      }
    }

    files.sort((a, b) => b.createdAt - a.createdAt);
    return files;
  });

  ipcMain.handle('library:open-folder', async () => {
    const outDir = settingsStore.getAll().outputDir || getDefaultOutputDir();
    ensureDir(outDir);
    await shell.openPath(outDir);
    return { ok: true };
  });

  ipcMain.handle('library:reveal-file', (_event, filePath) => {
    if (filePath && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('library:rename-file', (_event, { oldPath, newName }) => {
    const outDir = settingsStore.getAll().outputDir || getDefaultOutputDir();
    if (!oldPath || !isPathInsideDir(oldPath, outDir) || !fs.existsSync(oldPath)) {
      return { ok: false, error: 'Invalid file path' };
    }
    const oldExt = path.extname(oldPath).slice(1) || 'webm';
    const baseName = String(newName || '').replace(/\.(mp4|webm|mkv)$/i, '');
    const safeName = sanitizeFilename(baseName, oldExt);
    const nextPath = path.join(path.dirname(oldPath), safeName);
    if (nextPath !== oldPath && fs.existsSync(nextPath)) {
      return { ok: false, error: 'A file with that name already exists' };
    }
    fs.renameSync(oldPath, nextPath);
    return { ok: true, name: safeName, path: nextPath };
  });

  ipcMain.handle('library:delete-file', async (_event, filePath) => {
    const outDir = settingsStore.getAll().outputDir || getDefaultOutputDir();
    if (!filePath || !isPathInsideDir(filePath, outDir) || !fs.existsSync(filePath)) {
      return { ok: false, error: 'Invalid file path' };
    }
    try {
      await shell.trashItem(filePath);
      return { ok: true };
    } catch {
      fs.unlinkSync(filePath);
      return { ok: true };
    }
  });

  // Fast lossless trim via FFmpeg when installed; falls back cleanly to built-in renderer trimmer
  ipcMain.handle('library:trim-fast', (_event, { filePath, startSec, endSec }) => {
    const outDir = settingsStore.getAll().outputDir || getDefaultOutputDir();
    if (!filePath || !isPathInsideDir(filePath, outDir) || !fs.existsSync(filePath)) {
      return { ok: false, error: 'Invalid file path' };
    }
    const start = Math.max(0, Number(startSec) || 0);
    const end = Math.max(start + 0.1, Number(endSec) || 0);
    const desiredName = buildTrimmedFilename(path.basename(filePath));
    const { fileName, filePath: outPath } = resolveUniqueFilePath(outDir, desiredName);

    return new Promise((resolve) => {
      execFile(
        'ffmpeg',
        [
          '-y',
          '-ss',
          start.toFixed(3),
          '-to',
          end.toFixed(3),
          '-i',
          filePath,
          '-c',
          'copy',
          '-avoid_negative_ts',
          'make_zero',
          outPath
        ],
        { windowsHide: true, timeout: 60_000 },
        (err) => {
          if (err) {
            try {
              if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
            } catch {
              // ignore
            }
            resolve({ ok: false, fallback: true });
            return;
          }
          resolve({ ok: true, filePath: outPath, fileName });
        }
      );
    });
  });

  // Window controls
  ipcMain.on('window:minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.minimize();
    }
  });

  ipcMain.on('window:restore', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  // Global OS cursor & mouse click tracking for Zoom Follow Mouse and Click Highlight Rings
  ipcMain.on('cursor:set-tracking', (_event, enabled) => {
    if (enabled) {
      startCursorTracking();
    } else {
      stopCursorTracking();
    }
  });

  ipcMain.on('cursor:set-click-tracking', (_event, enabled) => {
    if (enabled) {
      startClickTracking();
    } else {
      stopClickTracking();
    }
  });
}

// Single-instance lock on Windows
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    const defaultOutputDir = getDefaultOutputDir();
    ensureDir(defaultOutputDir);
    settingsStore = new SettingsStore(app.getPath('userData'), defaultOutputDir);

    setupDisplayMediaHandler();
    registerIpcHandlers();
    createWindow();
    createTray();
    registerHotkeys();
  });

  app.on('will-quit', () => {
    stopCursorTracking();
    stopClickTracking();
    globalShortcut.unregisterAll();
    for (const [, entry] of activeStreams) {
      try {
        entry.stream.end();
      } catch {
        // ignore
      }
    }
    activeStreams.clear();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
