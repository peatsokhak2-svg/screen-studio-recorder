/**
 * Built-in Video Trimmer for Screen Studio.
 * Uses instant lossless FFmpeg stream-copy when FFmpeg is installed on Windows,
 * and falls back automatically to zero-dependency Chromium MediaRecorder trimming.
 */
(function (root) {
  'use strict';

  const { buildTrimmedFilename, selectRecordingMimeType } = root.StudioUtils;

  async function trimVideoClip({ file, startSec, endSec, onProgress }) {
    const progressCb = typeof onProgress === 'function' ? onProgress : () => {};
    progressCb(0.05);

    // 1. Try instant lossless FFmpeg trim in main process first (if ffmpeg is available)
    if (root.studioAPI && root.studioAPI.trimVideoFast && file.path) {
      const fastRes = await root.studioAPI.trimVideoFast({
        filePath: file.path,
        startSec,
        endSec
      });
      if (fastRes && fastRes.ok) {
        progressCb(1);
        return fastRes;
      }
    }

    // 2. Zero-dependency built-in trimmer using offscreen <video> + captureStream + streaming write
    return trimWithMediaRecorder({ file, startSec, endSec, onProgress: progressCb });
  }

  async function trimWithMediaRecorder({ file, startSec, endSec, onProgress }) {
    const duration = Math.max(0.2, endSec - startSec);
    const video = document.createElement('video');
    video.src = file.fileUrl;
    video.playsInline = true;
    video.preload = 'auto';
    video.muted = false;

    await new Promise((resolve, reject) => {
      video.addEventListener('loadedmetadata', () => resolve(), { once: true });
      video.addEventListener('error', () => reject(new Error('Failed to load source video')), {
        once: true
      });
    });

    const preferredExt = file.ext === 'mp4' ? 'mp4' : 'webm';
    const { mimeType, extension } = selectRecordingMimeType(
      preferredExt,
      (m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)
    );

    const outName = buildTrimmedFilename(file.name, extension);
    let sessionId = null;
    let writeQueue = Promise.resolve();
    const fallbackChunks = [];

    if (root.studioAPI) {
      const meta = await root.studioAPI.startRecordingFile({
        extension,
        fileName: outName
      });
      sessionId = meta.sessionId;
    }

    // Seek precisely to trim start
    await new Promise((resolve) => {
      video.addEventListener('seeked', () => resolve(), { once: true });
      video.currentTime = Math.max(0, startSec);
    });

    // Capture video + audio tracks from the media element (route audio silently via Web Audio so it doesn't blast speakers)
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    let audioCtx = null;
    let combinedStream = null;

    const rawStream =
      typeof video.captureStream === 'function'
        ? video.captureStream()
        : video.mozCaptureStream
          ? video.mozCaptureStream()
          : null;

    if (!rawStream) {
      throw new Error('Video stream capture is not supported in this runtime');
    }

    try {
      audioCtx = new AudioCtx();
      const sourceNode = audioCtx.createMediaElementSource(video);
      const destNode = audioCtx.createMediaStreamDestination();
      sourceNode.connect(destNode);
      // Do NOT connect to audioCtx.destination so trimming runs silently
      const tracks = [...rawStream.getVideoTracks(), ...destNode.stream.getAudioTracks()];
      combinedStream = new MediaStream(tracks);
    } catch {
      video.muted = true;
      combinedStream = rawStream;
    }

    const recorderOpts = {
      videoBitsPerSecond: 6_000_000,
      audioBitsPerSecond: 192_000
    };
    if (mimeType) recorderOpts.mimeType = mimeType;

    const recorder = new MediaRecorder(combinedStream, recorderOpts);
    recorder.ondataavailable = (ev) => {
      if (!ev.data || ev.data.size === 0) return;
      const blob = ev.data;
      if (root.studioAPI && sessionId) {
        writeQueue = writeQueue.then(async () => {
          const buf = await blob.arrayBuffer();
          await root.studioAPI.writeRecordingChunk(sessionId, buf);
        });
      } else {
        fallbackChunks.push(blob);
      }
    };

    try {
      recorder.start(500);
      await video.play();

      await new Promise((resolve) => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          clearInterval(poll);
          video.pause();
          resolve();
        };

        const poll = setInterval(() => {
          const elapsed = Math.max(0, video.currentTime - startSec);
          onProgress(Math.min(0.96, elapsed / duration));
          if (video.currentTime >= endSec || video.ended) {
            finish();
          }
        }, 40);

        video.addEventListener('ended', finish, { once: true });
      });

      await new Promise((resolve) => {
        if (recorder.state === 'inactive') {
          resolve();
          return;
        }
        recorder.addEventListener('stop', () => resolve(), { once: true });
        recorder.stop();
      });

      await writeQueue;
      onProgress(1);

      if (root.studioAPI && sessionId) {
        return await root.studioAPI.finishRecordingFile(sessionId);
      }

      const blob = new Blob(fallbackChunks, { type: mimeType || 'video/webm' });
      return {
        ok: true,
        fileName: outName,
        size: blob.size,
        fileUrl: URL.createObjectURL(blob)
      };
    } catch (err) {
      if (root.studioAPI && sessionId) {
        await root.studioAPI.abortRecordingFile(sessionId);
      }
      throw err;
    } finally {
      video.pause();
      video.removeAttribute('src');
      video.load();
      if (audioCtx) {
        try {
          await audioCtx.close();
        } catch {
          // ignore
        }
      }
    }
  }

  root.StudioTrimmer = { trimVideoClip };
})(window);
