import Hls from 'hls.js';
import { peerLoader, WebPeers } from './media-p2p';
import type { P2pOptions } from './media-p2p';

export function mountWebVideo(
  id: string,
  options: {
    url: string;
    autoplay: boolean;
    loop: boolean;
    start: number;
    startLow: boolean;
    p2p?: P2pOptions;
    fit: 'cover' | 'contain';
    onReady?: () => void;
    onTime: (
      currentTime: number,
      duration: number,
      useProgressForFrame: boolean,
    ) => void;
    onFrame: () => void;
    onPlay: () => void;
    onWaiting: () => void;
    onPause: () => void;
    onAutoplayBlocked: () => void;
    onEnded: () => void;
    onError: () => void;
  },
) {
  const host = document.getElementById(id);
  if (!host) return undefined;
  // WebKit applies autoplay permission to the element. Keep it across source changes.
  const video = host.querySelector('video') ?? document.createElement('video');
  video.playsInline = true;
  video.crossOrigin = 'anonymous';
  video.preload = 'metadata';
  video.loop = options.loop;
  video.style.cssText =
    'display:block;width:100%;height:100%;object-fit:contain';
  if (!video.parentNode) host.append(video);
  const listeners = new AbortController();
  const events = { signal: listeners.signal };
  let hls: Hls | undefined;
  let seekUntil = 0;
  const peers = options.p2p ? new WebPeers(options.p2p) : undefined;
  function hasPeerBuffer() {
    if (
      document.hidden ||
      video.seeking ||
      video.paused ||
      Date.now() < seekUntil
    )
      return false;
    for (let i = 0; i < video.buffered.length; i++)
      if (
        video.buffered.start(i) <= video.currentTime &&
        video.buffered.end(i) - video.currentTime >= 12
      )
        return true;
    return false;
  }
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) peers?.reset();
    },
    events,
  );
  video.addEventListener(
    'seeking',
    () => {
      seekUntil = Date.now() + 2000;
    },
    events,
  );
  let disposed = false;
  let wantsPlay = options.autoplay;
  let pendingSeek = options.start;
  let frameCallback: number | undefined;
  const useProgressForFrame =
    typeof video.requestVideoFrameCallback !== 'function';
  let requestedFit = options.fit;
  const applyFit = () => {
    video.style.objectFit =
      video.videoWidth > 0 && video.videoHeight > video.videoWidth
        ? requestedFit
        : 'contain';
  };
  const play = () => {
    wantsPlay = true;
    if (disposed || video.readyState < 1) return;
    void video.play().catch((error: unknown) => {
      if (disposed || !wantsPlay) return;
      if (error instanceof DOMException && error.name === 'NotSupportedError')
        options.onError();
      else if (
        error instanceof DOMException &&
        error.name === 'NotAllowedError'
      )
        options.onAutoplayBlocked();
      else options.onPause();
    });
  };
  const seek = (seconds: number) => {
    pendingSeek = seconds;
    if (video.readyState >= 1) video.currentTime = seconds;
  };
  video.addEventListener(
    'loadedmetadata',
    () => {
      applyFit();
      if (pendingSeek > 0 && pendingSeek < video.duration) seek(pendingSeek);
      options.onReady?.();
      if (wantsPlay) play();
    },
    events,
  );
  video.addEventListener('resize', applyFit, events);
  video.addEventListener(
    'timeupdate',
    () =>
      options.onTime(video.currentTime, video.duration, useProgressForFrame),
    events,
  );
  video.addEventListener('play', options.onPlay, events);
  video.addEventListener(
    'playing',
    () => {
      if (frameCallback === undefined && !useProgressForFrame) {
        frameCallback = video.requestVideoFrameCallback(() => {
          frameCallback = undefined;
          if (!disposed) options.onFrame();
        });
      }
    },
    events,
  );
  video.addEventListener('waiting', options.onWaiting, events);
  video.addEventListener('pause', options.onPause, events);
  video.addEventListener('ended', options.onEnded, events);
  video.addEventListener('error', options.onError, events);
  // Chromium also advertises native HLS. Prefer MSE so our bounded buffering
  // policy applies there; retain native playback where MSE is unavailable.
  if (Hls.isSupported()) {
    hls = new Hls({
      ...(peers
        ? { fLoader: peerLoader(peers, options.url, hasPeerBuffer) }
        : {}),
      startPosition: options.start,
      startLevel: options.startLow ? 0 : -1,
      maxBufferLength: 45,
      maxMaxBufferLength: 60,
      maxBufferSize: 20 * 1024 * 1024,
      backBufferLength: 15,
    });
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!disposed && data.fatal) options.onError();
    });
    hls.loadSource(options.url);
    hls.attachMedia(video);
  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = options.url;
  } else {
    queueMicrotask(() => {
      if (!disposed) options.onError();
    });
  }
  return {
    play,
    seek,
    pause() {
      wantsPlay = false;
      video.pause();
    },
    fit(fit: 'cover' | 'contain') {
      requestedFit = fit;
      applyFit();
    },
    dispose() {
      disposed = true;
      listeners.abort();
      if (frameCallback !== undefined)
        video.cancelVideoFrameCallback(frameCallback);
      video.pause();
      hls?.destroy();
      peers?.close();
      video.style.display = 'none';
      video.removeAttribute('src');
      video.load();
    },
  };
}
