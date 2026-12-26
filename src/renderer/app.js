/**
 * Screen Studio UI Controller
 */
(function (root) {
  'use strict';

  const {
    DEFAULT_SETTINGS,
    formatDuration,
    formatPreciseTime,
    formatBytes,
    clampTrimRange
  } = root.StudioUtils;
  const { getTranslation } = root.StudioI18n;

  const $ = (id) => document.getElementById(id);

  let settings = { ...DEFAULT_SETTINGS };
  let availableSources = [];
  let activeSourceTab = 'screen';
  let selectedSource = null;
  let recordings = [];
  let pendingDeleteFile = null;
  let pendingRenameFile = null;
  let activePlayerFile = null;
  let toastTimeout = null;
  let countdownCancelled = false;

  // Built-in short video trimmer state
  let trimTotalDuration = 0;
  let trimStart = 0;
  let trimEnd = 0;
  let isPreviewingTrim = false;
  let isTrimming = false;

  const engine = new root.ScreenRecorderEngine({
    previewCanvas: $('previewCanvas'),
    onAudioLevels: ({ system, mic }) => {
      $('vuSystem').style.width = `${Math.round(system * 100)}%`;
      $('vuMic').style.width = `${Math.round(mic * 100)}%`;
    },
    onStateChange: (state) => updateUiForState(state),
    onTick: ({ elapsedMs, bytesWritten }) => {
      $('timerValue').textContent = formatDuration(elapsedMs);
      if (bytesWritten > 0) {
        $('sizeValue').hidden = false;
        $('sizeValue').textContent = formatBytes(bytesWritten);
      }
    },
    onZoomChange: (zoom) => updateZoomReadout(zoom),
    onError: (kind) => {
      if (kind === 'mic') showToast(t('toastErrorMic'));
      if (kind === 'webcam') {
        settings.includeWebcam = false;
        $('toggleWebcam').checked = false;
        $('webcamOptions').hidden = true;
        saveSettingsPatch({ includeWebcam: false });
        showToast(t('toastErrorWebcam'));
      }
    }
  });

  function updateZoomReadout(zoom) {
    const z = Number(zoom) || 1;
    const label = `${z.toFixed(1)}×`;
    const isZoomed = z > 1.04;
    $('zoomReadout').textContent = label;
    $('zoomReadout').classList.toggle('active', isZoomed);
    $('sliderZoom').value = String(z);
    $('hudZoom').textContent = label;
    $('hudZoom').hidden = !isZoomed;
  }

  function t(key) {
    return getTranslation(settings.language || 'km', key);
  }

  function applyTranslations() {
    document.documentElement.lang = settings.language || 'km';

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key) el.textContent = t(key);
    });

    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      const key = el.getAttribute('data-i18n-title');
      if (key) el.title = t(key);
    });

    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const key = el.getAttribute('data-i18n-placeholder');
      if (key) el.placeholder = t(key);
    });

    document.querySelectorAll('[data-lang-option]').forEach((pill) => {
      pill.classList.toggle('active', pill.getAttribute('data-lang-option') === settings.language);
    });

    updateSourceLabels();
    updateUiForState(engine.state);
    renderLibrary();
  }

  function showToast(message, durationMs = 3600) {
    const toast = $('toast');
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      toast.hidden = true;
    }, durationMs);
  }

  async function saveSettingsPatch(patch) {
    settings = { ...settings, ...patch };
    engine.setSettings(settings);
    updateHudSpec();
    updateHotkeyBadges();
    if (root.studioAPI) {
      settings = await root.studioAPI.updateSettings(patch);
    } else {
      try {
        localStorage.setItem('screen-studio-settings', JSON.stringify(settings));
      } catch {
        // ignore
      }
    }
  }

  function formatHotkeyDisplay(accel) {
    return String(accel || '')
      .replace(/CommandOrControl/gi, 'Ctrl')
      .replace(/CmdOrCtrl/gi, 'Ctrl');
  }

  function updateHotkeyBadges() {
    $('kbdStartStop').textContent = formatHotkeyDisplay(settings.hotkeyStartStop);
    $('kbdPauseResume').textContent = formatHotkeyDisplay(settings.hotkeyPauseResume);
    $('kbdZoomToggle').textContent = formatHotkeyDisplay(settings.hotkeyZoomToggle);
  }

  function updateHudSpec() {
    const resLabel = settings.resolution === 'native' ? t('resNative') : settings.resolution;
    $('hudSpec').textContent = `${resLabel} · ${settings.fps} FPS · ${(settings.format || 'mp4').toUpperCase()}`;
  }

  function updateSourceLabels() {
    const chip = $('selectedSourceLabel');
    const btnText = $('btnChooseSourceText');
    if (selectedSource) {
      chip.textContent = selectedSource.name;
      chip.classList.add('active');
      btnText.textContent = t('btnChangeSource');
      $('hudSourceName').textContent = selectedSource.name;
    } else {
      chip.textContent = t('statusNoSource');
      chip.classList.remove('active');
      btnText.textContent = t('btnChooseSource');
    }
  }

  function updateUiForState(state) {
    const indicator = $('statusIndicator');
    const statusText = $('statusText');
    const recBtn = $('btnRecordToggle');
    const recBtnText = $('btnRecordText');
    const pauseBtn = $('btnPauseResume');
    const pauseBtnText = $('btnPauseResumeText');
    const hudBadge = $('hudStateBadge');
    const hudStateText = $('hudStateText');

    const isRecording = state === 'recording';
    const isPaused = state === 'paused';
    const isActive = isRecording || isPaused;
    const isBusy = isActive || state === 'countdown' || state === 'saving';

    // Disable structural settings while actively recording
    $('selectResolution').disabled = isBusy;
    $('selectFps').disabled = isBusy;
    $('selectFormat').disabled = isBusy;
    $('btnChooseSource').disabled = isBusy;

    recBtn.disabled = (!selectedSource && !isActive) || state === 'saving';
    recBtn.classList.toggle('recording', isActive);

    if (state === 'countdown') {
      indicator.dataset.state = 'recording';
      statusText.textContent = t('statusCountdown');
      recBtnText.textContent = t('btnCancel');
      pauseBtn.hidden = true;
    } else if (isRecording) {
      indicator.dataset.state = 'recording';
      statusText.textContent = t('statusRecording');
      recBtnText.textContent = t('btnStop');
      pauseBtn.hidden = false;
      $('iconPause').hidden = false;
      $('iconResume').hidden = true;
      pauseBtnText.textContent = t('btnPause');
      hudBadge.dataset.state = 'recording';
      hudStateText.textContent = 'REC';
    } else if (isPaused) {
      indicator.dataset.state = 'paused';
      statusText.textContent = t('statusPaused');
      recBtnText.textContent = t('btnStop');
      pauseBtn.hidden = false;
      $('iconPause').hidden = true;
      $('iconResume').hidden = false;
      pauseBtnText.textContent = t('btnResume');
      hudBadge.dataset.state = 'paused';
      hudStateText.textContent = 'PAUSED';
    } else if (state === 'saving') {
      indicator.dataset.state = 'paused';
      statusText.textContent = t('statusSaving');
      pauseBtn.hidden = true;
    } else {
      indicator.dataset.state = selectedSource ? 'ready' : 'idle';
      statusText.textContent = selectedSource ? t('statusReady') : t('statusNoSource');
      recBtnText.textContent = t('btnRecord');
      pauseBtn.hidden = true;
      $('timerValue').textContent = '00:00:00';
      $('sizeValue').hidden = true;
      hudBadge.dataset.state = 'ready';
      hudStateText.textContent = 'LIVE';
    }
  }

  function applySettingsToControls() {
    $('toggleSystemAudio').checked = Boolean(settings.includeSystemAudio);
    $('toggleMic').checked = Boolean(settings.includeMic);
    $('micDeviceRow').hidden = !settings.includeMic;
    $('toggleWebcam').checked = Boolean(settings.includeWebcam);
    $('webcamOptions').hidden = !settings.includeWebcam;

    $('selectResolution').value = settings.resolution || '1080p';
    $('selectFps').value = String(settings.fps || 30);
    $('selectFormat').value = settings.format || 'mp4';
    $('selectCountdown').value = String(settings.countdown ?? 3);

    $('toggleZoomFollow').checked = settings.zoomFollowMouse !== false;
    $('selectZoomSmoothness').value = settings.zoomSmoothness || 'smooth';
    document.querySelectorAll('[data-zoom-preset]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.zoomPreset) === Number(settings.zoomPreset || 2));
    });

    $('toggleClickHighlight').checked = settings.cursorHighlight !== false;
    $('toggleCursorHalo').checked = Boolean(settings.cursorHalo);
    document.querySelectorAll('[data-highlight-color]').forEach((btn) => {
      btn.classList.toggle(
        'active',
        btn.dataset.highlightColor === (settings.cursorHighlightColor || '#f59e0b')
      );
    });

    document.querySelectorAll('[data-pip-pos]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.pipPos === settings.webcamPosition);
    });
    document.querySelectorAll('[data-pip-shape]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.pipShape === settings.webcamShape);
    });
    document.querySelectorAll('[data-pip-size]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.pipSize === settings.webcamSize);
    });

    updateHudSpec();
    updateHotkeyBadges();
  }

  async function populateMediaDevices() {
    const micSelect = $('selectMicDevice');
    const camSelect = $('selectWebcamDevice');
    micSelect.innerHTML = '';
    camSelect.innerHTML = '';

    const defaultMicOpt = document.createElement('option');
    defaultMicOpt.value = 'default';
    defaultMicOpt.textContent = t('defaultDevice');
    micSelect.appendChild(defaultMicOpt);

    const defaultCamOpt = document.createElement('option');
    defaultCamOpt.value = 'default';
    defaultCamOpt.textContent = t('defaultDevice');
    camSelect.appendChild(defaultCamOpt);

    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;

    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      let micIdx = 1;
      let camIdx = 1;
      for (const dev of devices) {
        if (!dev.deviceId || dev.deviceId === 'default' || dev.deviceId === 'communications') {
          continue;
        }
        if (dev.kind === 'audioinput') {
          const opt = document.createElement('option');
          opt.value = dev.deviceId;
          opt.textContent = dev.label || `Microphone ${micIdx++}`;
          micSelect.appendChild(opt);
        } else if (dev.kind === 'videoinput') {
          const opt = document.createElement('option');
          opt.value = dev.deviceId;
          opt.textContent = dev.label || `Camera ${camIdx++}`;
          camSelect.appendChild(opt);
        }
      }
      if (settings.micDeviceId) micSelect.value = settings.micDeviceId;
      if (settings.webcamDeviceId) camSelect.value = settings.webcamDeviceId;
    } catch {
      // Ignore device enumeration errors if permissions not granted yet
    }
  }

  // Mock sources for non-Electron browser preview mode
  function getDemoSources() {
    const makeThumb = (label, accent) => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270" viewBox="0 0 480 270">
        <rect width="480" height="270" fill="#13171e"/>
        <rect x="28" y="24" width="424" height="202" rx="10" fill="#1e242f"/>
        <rect x="28" y="24" width="424" height="26" rx="10" fill="#2a3240"/>
        <circle cx="48" cy="37" r="4" fill="#ef4444"/>
        <circle cx="62" cy="37" r="4" fill="#f59e0b"/>
        <circle cx="76" cy="37" r="4" fill="#10b981"/>
        <rect x="110" y="128" width="260" height="12" rx="6" fill="${accent}"/>
        <text x="240" y="108" fill="#e5e7eb" font-family="sans-serif" font-size="16" font-weight="600" text-anchor="middle">${label}</text>
      </svg>`;
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    };
    return [
      { id: 'screen:0:0', name: 'Entire Screen — Display 1', type: 'screen', thumbnail: makeThumb('Display 1 (1920x1080)', '#10b981'), appIcon: null },
      { id: 'window:101:0', name: 'Visual Studio Code', type: 'window', thumbnail: makeThumb('Visual Studio Code', '#3b82f6'), appIcon: null },
      { id: 'window:102:0', name: 'Google Chrome', type: 'window', thumbnail: makeThumb('Google Chrome', '#f59e0b'), appIcon: null }
    ];
  }

  async function loadSources() {
    if (root.studioAPI) {
      availableSources = await root.studioAPI.listSources();
    } else {
      availableSources = getDemoSources();
    }
    renderSourceGrid();
  }

  function renderSourceGrid() {
    const grid = $('sourceGrid');
    grid.innerHTML = '';

    const filtered = availableSources.filter((s) => s.type === activeSourceTab);
    if (!filtered.length) {
      const empty = document.createElement('p');
      empty.className = 'dialog-desc';
      empty.textContent = t('noSourcesFound');
      grid.appendChild(empty);
      return;
    }

    for (const src of filtered) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'source-card';
      if (selectedSource && selectedSource.id === src.id) {
        card.classList.add('selected');
      }

      const img = document.createElement('img');
      img.className = 'source-thumb';
      img.src = src.thumbnail;
      img.alt = src.name;
      card.appendChild(img);

      const label = document.createElement('div');
      label.className = 'source-card-label';
      if (src.appIcon) {
        const icon = document.createElement('img');
        icon.className = 'source-app-icon';
        icon.src = src.appIcon;
        icon.alt = '';
        label.appendChild(icon);
      }
      const nameSpan = document.createElement('span');
      nameSpan.textContent = src.name;
      label.appendChild(nameSpan);
      card.appendChild(label);

      card.addEventListener('click', async () => {
        $('sourceDialog').close();
        await selectAndPreviewSource(src);
      });

      grid.appendChild(card);
    }
  }

  async function selectAndPreviewSource(source) {
    try {
      await engine.attachSource(source, settings);
      selectedSource = source;
      $('stageEmpty').hidden = true;
      $('monitorHud').hidden = false;
      updateSourceLabels();
      updateHudSpec();
      updateUiForState(engine.state);
      await populateMediaDevices();
    } catch (err) {
      console.error('Source attach error:', err);
      showToast(t('toastErrorCapture'));
    }
  }

  async function runCountdown(seconds) {
    if (!seconds || seconds <= 0) return true;
    countdownCancelled = false;
    engine._setState('countdown');
    const overlay = $('countdownOverlay');
    const numEl = $('countdownNumber');
    overlay.hidden = false;

    for (let s = seconds; s >= 1; s--) {
      if (countdownCancelled) {
        overlay.hidden = true;
        engine._setState('idle');
        return false;
      }
      numEl.textContent = String(s);
      await new Promise((r) => setTimeout(r, 1000));
    }

    overlay.hidden = true;
    if (countdownCancelled) {
      engine._setState('idle');
      return false;
    }
    return true;
  }

  async function handleToggleRecord() {
    if (engine.state === 'countdown') {
      countdownCancelled = true;
      return;
    }

    if (engine.state === 'recording' || engine.state === 'paused') {
      const result = await engine.stopRecording();
      if (result && result.ok) {
        showToast(`${t('toastSaved')} ${result.fileName}`);
        await refreshLibrary();
      }
      return;
    }

    if (!selectedSource) {
      await openSourcePicker();
      return;
    }

    const proceed = await runCountdown(Number(settings.countdown) || 0);
    if (!proceed) return;

    try {
      await engine.startRecording();
    } catch (err) {
      console.error('Start recording error:', err);
      engine._setState('idle');
      showToast(t('toastErrorCapture'));
    }
  }

  function handleTogglePause() {
    if (engine.state === 'recording') {
      engine.pauseRecording();
    } else if (engine.state === 'paused') {
      engine.resumeRecording();
    }
  }

  async function openSourcePicker() {
    await loadSources();
    $('sourceDialog').showModal();
  }

  function switchView(view) {
    const isStudio = view === 'studio';
    $('studioView').hidden = !isStudio;
    $('libraryView').hidden = isStudio;
    $('tabStudio').classList.toggle('active', isStudio);
    $('tabStudio').setAttribute('aria-pressed', String(isStudio));
    $('tabLibrary').classList.toggle('active', !isStudio);
    $('tabLibrary').setAttribute('aria-pressed', String(!isStudio));
    if (!isStudio) {
      refreshLibrary();
    }
  }

  async function refreshLibrary() {
    if (root.studioAPI) {
      recordings = await root.studioAPI.listRecordings();
    }
    const badge = $('libraryCountBadge');
    badge.textContent = String(recordings.length);
    badge.hidden = recordings.length === 0;
    renderLibrary();
  }

  function renderLibrary() {
    const grid = $('libraryGrid');
    const empty = $('libraryEmpty');
    grid.innerHTML = '';

    if (!recordings.length) {
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    const locale = settings.language === 'km' ? 'km-KH' : 'en-US';
    const dateFmt = new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short'
    });

    for (const file of recordings) {
      const item = document.createElement('article');
      item.className = 'recording-item';

      const head = document.createElement('div');
      head.className = 'recording-head';

      const title = document.createElement('h3');
      title.className = 'recording-name';
      title.textContent = file.name;

      const pill = document.createElement('span');
      pill.className = 'format-pill';
      pill.textContent = file.ext || 'video';

      head.append(title, pill);

      const meta = document.createElement('div');
      meta.className = 'recording-meta';
      const sizeSpan = document.createElement('span');
      sizeSpan.textContent = formatBytes(file.size);
      const dateSpan = document.createElement('span');
      dateSpan.textContent = dateFmt.format(new Date(file.createdAt));
      meta.append(sizeSpan, dateSpan);

      const actions = document.createElement('div');
      actions.className = 'recording-actions';

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'btn btn-primary btn-sm btn-play';
      playBtn.textContent = t('btnPlay');
      playBtn.addEventListener('click', () => openPlayer(file));

      const trimBtn = document.createElement('button');
      trimBtn.type = 'button';
      trimBtn.className = 'btn btn-secondary btn-sm';
      trimBtn.textContent = t('btnTrim');
      trimBtn.addEventListener('click', () => openPlayer(file, true));

      const revealBtn = document.createElement('button');
      revealBtn.type = 'button';
      revealBtn.className = 'icon-btn';
      revealBtn.title = t('btnReveal');
      revealBtn.setAttribute('aria-label', t('btnReveal'));
      revealBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></svg>';
      revealBtn.addEventListener('click', () => {
        if (root.studioAPI) root.studioAPI.revealFile(file.path);
      });

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'icon-btn';
      renameBtn.title = t('btnRename');
      renameBtn.setAttribute('aria-label', t('btnRename'));
      renameBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
      renameBtn.addEventListener('click', () => openRenameDialog(file));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-btn';
      delBtn.title = t('btnDelete');
      delBtn.setAttribute('aria-label', t('btnDelete'));
      delBtn.innerHTML =
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>';
      delBtn.addEventListener('click', () => openDeleteDialog(file));

      actions.append(playBtn, trimBtn, revealBtn, renameBtn, delBtn);
      item.append(head, meta, actions);
      grid.appendChild(item);
    }
  }

  function updateTrimUi() {
    const clamped = clampTrimRange(trimStart, trimEnd, trimTotalDuration, 0.5);
    trimStart = clamped.start;
    trimEnd = clamped.end;

    $('sliderTrimStart').max = String(trimTotalDuration || 10);
    $('sliderTrimEnd').max = String(trimTotalDuration || 10);
    $('sliderTrimStart').value = String(trimStart);
    $('sliderTrimEnd').value = String(trimEnd);

    $('trimStartText').textContent = formatPreciseTime(trimStart);
    $('trimEndText').textContent = formatPreciseTime(trimEnd);
    $('trimDurationText').textContent = formatPreciseTime(clamped.duration);

    const total = Math.max(0.1, trimTotalDuration);
    const leftPct = (trimStart / total) * 100;
    const widthPct = Math.max(1, ((trimEnd - trimStart) / total) * 100);
    $('trimSelectionFill').style.left = `${leftPct}%`;
    $('trimSelectionFill').style.width = `${widthPct}%`;

    const disabled = isTrimming || trimTotalDuration <= 0.2;
    $('btnPreviewTrim').disabled = disabled;
    $('btnSaveTrim').disabled = disabled;
  }

  async function handleSaveTrim() {
    if (!activePlayerFile || isTrimming || trimTotalDuration <= 0.2) return;
    isTrimming = true;
    isPreviewingTrim = false;
    $('playerVideo').pause();
    $('trimProgressWrap').hidden = false;
    $('trimProgressBar').style.width = '8%';
    updateTrimUi();

    try {
      const res = await root.StudioTrimmer.trimVideoClip({
        file: activePlayerFile,
        startSec: trimStart,
        endSec: trimEnd,
        onProgress: (ratio) => {
          $('trimProgressBar').style.width = `${Math.round(ratio * 100)}%`;
        }
      });
      if (res && res.ok) {
        showToast(`${t('toastTrimSaved')} ${res.fileName}`);
        await refreshLibrary();
        $('playerDialog').close();
      } else {
        showToast(t('toastTrimError'));
      }
    } catch (err) {
      console.error('Trim failed:', err);
      showToast(t('toastTrimError'));
    } finally {
      isTrimming = false;
      $('trimProgressWrap').hidden = true;
      $('trimProgressBar').style.width = '0%';
      updateTrimUi();
    }
  }

  function openPlayer(file, focusTrim = false) {
    activePlayerFile = file;
    isPreviewingTrim = false;
    trimTotalDuration = 0;
    trimStart = 0;
    trimEnd = 0;
    $('trimProgressWrap').hidden = true;
    $('playerDialogTitle').textContent = file.name;

    const video = $('playerVideo');
    video.src = file.fileUrl;
    updateTrimUi();
    $('playerDialog').showModal();
    if (!focusTrim) {
      video.play().catch(() => {});
    }
  }

  function openRenameDialog(file) {
    pendingRenameFile = file;
    $('inputRename').value = file.name.replace(/\.[^.]+$/, '');
    $('renameDialog').showModal();
  }

  function openDeleteDialog(file) {
    pendingDeleteFile = file;
    $('deleteFileName').textContent = file.name;
    $('deleteDialog').showModal();
  }

  function openSettingsDialog() {
    $('inputOutputDir').value = settings.outputDir || '';
    $('checkMinimizeOnRecord').checked = Boolean(settings.minimizeOnRecord);
    $('inputHotkeyStartStop').value = settings.hotkeyStartStop || 'CommandOrControl+Shift+R';
    $('inputHotkeyPauseResume').value = settings.hotkeyPauseResume || 'CommandOrControl+Shift+P';
    $('inputHotkeyZoomToggle').value = settings.hotkeyZoomToggle || 'CommandOrControl+Shift+Z';
    $('settingsDialog').showModal();
  }

  // Fallback light-dismiss for runtimes without native <dialog closedby="any">
  function setupDialogFallbacks() {
    if ('closedBy' in HTMLDialogElement.prototype) return;
    const isOutside = (e, dlg) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    document.querySelectorAll('dialog[closedby="any"]').forEach((dlg) => {
      let pressedOutside = false;
      dlg.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e, dlg);
      });
      dlg.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e, dlg)) dlg.close();
      });
    });
  }

  function bindEvents() {
    // View tabs
    $('tabStudio').addEventListener('click', () => switchView('studio'));
    $('tabLibrary').addEventListener('click', () => switchView('library'));

    // Language switch
    $('btnLangToggle').addEventListener('click', async () => {
      const nextLang = settings.language === 'km' ? 'en' : 'km';
      await saveSettingsPatch({ language: nextLang });
      applyTranslations();
    });

    // Folder & settings buttons
    const openFolder = () => root.studioAPI && root.studioAPI.openOutputFolder();
    $('btnTopOpenFolder').addEventListener('click', openFolder);
    $('btnLibraryOpenFolder').addEventListener('click', openFolder);
    $('btnOpenSettings').addEventListener('click', openSettingsDialog);
    $('btnRefreshLibrary').addEventListener('click', refreshLibrary);

    // Source picker buttons & tabs
    $('btnStageChooseSource').addEventListener('click', openSourcePicker);
    $('btnChooseSource').addEventListener('click', openSourcePicker);
    $('btnRefreshSources').addEventListener('click', loadSources);
    document.querySelectorAll('.source-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        activeSourceTab = tab.dataset.sourceTab;
        document.querySelectorAll('.source-tab').forEach((el) => {
          const active = el.dataset.sourceTab === activeSourceTab;
          el.classList.toggle('active', active);
          el.setAttribute('aria-selected', String(active));
        });
        renderSourceGrid();
      });
    });

    // Audio toggles & device selection
    $('toggleSystemAudio').addEventListener('change', async (e) => {
      await saveSettingsPatch({ includeSystemAudio: e.target.checked });
      if (selectedSource && engine.state === 'idle') {
        await selectAndPreviewSource(selectedSource);
      } else {
        await engine.syncAudioDevices(settings);
      }
    });

    $('toggleMic').addEventListener('change', async (e) => {
      const enabled = e.target.checked;
      $('micDeviceRow').hidden = !enabled;
      await saveSettingsPatch({ includeMic: enabled });
      await engine.syncAudioDevices(settings);
      if (enabled) await populateMediaDevices();
    });

    $('selectMicDevice').addEventListener('change', async (e) => {
      await saveSettingsPatch({ micDeviceId: e.target.value });
      await engine.syncAudioDevices(settings);
    });

    // Webcam toggle & PiP controls
    $('toggleWebcam').addEventListener('change', async (e) => {
      const enabled = e.target.checked;
      $('webcamOptions').hidden = !enabled;
      await saveSettingsPatch({ includeWebcam: enabled });
      await engine.syncWebcam(settings);
      if (enabled) await populateMediaDevices();
    });

    $('selectWebcamDevice').addEventListener('change', async (e) => {
      await saveSettingsPatch({ webcamDeviceId: e.target.value });
      await engine.syncWebcam(settings);
    });

    document.querySelectorAll('[data-pip-pos]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await saveSettingsPatch({ webcamPosition: btn.dataset.pipPos });
        applySettingsToControls();
      });
    });

    document.querySelectorAll('[data-pip-shape]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await saveSettingsPatch({ webcamShape: btn.dataset.pipShape });
        applySettingsToControls();
      });
    });

    document.querySelectorAll('[data-pip-size]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await saveSettingsPatch({ webcamSize: btn.dataset.pipSize });
        applySettingsToControls();
      });
    });

    // Mouse Zoom controls
    $('btnZoomIn').addEventListener('click', () => engine.zoomIn(0.5));
    $('btnZoomOut').addEventListener('click', () => engine.zoomOut(0.5));
    $('btnZoomReset').addEventListener('click', () => engine.resetZoom());
    $('sliderZoom').addEventListener('input', (e) => {
      engine.setZoomLevel(Number(e.target.value));
    });

    $('toggleZoomFollow').addEventListener('change', (e) =>
      saveSettingsPatch({ zoomFollowMouse: e.target.checked })
    );
    $('selectZoomSmoothness').addEventListener('change', (e) =>
      saveSettingsPatch({ zoomSmoothness: e.target.value })
    );
    document.querySelectorAll('[data-zoom-preset]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const preset = Number(btn.dataset.zoomPreset);
        await saveSettingsPatch({ zoomPreset: preset });
        applySettingsToControls();
        if (engine.getTargetZoom() > 1.05) {
          engine.setZoomLevel(preset);
        }
      });
    });

    // Interactive mouse wheel & double-click zoom directly on the preview monitor
    const canvas = $('previewCanvas');
    const getCanvasNormalizedPoint = (event) => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return { x: 0.5, y: 0.5 };
      return {
        x: (event.clientX - rect.left) / rect.width,
        y: (event.clientY - rect.top) / rect.height
      };
    };

    canvas.addEventListener(
      'wheel',
      (event) => {
        if (!selectedSource) return;
        event.preventDefault();
        const pt = getCanvasNormalizedPoint(event);
        engine.setCursorPosition(pt.x, pt.y);
        if (event.deltaY < 0) {
          engine.zoomIn(0.25);
        } else if (event.deltaY > 0) {
          engine.zoomOut(0.25);
        }
      },
      { passive: false }
    );

    canvas.addEventListener('dblclick', (event) => {
      if (!selectedSource) return;
      const pt = getCanvasNormalizedPoint(event);
      engine.setCursorPosition(pt.x, pt.y);
      engine.toggleZoom();
    });

    canvas.addEventListener('pointermove', (event) => {
      // Outside Electron (browser preview mode), follow the pointer over the preview canvas
      if (!root.studioAPI && selectedSource) {
        const pt = getCanvasNormalizedPoint(event);
        engine.setCursorPosition(pt.x, pt.y);
      }
    });

    canvas.addEventListener('pointerdown', (event) => {
      // Allow clicking on preview canvas to test click highlight rings (and in non-Windows preview)
      if (selectedSource && settings.cursorHighlight) {
        const pt = getCanvasNormalizedPoint(event);
        engine.triggerMouseClick(event.button === 2 ? 'right' : 'left', pt.x, pt.y);
      }
    });

    // Mouse Click Highlight & Cursor Halo controls
    $('toggleClickHighlight').addEventListener('change', (e) =>
      saveSettingsPatch({ cursorHighlight: e.target.checked })
    );
    $('toggleCursorHalo').addEventListener('change', (e) =>
      saveSettingsPatch({ cursorHalo: e.target.checked })
    );
    document.querySelectorAll('[data-highlight-color]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await saveSettingsPatch({ cursorHighlightColor: btn.dataset.highlightColor });
        applySettingsToControls();
        // Trigger a sample ripple on the live preview so user immediately sees the chosen color
        engine.triggerMouseClick('left');
      });
    });

    // Video quality controls
    $('selectResolution').addEventListener('change', (e) =>
      saveSettingsPatch({ resolution: e.target.value })
    );
    $('selectFps').addEventListener('change', (e) =>
      saveSettingsPatch({ fps: Number(e.target.value) })
    );
    $('selectFormat').addEventListener('change', (e) =>
      saveSettingsPatch({ format: e.target.value })
    );
    $('selectCountdown').addEventListener('change', (e) =>
      saveSettingsPatch({ countdown: Number(e.target.value) })
    );

    // Transport controls
    $('btnRecordToggle').addEventListener('click', handleToggleRecord);
    $('btnPauseResume').addEventListener('click', handleTogglePause);

    // Settings dialog close & browse
    $('btnBrowseFolder').addEventListener('click', async () => {
      if (!root.studioAPI) return;
      const folder = await root.studioAPI.chooseOutputFolder();
      if (folder) {
        $('inputOutputDir').value = folder;
        settings.outputDir = folder;
        await refreshLibrary();
      }
    });

    $('settingsDialog').addEventListener('close', async () => {
      const dlg = $('settingsDialog');
      const action = dlg.returnValue;
      dlg.returnValue = '';
      if (action === 'save') {
        await saveSettingsPatch({
          minimizeOnRecord: $('checkMinimizeOnRecord').checked,
          hotkeyStartStop: $('inputHotkeyStartStop').value.trim() || 'CommandOrControl+Shift+R',
          hotkeyPauseResume: $('inputHotkeyPauseResume').value.trim() || 'CommandOrControl+Shift+P',
          hotkeyZoomToggle: $('inputHotkeyZoomToggle').value.trim() || 'CommandOrControl+Shift+Z'
        });
      }
    });

    // Player dialog & built-in short video trimmer controls
    const playerVideo = $('playerVideo');
    const syncPlayerDuration = () => {
      if (Number.isFinite(playerVideo.duration) && playerVideo.duration > 0) {
        trimTotalDuration = Math.round(playerVideo.duration * 10) / 10;
        trimStart = 0;
        trimEnd = trimTotalDuration;
        updateTrimUi();
      } else if (playerVideo.duration === Infinity) {
        // Resolve duration for streamed WebM files missing header duration
        const onSeeked = () => {
          playerVideo.removeEventListener('seeked', onSeeked);
          if (Number.isFinite(playerVideo.duration) && playerVideo.duration > 0) {
            trimTotalDuration = Math.round(playerVideo.duration * 10) / 10;
            trimStart = 0;
            trimEnd = trimTotalDuration;
            updateTrimUi();
          }
          playerVideo.currentTime = 0;
        };
        playerVideo.addEventListener('seeked', onSeeked);
        playerVideo.currentTime = 1e6;
      }
    };

    playerVideo.addEventListener('loadedmetadata', syncPlayerDuration);
    playerVideo.addEventListener('durationchange', () => {
      if (
        trimTotalDuration === 0 &&
        Number.isFinite(playerVideo.duration) &&
        playerVideo.duration > 0
      ) {
        trimTotalDuration = Math.round(playerVideo.duration * 10) / 10;
        trimStart = 0;
        trimEnd = trimTotalDuration;
        updateTrimUi();
      }
    });

    playerVideo.addEventListener('timeupdate', () => {
      if (isPreviewingTrim && playerVideo.currentTime >= trimEnd) {
        playerVideo.pause();
        isPreviewingTrim = false;
      }
    });

    $('sliderTrimStart').addEventListener('input', (e) => {
      isPreviewingTrim = false;
      trimStart = Number(e.target.value);
      if (trimStart >= trimEnd - 0.5) {
        trimEnd = Math.min(trimTotalDuration, trimStart + 0.5);
      }
      updateTrimUi();
      playerVideo.currentTime = trimStart;
    });

    $('sliderTrimEnd').addEventListener('input', (e) => {
      isPreviewingTrim = false;
      trimEnd = Number(e.target.value);
      if (trimEnd <= trimStart + 0.5) {
        trimStart = Math.max(0, trimEnd - 0.5);
      }
      updateTrimUi();
      playerVideo.currentTime = trimEnd;
    });

    $('btnSetTrimStart').addEventListener('click', () => {
      if (trimTotalDuration <= 0) return;
      trimStart = Math.min(playerVideo.currentTime, Math.max(0, trimEnd - 0.5));
      updateTrimUi();
    });

    $('btnSetTrimEnd').addEventListener('click', () => {
      if (trimTotalDuration <= 0) return;
      trimEnd = Math.max(playerVideo.currentTime, Math.min(trimTotalDuration, trimStart + 0.5));
      updateTrimUi();
    });

    $('btnPreviewTrim').addEventListener('click', () => {
      if (trimTotalDuration <= 0) return;
      isPreviewingTrim = true;
      playerVideo.currentTime = trimStart;
      playerVideo.play().catch(() => {});
    });

    $('btnSaveTrim').addEventListener('click', handleSaveTrim);

    $('playerDialog').addEventListener('close', () => {
      isPreviewingTrim = false;
      playerVideo.pause();
      playerVideo.removeAttribute('src');
      playerVideo.load();
      $('playerDialog').returnValue = '';
    });

    $('btnPlayerReveal').addEventListener('click', () => {
      if (activePlayerFile && root.studioAPI) {
        root.studioAPI.revealFile(activePlayerFile.path);
      }
    });

    // Rename dialog
    $('renameDialog').addEventListener('close', async () => {
      const dlg = $('renameDialog');
      const action = dlg.returnValue;
      dlg.returnValue = '';
      if (action === 'save' && pendingRenameFile && root.studioAPI) {
        const res = await root.studioAPI.renameRecording(
          pendingRenameFile.path,
          $('inputRename').value
        );
        if (res && res.ok) {
          showToast(t('toastRenamed'));
          await refreshLibrary();
        } else if (res && res.error) {
          showToast(res.error);
        }
      }
      pendingRenameFile = null;
    });

    // Delete dialog
    $('deleteDialog').addEventListener('close', async () => {
      const dlg = $('deleteDialog');
      const action = dlg.returnValue;
      dlg.returnValue = '';
      if (action === 'delete' && pendingDeleteFile && root.studioAPI) {
        const res = await root.studioAPI.deleteRecording(pendingDeleteFile.path);
        if (res && res.ok) {
          showToast(t('toastDeleted'));
          await refreshLibrary();
        }
      }
      pendingDeleteFile = null;
    });

    // Global hotkeys, OS cursor/click tracking & tray commands from Electron main process
    if (root.studioAPI) {
      root.studioAPI.onCommand((cmd) => {
        if (cmd === 'toggle-record') handleToggleRecord();
        if (cmd === 'toggle-pause') handleTogglePause();
        if (cmd === 'zoom-toggle') engine.toggleZoom();
        if (cmd === 'zoom-in') engine.zoomIn(0.5);
        if (cmd === 'zoom-out') engine.zoomOut(0.5);
      });

      if (root.studioAPI.onCursorMove) {
        root.studioAPI.onCursorMove(({ x, y }) => {
          engine.setCursorPosition(x, y);
        });
      }

      if (root.studioAPI.onMouseClick) {
        root.studioAPI.onMouseClick(({ button, x, y }) => {
          engine.triggerMouseClick(button, x, y);
        });
      }
    }

    window.addEventListener('beforeunload', () => engine.dispose());
  }

  async function init() {
    setupDialogFallbacks();
    bindEvents();

    if (root.studioAPI) {
      settings = await root.studioAPI.getSettings();
    } else {
      try {
        const cached = JSON.parse(localStorage.getItem('screen-studio-settings') || '{}');
        settings = root.StudioUtils.normalizeSettings(cached);
      } catch {
        settings = { ...DEFAULT_SETTINGS };
      }
    }

    engine.setSettings(settings);
    applySettingsToControls();
    applyTranslations();
    await populateMediaDevices();
    await refreshLibrary();

    // Auto-attach primary screen preview on launch for instant studio readiness
    await loadSources();
    const firstScreen = availableSources.find((s) => s.type === 'screen') || availableSources[0];
    if (firstScreen) {
      await selectAndPreviewSource(firstScreen);
    }
  }

  init();
})(window);
