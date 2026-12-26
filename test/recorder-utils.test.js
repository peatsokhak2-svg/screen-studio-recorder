const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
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
} = require('../src/shared/utils');
const { TRANSLATIONS, getTranslation } = require('../src/renderer/i18n');
const { SettingsStore } = require('../src/main/store');

test('formatDuration formats milliseconds to HH:MM:SS cleanly', () => {
  assert.equal(formatDuration(0), '00:00:00');
  assert.equal(formatDuration(-500), '00:00:00');
  assert.equal(formatDuration(9000), '00:00:09');
  assert.equal(formatDuration(65000), '00:01:05');
  assert.equal(formatDuration(3661000), '01:01:01');
});

test('formatPreciseTime formats seconds with tenths for video trimming', () => {
  assert.equal(formatPreciseTime(0), '00:00.0');
  assert.equal(formatPreciseTime(12.45), '00:12.4');
  assert.equal(formatPreciseTime(75.8), '01:15.8');
});

test('formatBytes formats byte sizes accurately', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(15 * 1024 * 1024), '15 MB');
  assert.equal(formatBytes(2.5 * 1024 * 1024 * 1024), '2.5 GB');
});

test('buildRecordingFilename, buildTrimmedFilename, and sanitizeFilename enforce safe Windows names', () => {
  const fixedDate = new Date(2026, 11, 26, 9, 5, 3);
  assert.equal(buildRecordingFilename('mp4', fixedDate), 'ScreenRec_2026-12-26_09-05-03.mp4');
  assert.equal(buildTrimmedFilename('Demo.mp4'), 'Demo_trim.mp4');
  assert.equal(buildTrimmedFilename('Demo_trim.webm', 'mp4'), 'Demo_trim.mp4');
  assert.equal(sanitizeFilename('My:Demo*Video?.mp4', 'mp4'), 'MyDemoVideo?.mp4'.replace('?', ''));
  assert.equal(sanitizeFilename('Lesson 01', 'webm'), 'Lesson 01.webm');
  assert.equal(sanitizeFilename('..\\..\\evil/name', 'mp4'), '....evilname.mp4');
});

test('selectRecordingMimeType prefers requested format with graceful fallback', () => {
  const mp4Result = selectRecordingMimeType('mp4', (m) => m === 'video/mp4;codecs=avc1,mp4a.40.2');
  assert.deepEqual(mp4Result, {
    mimeType: 'video/mp4;codecs=avc1,mp4a.40.2',
    extension: 'mp4'
  });

  const fallbackResult = selectRecordingMimeType('mp4', (m) => m === 'video/webm;codecs=vp9,opus');
  assert.deepEqual(fallbackResult, {
    mimeType: 'video/webm;codecs=vp9,opus',
    extension: 'webm'
  });
});

test('computeTargetDimensions preserves aspect ratio and produces even dimensions', () => {
  assert.deepEqual(computeTargetDimensions(1920, 1080, '720p'), { width: 1280, height: 720 });
  assert.deepEqual(computeTargetDimensions(1920, 1080, '1080p'), { width: 1920, height: 1080 });
  assert.deepEqual(computeTargetDimensions(1366, 768, '1440p'), { width: 1366, height: 768 });
  assert.deepEqual(computeTargetDimensions(1921, 1081, 'native'), { width: 1920, height: 1080 });
});

test('computePipRect calculates valid corners, shapes, and sizes', () => {
  const br = computePipRect(1920, 1080, 'bottom-right', 'medium', 'rounded');
  const tl = computePipRect(1920, 1080, 'top-left', 'small', 'circle');

  assert.ok(br.x > 1000 && br.y > 600);
  assert.ok(br.width > br.height);
  assert.equal(tl.width, tl.height);
  assert.equal(tl.radius, tl.width / 2);
  assert.ok(tl.x < 100 && tl.y < 100);
});

test('computeZoomCropRect centers on mouse and clamps safely to screen edges', () => {
  assert.deepEqual(computeZoomCropRect(1920, 1080, 1, 0.2, 0.8), {
    sx: 0,
    sy: 0,
    sw: 1920,
    sh: 1080
  });
  assert.deepEqual(computeZoomCropRect(1920, 1080, 2, 0.5, 0.5), {
    sx: 480,
    sy: 270,
    sw: 960,
    sh: 540
  });
  assert.deepEqual(computeZoomCropRect(1920, 1080, 2, 0, 0), {
    sx: 0,
    sy: 0,
    sw: 960,
    sh: 540
  });
  assert.deepEqual(computeZoomCropRect(1920, 1080, 2, 1, 1), {
    sx: 960,
    sy: 540,
    sw: 960,
    sh: 540
  });
});

