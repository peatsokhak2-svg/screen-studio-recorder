/**
 * Screen Studio Capture, Compositing, Audio Mixing & Streaming Recording Engine.
 */
(function (root) {
  'use strict';

  const {
    clamp,
    selectRecordingMimeType,
    computeTargetDimensions,
    computePipRect,
    computeZoomCropRect,
    stepZoomState,
    mapNormalizedCursorToCanvas
  } = root.StudioUtils;

  class ScreenRecorderEngine {
    constructor({ previewCanvas, onAudioLevels, onStateChange, onTick, onZoomChange, onError }) {
      this.canvas = previewCanvas;
      this.ctx = previewCanvas.getContext('2d', { alpha: false });
      this.onAudioLevels = onAudioLevels || (() => {});
      this.onStateChange = onStateChange || (() => {});
      this.onTick = onTick || (() => {});
      this.onZoomChange = onZoomChange || (() => {});
      this.onError = onError || (() => {});

      this.screenStream = null;
      this.micStream = null;
      this.webcamStream = null;

      this.screenVideo = document.createElement('video');
      this.screenVideo.muted = true;
      this.screenVideo.playsInline = true;

      this.webcamVideo = document.createElement('video');
      this.webcamVideo.muted = true;
      this.webcamVideo.playsInline = true;

      this.audioCtx = null;
      this.audioDestination = null;
      this.sysAnalyser = null;
      this.micAnalyser = null;
      this.sysData = null;
      this.micData = null;

      this.mediaRecorder = null;
      this.activeSessionId = null;
      this.writeQueue = Promise.resolve();
      this.browserFallbackChunks = [];

      this.state = 'idle'; // 'idle' | 'countdown' | 'recording' | 'paused' | 'saving'
      this.settings = {};
      this.selectedSource = null;

      // Smooth cursor-following zoom & click highlight state
      this.cursorPos = { x: 0.5, y: 0.5 };
      this.zoomTarget = 1;
      this.zoomCurrent = { zoom: 1, x: 0.5, y: 0.5 };
      this.clickRipples = [];
      this.lastDrawTime = performance.now();

      this.rafId = null;
      this.recordDrawInterval = null;
      this.timerInterval = null;
      this.accumulatedMs = 0;
      this.segmentStartMs = 0;
      this.bytesWritten = 0;

      // Demo mode animation clock (only used when running outside Electron without a real stream)
      this.demoMode = false;
      this.demoStart = performance.now();
    }

    setSettings(settings) {
      this.settings = { ...settings };
      this._updateCanvasDimensions();
      this._syncCursorTracking();
    }

    _syncCursorTracking() {
      if (!root.studioAPI) return;
      const needsCursor = Boolean(
        this.selectedSource &&
          (this.settings.zoomFollowMouse ||
            this.settings.cursorHighlight ||
            this.settings.cursorHalo)
      );
      if (root.studioAPI.setCursorTracking) {
        root.studioAPI.setCursorTracking(needsCursor);
      }
      if (root.studioAPI.setClickTracking) {
        root.studioAPI.setClickTracking(Boolean(this.selectedSource && this.settings.cursorHighlight));
      }
    }

    triggerMouseClick(button = 'left', nx = this.cursorPos.x, ny = this.cursorPos.y) {
      if (!this.settings.cursorHighlight) return;
      this.clickRipples.push({
        button: button === 'right' ? 'right' : 'left',
        x: clamp(nx, 0, 1),
        y: clamp(ny, 0, 1),
        startTime: performance.now(),
        duration: 520
      });
      if (this.clickRipples.length > 8) {
        this.clickRipples.shift();
      }
    }

    setCursorPosition(nx, ny) {
      this.cursorPos = {
        x: clamp(nx, 0, 1),
        y: clamp(ny, 0, 1)
      };
      // Anchor zoom origin directly to cursor when unzoomed so zoom-in starts cleanly on the mouse
      if (this.zoomCurrent.zoom <= 1.005 && this.settings.zoomFollowMouse) {
        this.zoomCurrent.x = this.cursorPos.x;
        this.zoomCurrent.y = this.cursorPos.y;
      }
    }

    getTargetZoom() {
      return this.zoomTarget;
    }

    setZoomLevel(level) {
      const next = Math.round(clamp(Number(level) || 1, 1, 4) * 100) / 100;
      if (this.zoomCurrent.zoom <= 1.005 && next > 1.005 && this.settings.zoomFollowMouse) {
        this.zoomCurrent.x = this.cursorPos.x;
        this.zoomCurrent.y = this.cursorPos.y;
      }
      this.zoomTarget = next;
      this.onZoomChange(this.zoomTarget);
      return this.zoomTarget;
    }

    zoomIn(step = 0.5) {
      return this.setZoomLevel(this.zoomTarget + step);
    }

    zoomOut(step = 0.5) {
      return this.setZoomLevel(this.zoomTarget - step);
    }

    toggleZoom() {
      if (this.zoomTarget > 1.05) {
        return this.setZoomLevel(1);
      }
      const preset = Number(this.settings.zoomPreset) || 2;
      return this.setZoomLevel(preset);
    }

    resetZoom() {
      return this.setZoomLevel(1);
    }

    _setState(next) {
      this.state = next;
      if (root.studioAPI) {
        root.studioAPI.notifyRecordingState(next);
      }
      this.onStateChange(next);
    }

    _updateCanvasDimensions() {
      const vw = this.screenVideo.videoWidth || 1920;
      const vh = this.screenVideo.videoHeight || 1080;
      const dims = computeTargetDimensions(vw, vh, this.settings.resolution || '1080p');
      if (this.canvas.width !== dims.width || this.canvas.height !== dims.height) {
        this.canvas.width = dims.width;
        this.canvas.height = dims.height;
      }
    }

    async attachSource(source, settings) {
      this.settings = { ...settings };
      this.selectedSource = source;
      this._stopStream(this.screenStream);
      this.screenStream = null;
      this.demoMode = false;

      if (!root.studioAPI) {
        // Browser preview fallback (no Electron desktopCapturer)
        this.demoMode = true;
        this.canvas.width = 1280;
        this.canvas.height = 720;
        this._ensureRenderLoop();
        return { ok: true, hasSystemAudio: false };
      }

      await root.studioAPI.selectCaptureTarget({
        sourceId: source.id,
        displayId: source.displayId || '',
        includeSystemAudio: Boolean(settings.includeSystemAudio)
      });

      let stream = null;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            frameRate: { ideal: settings.fps || 30, max: 60 }
          },
          audio: Boolean(settings.includeSystemAudio)
        });
      } catch (err) {
        // Retry without system audio if loopback audio is unavailable on this host
        if (settings.includeSystemAudio) {
          await root.studioAPI.selectCaptureTarget({
            sourceId: source.id,
            displayId: source.displayId || '',
            includeSystemAudio: false
          });
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: {
              frameRate: { ideal: settings.fps || 30, max: 60 }
            },
            audio: false
          });
        } else {
          throw err;
        }
      }

      this.screenStream = stream;
      this.screenVideo.srcObject = stream;
      await this.screenVideo.play();
      this._updateCanvasDimensions();

      // Handle user stopping share externally
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          if (this.state === 'recording' || this.state === 'paused') {
            this.stopRecording();
          }
        });
      }

      await this.syncAudioDevices(this.settings);
      await this.syncWebcam(this.settings);
      this._syncCursorTracking();
      this._ensureRenderLoop();

      return {
        ok: true,
        hasSystemAudio: stream.getAudioTracks().length > 0
      };
    }

    async syncWebcam(settings) {
      this.settings = { ...settings };
      if (!settings.includeWebcam) {
        this._stopStream(this.webcamStream);
        this.webcamStream = null;
        this.webcamVideo.srcObject = null;
        return true;
      }

      // Already running with matching device
      if (this.webcamStream && this.webcamStream.active) {
        const currentTrack = this.webcamStream.getVideoTracks()[0];
        const currentId = currentTrack && currentTrack.getSettings().deviceId;
        if (
          !settings.webcamDeviceId ||
          settings.webcamDeviceId === 'default' ||
          currentId === settings.webcamDeviceId
        ) {
          return true;
        }
      }

      this._stopStream(this.webcamStream);
      this.webcamStream = null;

      try {
        const videoConstraints = {
          width: { ideal: 640 },
          height: { ideal: 360 },
          frameRate: { ideal: 30 }
        };
        if (settings.webcamDeviceId && settings.webcamDeviceId !== 'default') {
          videoConstraints.deviceId = { exact: settings.webcamDeviceId };
        }
        this.webcamStream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false
        });
        this.webcamVideo.srcObject = this.webcamStream;
        await this.webcamVideo.play();
        return true;
      } catch (err) {
        this.onError('webcam', err);
        return false;
      }
    }

    async syncAudioDevices(settings) {
      this.settings = { ...settings };

      // Manage microphone stream
      if (settings.includeMic) {
        const needsNewMic =
          !this.micStream ||
          !this.micStream.active ||
          (settings.micDeviceId &&
            settings.micDeviceId !== 'default' &&
            this.micStream.getAudioTracks()[0]?.getSettings()?.deviceId !== settings.micDeviceId);

        if (needsNewMic) {
          this._stopStream(this.micStream);
          this.micStream = null;
          try {
            const audioConstraints = {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true
            };
            if (settings.micDeviceId && settings.micDeviceId !== 'default') {
              audioConstraints.deviceId = { exact: settings.micDeviceId };
            }
            this.micStream = await navigator.mediaDevices.getUserMedia({
              audio: audioConstraints,
              video: false
            });
          } catch (err) {
            this.onError('mic', err);
          }
        }
      } else {
        this._stopStream(this.micStream);
        this.micStream = null;
      }

      this._rebuildAudioGraph();
    }

    _rebuildAudioGraph() {
      if (this.audioCtx) {
        try {
          this.audioCtx.close();
        } catch {
          // ignore
        }
      }

      this.audioCtx = null;
      this.audioDestination = null;
      this.sysAnalyser = null;
      this.micAnalyser = null;
      this.sysData = null;
      this.micData = null;

      const hasSys =
        Boolean(this.settings.includeSystemAudio) &&
        this.screenStream &&
        this.screenStream.getAudioTracks().length > 0;
      const hasMic =
        Boolean(this.settings.includeMic) &&
        this.micStream &&
        this.micStream.getAudioTracks().length > 0;

      if (!hasSys && !hasMic) return;

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioCtx();
      this.audioDestination = this.audioCtx.createMediaStreamDestination();

      if (hasSys) {
        const sysStream = new MediaStream(this.screenStream.getAudioTracks());
        const sysSource = this.audioCtx.createMediaStreamSource(sysStream);
        this.sysAnalyser = this.audioCtx.createAnalyser();
        this.sysAnalyser.fftSize = 256;
        this.sysData = new Uint8Array(this.sysAnalyser.frequencyBinCount);
        sysSource.connect(this.sysAnalyser);
        sysSource.connect(this.audioDestination);
      }

      if (hasMic) {
        const micSource = this.audioCtx.createMediaStreamSource(this.micStream);
        this.micAnalyser = this.audioCtx.createAnalyser();
        this.micAnalyser.fftSize = 256;
        this.micData = new Uint8Array(this.micAnalyser.frequencyBinCount);
        micSource.connect(this.micAnalyser);
        micSource.connect(this.audioDestination);
      }
    }

    _computeAnalyserLevel(analyser, buffer) {
      if (!analyser || !buffer) return 0;
      analyser.getByteTimeDomainData(buffer);
      let sum = 0;
      for (let i = 0; i < buffer.length; i++) {
        const v = (buffer[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / buffer.length);
      return Math.min(1, rms * 2.8);
    }

    _drawFrame() {
      const now = performance.now();
      const dtMs = now - this.lastDrawTime;
      this.lastDrawTime = now;

      const followMouse = this.settings.zoomFollowMouse !== false;
      const targetFocus = followMouse ? this.cursorPos : { x: 0.5, y: 0.5 };
      this.zoomCurrent = stepZoomState(
        this.zoomCurrent,
        { zoom: this.zoomTarget, x: targetFocus.x, y: targetFocus.y },
        dtMs,
        this.settings.zoomSmoothness || 'smooth'
      );

      const w = this.canvas.width;
      const h = this.canvas.height;
      const ctx = this.ctx;

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      let highlightGeom = null;

      if (this.demoMode) {
        this._drawDemoFrame(ctx, w, h);
        const crop = computeZoomCropRect(
          w,
          h,
          this.zoomCurrent.zoom,
          this.zoomCurrent.x,
          this.zoomCurrent.y
        );
        highlightGeom = {
          vw: w,
          vh: h,
          crop,
          dest: { dx: 0, dy: 0, dw: w, dh: h }
        };
      } else if (this.screenVideo.readyState >= 2) {
        // Fill letterbox background then draw zoomed screen slice maintaining aspect ratio
        ctx.fillStyle = '#0a0c0f';
        ctx.fillRect(0, 0, w, h);

        const vw = this.screenVideo.videoWidth || w;
        const vh = this.screenVideo.videoHeight || h;
        const crop = computeZoomCropRect(
          vw,
          vh,
          this.zoomCurrent.zoom,
          this.zoomCurrent.x,
          this.zoomCurrent.y
        );

        const scale = Math.min(w / crop.sw, h / crop.sh);
        const dw = Math.round(crop.sw * scale);
        const dh = Math.round(crop.sh * scale);
        const dx = Math.round((w - dw) / 2);
        const dy = Math.round((h - dh) / 2);

        ctx.drawImage(
          this.screenVideo,
          crop.sx,
          crop.sy,
          crop.sw,
          crop.sh,
          dx,
          dy,
          dw,
          dh
        );

        highlightGeom = { vw, vh, crop, dest: { dx, dy, dw, dh } };
      } else {
        ctx.fillStyle = '#0e1013';
        ctx.fillRect(0, 0, w, h);
      }

      // Draw Cursor Halo & Click Highlight Ripples aligned precisely with zoom crop
      if (highlightGeom) {
        this._drawCursorHighlights(ctx, now, w, h, highlightGeom);
      }

      // Draw Webcam Picture-in-Picture overlay AFTER screen zoom & ripples so PiP stays fixed & crisp
      if (this.settings.includeWebcam && this.webcamVideo.readyState >= 2) {
        this._drawWebcamPip(ctx, w, h);
      }

      // Update live audio levels
      const sysLevel = this._computeAnalyserLevel(this.sysAnalyser, this.sysData);
      const micLevel = this._computeAnalyserLevel(this.micAnalyser, this.micData);
      this.onAudioLevels({ system: sysLevel, mic: micLevel });
    }

    _drawCursorHighlights(ctx, now, canvasWidth, canvasHeight, geom) {
      const baseScale = Math.max(0.65, Math.min(canvasWidth, canvasHeight) / 1080);
      const primaryColor = this.settings.cursorHighlightColor || '#f59e0b';
      const rightClickColor = primaryColor === '#38bdf8' ? '#f43f5e' : '#38bdf8';

      // 1. Optional persistent soft cursor spotlight halo
      if (this.settings.cursorHalo) {
        const pt = mapNormalizedCursorToCanvas(
          this.cursorPos.x,
          this.cursorPos.y,
          geom.vw,
          geom.vh,
          geom.crop,
          geom.dest
        );
        if (pt.visible) {
          const r = 24 * baseScale;
          ctx.save();
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
          ctx.fillStyle = primaryColor;
          ctx.globalAlpha = 0.22;
          ctx.fill();
          ctx.lineWidth = Math.max(2, 2.2 * baseScale);
          ctx.strokeStyle = primaryColor;
          ctx.globalAlpha = 0.65;
          ctx.stroke();
          ctx.restore();
        }
      }

      // 2. Animated expanding click highlight rings
      if (!this.settings.cursorHighlight || !this.clickRipples.length) {
        return;
      }

      const activeRipples = [];
      for (const ripple of this.clickRipples) {
        const elapsed = now - ripple.startTime;
        if (elapsed >= ripple.duration) continue;
        activeRipples.push(ripple);

        const pt = mapNormalizedCursorToCanvas(
          ripple.x,
          ripple.y,
          geom.vw,
          geom.vh,
          geom.crop,
          geom.dest
        );
        if (!pt.visible) continue;

        const progress = clamp(elapsed / ripple.duration, 0, 1);
        const eased = 1 - Math.pow(1 - progress, 3);
        const alpha = 1 - progress;
        const color = ripple.button === 'right' ? rightClickColor : primaryColor;

        const outerR = (10 + eased * 36) * baseScale;
        const innerR = (4 + eased * 18) * baseScale;

        ctx.save();
        // Soft inner pulse fill
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, innerR, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.globalAlpha = alpha * 0.28;
        ctx.fill();

        // Crisp expanding outer highlight ring
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, outerR, 0, Math.PI * 2);
        ctx.lineWidth = Math.max(2.5, (4.2 - eased * 1.8) * baseScale);
        ctx.strokeStyle = color;
        ctx.globalAlpha = alpha * 0.92;
        ctx.stroke();

        // Distinct inner echo ring for right-click
        if (ripple.button === 'right') {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, Math.max(4, outerR * 0.62), 0, Math.PI * 2);
          ctx.lineWidth = Math.max(1.8, 2.2 * baseScale);
          ctx.strokeStyle = '#ffffff';
          ctx.globalAlpha = alpha * 0.7;
          ctx.stroke();
        }
        ctx.restore();
      }
      this.clickRipples = activeRipples;
    }

    _drawWebcamPip(ctx, canvasWidth, canvasHeight) {
      const shape = this.settings.webcamShape || 'rounded';
      const rect = computePipRect(
        canvasWidth,
        canvasHeight,
        this.settings.webcamPosition || 'bottom-right',
        this.settings.webcamSize || 'medium',
        shape
      );

      const cw = this.webcamVideo.videoWidth || 640;
      const ch = this.webcamVideo.videoHeight || 360;

      // Center-crop webcam to fill PiP frame without stretching
      const targetAspect = rect.width / rect.height;
      const srcAspect = cw / ch;
      let sx = 0;
      let sy = 0;
      let sw = cw;
      let sh = ch;

      if (srcAspect > targetAspect) {
        sw = ch * targetAspect;
        sx = (cw - sw) / 2;
      } else {
        sh = cw / targetAspect;
        sy = (ch - sh) / 2;
      }

      ctx.save();
      // Drop shadow
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 6;

      this._traceRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, rect.radius);
      ctx.fillStyle = '#111419';
      ctx.fill();

      // Clip & mirror webcam horizontally so presenter view feels natural
      ctx.shadowColor = 'transparent';
      ctx.clip();
      ctx.translate(rect.x + rect.width, rect.y);
      ctx.scale(-1, 1);
      ctx.drawImage(this.webcamVideo, sx, sy, sw, sh, 0, 0, rect.width, rect.height);
      ctx.restore();

      // Subtle studio rim border
      ctx.save();
      this._traceRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, rect.radius);
      ctx.lineWidth = Math.max(2, Math.round(canvasWidth * 0.002));
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.stroke();
      ctx.restore();
    }

    _traceRoundedRect(ctx, x, y, w, h, r) {
      const radius = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + radius, y);
      ctx.arcTo(x + w, y, x + w, y + h, radius);
      ctx.arcTo(x + w, y + h, x, y + h, radius);
      ctx.arcTo(x, y + h, x, y, radius);
      ctx.arcTo(x, y, x + w, y, radius);
      ctx.closePath();
    }

    _drawDemoFrame(ctx, w, h) {
      const t = (performance.now() - this.demoStart) / 1000;
      const crop = computeZoomCropRect(
        w,
        h,
        this.zoomCurrent.zoom,
        this.zoomCurrent.x,
        this.zoomCurrent.y
      );

      ctx.save();
      ctx.scale(w / crop.sw, h / crop.sh);
      ctx.translate(-crop.sx, -crop.sy);

      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#12161c');
      grad.addColorStop(1, '#1b222c');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Simulated desktop window preview
      ctx.fillStyle = '#1e2530';
      this._traceRoundedRect(ctx, 120, 80, w - 240, h - 180, 14);
      ctx.fill();
      ctx.fillStyle = '#293241';
      ctx.fillRect(120, 80, w - 240, 42);

      // Subtle moving indicator bar
      const barW = 260;
      const barX = 180 + Math.sin(t * 1.4) * 140 + 140;
      ctx.fillStyle = '#10b981';
      this._traceRoundedRect(ctx, barX, h / 2 - 8, barW, 16, 8);
      ctx.fill();

      ctx.fillStyle = '#e5e7eb';
      ctx.font = '600 26px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        this.selectedSource ? this.selectedSource.name : 'Display 1 (1920 × 1080)',
        w / 2,
        h / 2 - 42
      );
      ctx.fillStyle = '#9ca3af';
      ctx.font = '400 16px system-ui, sans-serif';
      ctx.fillText('Live Desktop Preview Mode', w / 2, h / 2 + 48);
      ctx.restore();
    }

    _ensureRenderLoop() {
      if (this.rafId !== null) return;
      const loop = () => {
        this._drawFrame();
        this.rafId = requestAnimationFrame(loop);
      };
      this.rafId = requestAnimationFrame(loop);
    }

    _startRecordingClockLoop(fps) {
      this._stopRecordingClockLoop();
      // Fixed interval ensures canvas keeps rendering even if Electron window is minimized
      const intervalMs = Math.max(15, Math.round(1000 / (fps || 30)));
      this.recordDrawInterval = setInterval(() => {
        if (this.state === 'recording') {
          this._drawFrame();
        }
      }, intervalMs);
    }

    _stopRecordingClockLoop() {
      if (this.recordDrawInterval) {
        clearInterval(this.recordDrawInterval);
        this.recordDrawInterval = null;
      }
    }

    getElapsedMs() {
      if (this.state === 'recording') {
        return this.accumulatedMs + (Date.now() - this.segmentStartMs);
      }
      return this.accumulatedMs;
    }

    async startRecording() {
      if (!this.selectedSource) {
        throw new Error('No capture source selected');
      }

      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }

      const fps = Number(this.settings.fps) || 30;
      const { mimeType, extension } = selectRecordingMimeType(
        this.settings.format || 'mp4',
        (m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)
      );

      this.bytesWritten = 0;
      this.writeQueue = Promise.resolve();
      this.browserFallbackChunks = [];
      this.activeSessionId = null;

      if (root.studioAPI) {
        const fileMeta = await root.studioAPI.startRecordingFile({ extension });
        this.activeSessionId = fileMeta.sessionId;
      }

      // Build output MediaStream from composited canvas + mixed audio tracks
      const canvasStream = this.canvas.captureStream(fps);
      const combinedTracks = [...canvasStream.getVideoTracks()];
      if (this.audioDestination) {
        const audioTracks = this.audioDestination.stream.getAudioTracks();
        combinedTracks.push(...audioTracks);
      }
      const recordingStream = new MediaStream(combinedTracks);

      const videoBitsPerSecond =
        this.settings.resolution === '720p'
          ? 3_500_000
          : fps >= 60 || this.settings.resolution === '1440p'
            ? 8_000_000
            : 5_500_000;

      const recorderOptions = {
        videoBitsPerSecond,
        audioBitsPerSecond: 192_000
      };
      if (mimeType) {
        recorderOptions.mimeType = mimeType;
      }

      this.mediaRecorder = new MediaRecorder(recordingStream, recorderOptions);
      this.mediaRecorder.ondataavailable = (event) => {
        if (!event.data || event.data.size === 0) return;
        const blob = event.data;
        if (root.studioAPI && this.activeSessionId) {
          const sid = this.activeSessionId;
          this.writeQueue = this.writeQueue.then(async () => {
            const arrBuf = await blob.arrayBuffer();
            const res = await root.studioAPI.writeRecordingChunk(sid, arrBuf);
            if (res && typeof res.bytesWritten === 'number') {
              this.bytesWritten = res.bytesWritten;
            }
          });
        } else {
          this.browserFallbackChunks.push(blob);
          this.bytesWritten += blob.size;
        }
      };

      this.accumulatedMs = 0;
      this.segmentStartMs = Date.now();
      this._setState('recording');
      this._startRecordingClockLoop(fps);

      // Emit chunks every 1 second to keep memory usage flat
      this.mediaRecorder.start(1000);

      this.timerInterval = setInterval(() => {
        this.onTick({
          elapsedMs: this.getElapsedMs(),
          bytesWritten: this.bytesWritten
        });
      }, 250);

      if (this.settings.minimizeOnRecord && root.studioAPI) {
        root.studioAPI.minimizeWindow();
      }
    }

    pauseRecording() {
      if (this.state !== 'recording' || !this.mediaRecorder) return;
      if (this.mediaRecorder.state === 'recording') {
        this.mediaRecorder.pause();
        this.accumulatedMs += Date.now() - this.segmentStartMs;
        this._setState('paused');
        this.onTick({ elapsedMs: this.accumulatedMs, bytesWritten: this.bytesWritten });
      }
    }

    resumeRecording() {
      if (this.state !== 'paused' || !this.mediaRecorder) return;
      if (this.mediaRecorder.state === 'paused') {
        this.mediaRecorder.resume();
        this.segmentStartMs = Date.now();
        this._setState('recording');
      }
    }

    async stopRecording() {
      if (this.state !== 'recording' && this.state !== 'paused') {
        return null;
      }

      if (this.state === 'recording') {
        this.accumulatedMs += Date.now() - this.segmentStartMs;
      }

      clearInterval(this.timerInterval);
      this.timerInterval = null;
      this._stopRecordingClockLoop();
      this._setState('saving');

      const recorder = this.mediaRecorder;
      this.mediaRecorder = null;

      await new Promise((resolve) => {
        if (!recorder || recorder.state === 'inactive') {
          resolve();
          return;
        }
        recorder.addEventListener('stop', () => resolve(), { once: true });
        recorder.stop();
      });

      await this.writeQueue;

      let result = null;
      if (root.studioAPI && this.activeSessionId) {
        result = await root.studioAPI.finishRecordingFile(this.activeSessionId);
        this.activeSessionId = null;
        if (this.settings.minimizeOnRecord) {
          root.studioAPI.restoreWindow();
        }
      } else if (this.browserFallbackChunks.length > 0) {
        const blob = new Blob(this.browserFallbackChunks, { type: 'video/webm' });
        const url = URL.createObjectURL(blob);
        result = {
          ok: true,
          fileName: root.StudioUtils.buildRecordingFilename('webm'),
          size: blob.size,
          fileUrl: url
        };
      }

      this._setState('idle');
      return result;
    }

    _stopStream(stream) {
      if (!stream) return;
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
    }

    dispose() {
      if (root.studioAPI && root.studioAPI.setCursorTracking) {
        root.studioAPI.setCursorTracking(false);
      }
      if (root.studioAPI && root.studioAPI.setClickTracking) {
        root.studioAPI.setClickTracking(false);
      }
      if (this.rafId !== null) cancelAnimationFrame(this.rafId);
      this._stopRecordingClockLoop();
      clearInterval(this.timerInterval);
      this._stopStream(this.screenStream);
      this._stopStream(this.micStream);
      this._stopStream(this.webcamStream);
      if (this.audioCtx) {
        try {
          this.audioCtx.close();
        } catch {
          // ignore
        }
      }
    }
  }

  root.ScreenRecorderEngine = ScreenRecorderEngine;
})(window);
