/**
 * Shared pure utilities usable in both Node (main process / tests)
 * and Browser (renderer via window.StudioUtils).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.StudioUtils = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_SETTINGS = Object.freeze({
    language: 'km',
    resolution: '1080p',
    fps: 30,
    format: 'mp4',
    countdown: 3,
    includeSystemAudio: true,
    includeMic: true,
    micDeviceId: 'default',
    includeWebcam: false,
    webcamDeviceId: 'default',
    webcamPosition: 'bottom-right',
    webcamShape: 'rounded',
    webcamSize: 'medium',
    minimizeOnRecord: false,
    zoomFollowMouse: true,
    zoomPreset: 2,
    zoomSmoothness: 'smooth',
    cursorHighlight: true,
    cursorHalo: false,
    cursorHighlightColor: '#f59e0b',
    hotkeyStartStop: 'CommandOrControl+Shift+R',
    hotkeyPauseResume: 'CommandOrControl+Shift+P',
    hotkeyZoomToggle: 'CommandOrControl+Shift+Z',
    outputDir: ''
  });

  const RESOLUTION_MAP = Object.freeze({
    '720p': { width: 1280, height: 720 },
    '1080p': { width: 1920, height: 1080 },
    '1440p': { width: 2560, height: 1440 },
    native: null
  });

  /**
   * Formats elapsed milliseconds into HH:MM:SS.
   * @param {number} ms
   * @returns {string}
   */
  function formatDuration(ms) {
    const safeMs = Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0;
    const totalSeconds = Math.floor(safeMs / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return [hours, minutes, seconds]
      .map((v) => String(v).padStart(2, '0'))
      .join(':');
  }

  /**
   * Formats a byte count into human-readable size (KB, MB, GB).
   * @param {number} bytes
   * @returns {string}
   */
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    const val = bytes / Math.pow(1024, exp);
    return `${val >= 10 || exp === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[exp]}`;
  }

  /**
   * Builds a safe timestamped recording filename.
   * @param {string} extension - e.g. 'mp4' or 'webm'
   * @param {Date} [date]
   * @returns {string}
   */
  function buildRecordingFilename(extension, date = new Date()) {
    const ext = String(extension || 'webm').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'webm';
    const pad = (n) => String(n).padStart(2, '0');
    const y = date.getFullYear();
    const m = pad(date.getMonth() + 1);
    const d = pad(date.getDate());
    const hh = pad(date.getHours());
    const mm = pad(date.getMinutes());
    const ss = pad(date.getSeconds());
    return `ScreenRec_${y}-${m}-${d}_${hh}-${mm}-${ss}.${ext}`;
  }

  /**
   * Sanitizes a user-provided filename (without path traversal or invalid Windows characters).
   * @param {string} rawName
   * @param {string} fallbackExt
   * @returns {string}
   */
  function sanitizeFilename(rawName, fallbackExt = 'webm') {
    const cleaned = String(rawName || '')
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
      .replace(/\.+$/g, '')
      .trim();
    if (!cleaned) {
      return buildRecordingFilename(fallbackExt);
    }
    const hasExt = /\.(mp4|webm|mkv)$/i.test(cleaned);
    return hasExt ? cleaned : `${cleaned}.${fallbackExt.replace(/^\./, '')}`;
  }

  /**
   * Selects the best supported MediaRecorder MIME type & file extension.
   * @param {'mp4'|'webm'} preferredFormat
   * @param {(mime: string) => boolean} isTypeSupportedFn
   * @returns {{ mimeType: string, extension: string }}
   */
  function selectRecordingMimeType(preferredFormat, isTypeSupportedFn) {
    const check = typeof isTypeSupportedFn === 'function' ? isTypeSupportedFn : () => false;

    const mp4Candidates = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4;codecs=avc1,mp4a.40.2',
      'video/mp4;codecs=h264,aac',
      'video/mp4'
    ];

    const webmCandidates = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm;codecs=h264,opus',
      'video/webm'
    ];

    const orderedGroups =
      preferredFormat === 'webm'
        ? [
            { ext: 'webm', list: webmCandidates },
            { ext: 'mp4', list: mp4Candidates }
          ]
        : [
            { ext: 'mp4', list: mp4Candidates },
            { ext: 'webm', list: webmCandidates }
          ];

    for (const group of orderedGroups) {
      for (const mime of group.list) {
        if (check(mime)) {
          return { mimeType: mime, extension: group.ext };
        }
      }
    }

    return { mimeType: '', extension: preferredFormat === 'mp4' ? 'mp4' : 'webm' };
  }

  /**
   * Calculates target canvas dimensions preserving aspect ratio.
   * @param {number} sourceWidth
   * @param {number} sourceHeight
   * @param {'720p'|'1080p'|'1440p'|'native'} resolutionPreset
   * @returns {{ width: number, height: number }}
   */
  function computeTargetDimensions(sourceWidth, sourceHeight, resolutionPreset) {
    const sw = Math.max(16, Math.round(sourceWidth || 1920));
    const sh = Math.max(16, Math.round(sourceHeight || 1080));
    const preset = RESOLUTION_MAP[resolutionPreset];
    if (!preset) {
      return {
        width: sw % 2 === 0 ? sw : sw - 1,
        height: sh % 2 === 0 ? sh : sh - 1
      };
    }

    const scale = Math.min(preset.width / sw, preset.height / sh, 1);
    const width = Math.max(16, Math.floor((sw * scale) / 2) * 2);
    const height = Math.max(16, Math.floor((sh * scale) / 2) * 2);
    return { width, height };
  }

  /**
   * Computes Webcam Picture-in-Picture rectangle coordinates on the output canvas.
   * @param {number} canvasWidth
   * @param {number} canvasHeight
   * @param {'bottom-right'|'bottom-left'|'top-right'|'top-left'} position
   * @param {'small'|'medium'|'large'} size
   * @param {'circle'|'rounded'} shape
   * @returns {{ x: number, y: number, width: number, height: number, radius: number }}
   */
  function computePipRect(canvasWidth, canvasHeight, position, size, shape) {
    const ratioMap = { small: 0.16, medium: 0.22, large: 0.28 };
    const ratio = ratioMap[size] || ratioMap.medium;
    const margin = Math.round(Math.min(canvasWidth, canvasHeight) * 0.03);

    const width = Math.round(canvasWidth * ratio);
    const height = shape === 'circle' ? width : Math.round((width * 9) / 16);

    let x = canvasWidth - width - margin;
    let y = canvasHeight - height - margin;

    if (position === 'bottom-left') {
      x = margin;
      y = canvasHeight - height - margin;
    } else if (position === 'top-right') {
      x = canvasWidth - width - margin;
      y = margin;
    } else if (position === 'top-left') {
      x = margin;
      y = margin;
    }

    const radius = shape === 'circle' ? width / 2 : Math.round(Math.min(width, height) * 0.1);
    return { x, y, width, height, radius };
  }

  function clamp(value, min, max) {
    if (!Number.isFinite(value)) return min;
    return Math.min(Math.max(value, min), max);
  }

  /**
   * Computes the source crop rectangle for cursor-following zoom, clamped to screen bounds
   * so zoomed output never reveals empty margins outside the captured display.
   * @param {number} sourceWidth
   * @param {number} sourceHeight
   * @param {number} zoomLevel - 1.0 (no zoom) up to 4.0
   * @param {number} focusX - normalized [0..1] horizontal cursor focus
   * @param {number} focusY - normalized [0..1] vertical cursor focus
   * @returns {{ sx: number, sy: number, sw: number, sh: number }}
   */
  function computeZoomCropRect(sourceWidth, sourceHeight, zoomLevel, focusX, focusY) {
    const swFull = Math.max(1, Number(sourceWidth) || 1920);
    const shFull = Math.max(1, Number(sourceHeight) || 1080);
    const z = clamp(Number(zoomLevel) || 1, 1, 4);
    const fx = clamp(Number(focusX), 0, 1);
    const fy = clamp(Number(focusY), 0, 1);

    if (z <= 1.0005) {
      return { sx: 0, sy: 0, sw: swFull, sh: shFull };
    }

    const sw = swFull / z;
    const sh = shFull / z;
    const sx = clamp(fx * swFull - sw / 2, 0, swFull - sw);
    const sy = clamp(fy * shFull - sh / 2, 0, shFull - sh);
    return { sx, sy, sw, sh };
  }

  /**
   * Frame-rate-independent exponential smoothing step for zoom level and mouse focus.
   * @param {{ zoom: number, x: number, y: number }} current
   * @param {{ zoom: number, x: number, y: number }} target
   * @param {number} dtMs - elapsed milliseconds since last frame
   * @param {'snappy'|'smooth'|'cinematic'} [smoothness='smooth']
   * @returns {{ zoom: number, x: number, y: number }}
   */
  function stepZoomState(current, target, dtMs, smoothness = 'smooth') {
    const dt = clamp(Number(dtMs) || 16.67, 1, 250) / 1000;
    const speedMap = {
      snappy: { zoom: 14, pan: 18 },
      smooth: { zoom: 9, pan: 11 },
      cinematic: { zoom: 5.5, pan: 6.5 }
    };
    const speeds = speedMap[smoothness] || speedMap.smooth;

    const alphaZoom = 1 - Math.exp(-speeds.zoom * dt);
    const alphaPan = 1 - Math.exp(-speeds.pan * dt);

    const targetZoom = clamp(Number(target.zoom) || 1, 1, 4);
    const targetX = clamp(Number(target.x), 0, 1);
    const targetY = clamp(Number(target.y), 0, 1);

    let nextZoom = current.zoom + (targetZoom - current.zoom) * alphaZoom;
    if (Math.abs(targetZoom - nextZoom) < 0.001) nextZoom = targetZoom;

    let nextX = current.x + (targetX - current.x) * alphaPan;
    let nextY = current.y + (targetY - current.y) * alphaPan;
    if (Math.abs(targetX - nextX) < 0.0005) nextX = targetX;
    if (Math.abs(targetY - nextY) < 0.0005) nextY = targetY;

    return {
      zoom: clamp(nextZoom, 1, 4),
      x: clamp(nextX, 0, 1),
      y: clamp(nextY, 0, 1)
    };
  }

  /**
   * Maps a normalized [0..1] desktop cursor coordinate through the active zoom crop
   * onto the exact output canvas pixel coordinates.
   * @param {number} nx
   * @param {number} ny
   * @param {number} sourceWidth
   * @param {number} sourceHeight
   * @param {{ sx: number, sy: number, sw: number, sh: number }} crop
   * @param {{ dx: number, dy: number, dw: number, dh: number }} dest
   * @returns {{ x: number, y: number, visible: boolean }}
   */
  function mapNormalizedCursorToCanvas(nx, ny, sourceWidth, sourceHeight, crop, dest) {
    const srcX = clamp(Number(nx), 0, 1) * Math.max(1, sourceWidth);
    const srcY = clamp(Number(ny), 0, 1) * Math.max(1, sourceHeight);
    const relX = (srcX - crop.sx) / Math.max(1, crop.sw);
    const relY = (srcY - crop.sy) / Math.max(1, crop.sh);
    const x = dest.dx + relX * dest.dw;
    const y = dest.dy + relY * dest.dh;
    const visible = relX >= -0.05 && relX <= 1.05 && relY >= -0.05 && relY <= 1.05;
    return { x, y, visible };
  }

  /**
   * Formats seconds as MM:SS.d for video trimming readouts.
   * @param {number} seconds
   * @returns {string}
   */
  function formatPreciseTime(seconds) {
    const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    const totalTenths = Math.floor(safe * 10 + 1e-6);
    const tenths = totalTenths % 10;
    const totalSecs = Math.floor(totalTenths / 10);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
  }

  /**
   * Ensures a trim range stays within [0, duration] and enforces a minimum clip length.
   * @param {number} startSec
   * @param {number} endSec
   * @param {number} durationSec
   * @param {number} [minDurationSec=0.5]
   * @returns {{ start: number, end: number, duration: number }}
   */
  function clampTrimRange(startSec, endSec, durationSec, minDurationSec = 0.5) {
    const total = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
    if (total <= 0) {
      return { start: 0, end: 0, duration: 0 };
    }
    const minLen = Math.min(minDurationSec, total);
    let start = clamp(Number(startSec) || 0, 0, Math.max(0, total - minLen));
    let end = clamp(Number(endSec) || total, minLen, total);
    if (end - start < minLen) {
      end = Math.min(total, start + minLen);
      start = Math.max(0, end - minLen);
    }
    start = Math.round(start * 10) / 10;
    end = Math.round(end * 10) / 10;
    return {
      start,
      end,
      duration: Math.max(0, Math.round((end - start) * 10) / 10)
    };
  }

  /**
   * Builds a clean filename for a trimmed clip (e.g. Demo_trim.mp4).
   * @param {string} originalName
   * @param {string} [overrideExt]
   * @returns {string}
   */
  function buildTrimmedFilename(originalName, overrideExt) {
    const raw = String(originalName || 'Recording.mp4');
    const match = raw.match(/^(.*)\.(mp4|webm|mkv)$/i);
    const base = match ? match[1] : raw;
    const ext = (overrideExt || (match ? match[2] : 'webm')).replace(/^\./, '').toLowerCase();
    const cleanedBase = base.replace(/_trim(\d*)$/i, '');
    return sanitizeFilename(`${cleanedBase}_trim`, ext);
  }

  /**
   * Merges untrusted settings object with DEFAULT_SETTINGS safely.
   * @param {Record<string, unknown>} raw
   * @returns {Record<string, unknown>}
   */
  function normalizeSettings(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const validRes = ['720p', '1080p', '1440p', 'native'];
    const validFps = [24, 30, 60];
    const validFormat = ['mp4', 'webm'];
    const validCountdown = [0, 3, 5];
    const validPos = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];
    const validShape = ['rounded', 'circle'];
    const validSize = ['small', 'medium', 'large'];
    const validZoomPreset = [1.5, 2, 2.5, 3];
    const validZoomSmoothness = ['snappy', 'smooth', 'cinematic'];
    const validHighlightColors = ['#f59e0b', '#ef4444', '#10b981', '#38bdf8'];

    return {
      language: src.language === 'en' ? 'en' : 'km',
      resolution: validRes.includes(src.resolution) ? src.resolution : DEFAULT_SETTINGS.resolution,
      fps: validFps.includes(Number(src.fps)) ? Number(src.fps) : DEFAULT_SETTINGS.fps,
      format: validFormat.includes(src.format) ? src.format : DEFAULT_SETTINGS.format,
      countdown: validCountdown.includes(Number(src.countdown))
        ? Number(src.countdown)
        : DEFAULT_SETTINGS.countdown,
      includeSystemAudio:
        typeof src.includeSystemAudio === 'boolean'
          ? src.includeSystemAudio
          : DEFAULT_SETTINGS.includeSystemAudio,
      includeMic:
        typeof src.includeMic === 'boolean' ? src.includeMic : DEFAULT_SETTINGS.includeMic,
      micDeviceId:
        typeof src.micDeviceId === 'string' && src.micDeviceId
          ? src.micDeviceId
          : DEFAULT_SETTINGS.micDeviceId,
      includeWebcam:
        typeof src.includeWebcam === 'boolean' ? src.includeWebcam : DEFAULT_SETTINGS.includeWebcam,
      webcamDeviceId:
        typeof src.webcamDeviceId === 'string' && src.webcamDeviceId
          ? src.webcamDeviceId
          : DEFAULT_SETTINGS.webcamDeviceId,
      webcamPosition: validPos.includes(src.webcamPosition)
        ? src.webcamPosition
        : DEFAULT_SETTINGS.webcamPosition,
      webcamShape: validShape.includes(src.webcamShape)
        ? src.webcamShape
        : DEFAULT_SETTINGS.webcamShape,
      webcamSize: validSize.includes(src.webcamSize)
        ? src.webcamSize
        : DEFAULT_SETTINGS.webcamSize,
      minimizeOnRecord:
        typeof src.minimizeOnRecord === 'boolean'
          ? src.minimizeOnRecord
          : DEFAULT_SETTINGS.minimizeOnRecord,
      zoomFollowMouse:
        typeof src.zoomFollowMouse === 'boolean'
          ? src.zoomFollowMouse
          : DEFAULT_SETTINGS.zoomFollowMouse,
      zoomPreset: validZoomPreset.includes(Number(src.zoomPreset))
        ? Number(src.zoomPreset)
        : DEFAULT_SETTINGS.zoomPreset,
      zoomSmoothness: validZoomSmoothness.includes(src.zoomSmoothness)
        ? src.zoomSmoothness
        : DEFAULT_SETTINGS.zoomSmoothness,
      cursorHighlight:
        typeof src.cursorHighlight === 'boolean'
          ? src.cursorHighlight
          : DEFAULT_SETTINGS.cursorHighlight,
      cursorHalo:
        typeof src.cursorHalo === 'boolean' ? src.cursorHalo : DEFAULT_SETTINGS.cursorHalo,
      cursorHighlightColor: validHighlightColors.includes(src.cursorHighlightColor)
        ? src.cursorHighlightColor
        : DEFAULT_SETTINGS.cursorHighlightColor,
      hotkeyStartStop:
        typeof src.hotkeyStartStop === 'string' && src.hotkeyStartStop.trim()
          ? src.hotkeyStartStop.trim()
          : DEFAULT_SETTINGS.hotkeyStartStop,
      hotkeyPauseResume:
        typeof src.hotkeyPauseResume === 'string' && src.hotkeyPauseResume.trim()
          ? src.hotkeyPauseResume.trim()
          : DEFAULT_SETTINGS.hotkeyPauseResume,
      hotkeyZoomToggle:
        typeof src.hotkeyZoomToggle === 'string' && src.hotkeyZoomToggle.trim()
          ? src.hotkeyZoomToggle.trim()
          : DEFAULT_SETTINGS.hotkeyZoomToggle,
      outputDir: typeof src.outputDir === 'string' ? src.outputDir : DEFAULT_SETTINGS.outputDir
    };
  }

  return {
    DEFAULT_SETTINGS,
    RESOLUTION_MAP,
    clamp,
    formatDuration,
    formatPreciseTime,
    formatBytes,
    buildRecordingFilename,
    buildTrimmedFilename,
    sanitizeFilename,
    selectRecordingMimeType,
    computeTargetDimensions,
    computePipRect,
    computeZoomCropRect,
    stepZoomState,
    mapNormalizedCursorToCanvas,
    clampTrimRange,
    normalizeSettings
  };
});