test('mapNormalizedCursorToCanvas maps cursor accurately at 1x and while zoomed in', () => {
  const fullCrop = computeZoomCropRect(1920, 1080, 1, 0.5, 0.5);
  const dest = { dx: 0, dy: 0, dw: 1280, dh: 720 };
  const p1 = mapNormalizedCursorToCanvas(0.25, 0.5, 1920, 1080, fullCrop, dest);
  assert.equal(p1.x, 320);
  assert.equal(p1.y, 360);
  assert.equal(p1.visible, true);

  // At 2x zoom centered on (0.5, 0.5), cursor at (0.5, 0.5) still maps to exact canvas center
  const zoomedCrop = computeZoomCropRect(1920, 1080, 2, 0.5, 0.5);
  const p2 = mapNormalizedCursorToCanvas(0.5, 0.5, 1920, 1080, zoomedCrop, dest);
  assert.equal(p2.x, 640);
  assert.equal(p2.y, 360);
  assert.equal(p2.visible, true);
});

test('clampTrimRange keeps start/end within video duration with minimum length', () => {
  assert.deepEqual(clampTrimRange(2, 8.5, 15, 0.5), { start: 2, end: 8.5, duration: 6.5 });
  assert.deepEqual(clampTrimRange(9.9, 10, 10, 0.5), { start: 9.5, end: 10, duration: 0.5 });
  assert.deepEqual(clampTrimRange(-3, 50, 12, 0.5), { start: 0, end: 12, duration: 12 });
});

test('stepZoomState smoothly interpolates zoom and mouse focus over time', () => {
  let state = { zoom: 1, x: 0.5, y: 0.5 };
  const target = { zoom: 2.5, x: 0.85, y: 0.2 };

  const afterOneFrame = stepZoomState(state, target, 16.67, 'smooth');
  assert.ok(afterOneFrame.zoom > 1 && afterOneFrame.zoom < 2.5);
  assert.ok(afterOneFrame.x > 0.5 && afterOneFrame.x < 0.85);
  assert.ok(afterOneFrame.y < 0.5 && afterOneFrame.y > 0.2);

  for (let i = 0; i < 90; i++) {
    state = stepZoomState(state, target, 16.67, 'smooth');
  }
  assert.equal(state.zoom, 2.5);
  assert.equal(state.x, 0.85);
  assert.equal(state.y, 0.2);
});

test('normalizeSettings rejects invalid values and preserves valid overrides', () => {
  const s = normalizeSettings({
    language: 'en',
    fps: 60,
    resolution: '4K_INVALID',
    format: 'avi',
    countdown: 5,
    includeWebcam: true,
    zoomFollowMouse: false,
    zoomPreset: 2.5,
    zoomSmoothness: 'cinematic',
    cursorHighlight: true,
    cursorHalo: true,
    cursorHighlightColor: '#10b981'
  });
  assert.equal(s.language, 'en');
  assert.equal(s.fps, 60);
  assert.equal(s.resolution, '1080p');
  assert.equal(s.format, 'mp4');
  assert.equal(s.countdown, 5);
  assert.equal(s.includeWebcam, true);
  assert.equal(s.zoomFollowMouse, false);
  assert.equal(s.zoomPreset, 2.5);
  assert.equal(s.zoomSmoothness, 'cinematic');
  assert.equal(s.cursorHighlight, true);
  assert.equal(s.cursorHalo, true);
  assert.equal(s.cursorHighlightColor, '#10b981');
});

test('Khmer and English translation dictionaries have full key parity', () => {
  const kmKeys = Object.keys(TRANSLATIONS.km).sort();
  const enKeys = Object.keys(TRANSLATIONS.en).sort();
  assert.deepEqual(kmKeys, enKeys);
  assert.ok(getTranslation('km', 'btnRecord').length > 0);
  assert.equal(getTranslation('en', 'btnRecord'), 'Start Recording');
});

test('SettingsStore persists and reloads settings from disk', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-studio-test-'));
  try {
    const defaultOut = path.join(tmpDir, 'Videos');
    const store1 = new SettingsStore(tmpDir, defaultOut);
    assert.equal(store1.getAll().outputDir, defaultOut);

    store1.update({ language: 'en', fps: 60, includeWebcam: true, zoomPreset: 3, cursorHalo: true });

    const store2 = new SettingsStore(tmpDir, defaultOut);
    assert.equal(store2.getAll().language, 'en');
    assert.equal(store2.getAll().fps, 60);
    assert.equal(store2.getAll().includeWebcam, true);
    assert.equal(store2.getAll().zoomPreset, 3);
    assert.equal(store2.getAll().cursorHalo, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
