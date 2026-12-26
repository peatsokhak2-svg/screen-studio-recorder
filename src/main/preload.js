const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('studioAPI', {
  platform: process.platform,

  // Capture sources
  listSources: () => ipcRenderer.invoke('sources:list'),
  selectCaptureTarget: (options) => ipcRenderer.invoke('sources:select-target', options),

  // Settings
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  chooseOutputFolder: () => ipcRenderer.invoke('settings:choose-folder'),

  // Streaming file writer (keeps RAM usage low for long recordings)
  startRecordingFile: (options) => ipcRenderer.invoke('recording:start-file', options),
  writeRecordingChunk: (sessionId, buffer) =>
    ipcRenderer.invoke('recording:write-chunk', { sessionId, buffer }),
  finishRecordingFile: (sessionId) => ipcRenderer.invoke('recording:finish-file', sessionId),
  abortRecordingFile: (sessionId) => ipcRenderer.invoke('recording:abort-file', sessionId),
  notifyRecordingState: (state) => ipcRenderer.send('recording:state-changed', state),

  // Recordings library
  listRecordings: () => ipcRenderer.invoke('library:list'),
  openOutputFolder: () => ipcRenderer.invoke('library:open-folder'),
  revealFile: (filePath) => ipcRenderer.invoke('library:reveal-file', filePath),
  renameRecording: (oldPath, newName) =>
    ipcRenderer.invoke('library:rename-file', { oldPath, newName }),
  deleteRecording: (filePath) => ipcRenderer.invoke('library:delete-file', filePath),
  trimVideoFast: (options) => ipcRenderer.invoke('library:trim-fast', options),

  // Window controls
  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  restoreWindow: () => ipcRenderer.send('window:restore'),

  // Cursor & click tracking for Zoom Follow Mouse and Click Highlight Rings
  setCursorTracking: (enabled) => ipcRenderer.send('cursor:set-tracking', Boolean(enabled)),
  setClickTracking: (enabled) => ipcRenderer.send('cursor:set-click-tracking', Boolean(enabled)),
  onCursorMove: (callback) => {
    const handler = (_event, pos) => callback(pos);
    ipcRenderer.on('studio:cursor', handler);
    return () => ipcRenderer.removeListener('studio:cursor', handler);
  },
  onMouseClick: (callback) => {
    const handler = (_event, click) => callback(click);
    ipcRenderer.on('studio:click', handler);
    return () => ipcRenderer.removeListener('studio:click', handler);
  },

  // Main -> Renderer events (global hotkeys & tray commands)
  onCommand: (callback) => {
    const handler = (_event, command) => callback(command);
    ipcRenderer.on('studio:command', handler);
    return () => ipcRenderer.removeListener('studio:command', handler);
  }
});
