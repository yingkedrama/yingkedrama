import Hls from 'hls.js';
import { guardVideo } from './player-guard';
import { peerLoader, WebPeers } from './media-p2p';
import type { P2pOptions } from './media-p2p';

export function keepWebPlaybackOnHide() {
  const route = location.hash
    ? location.hash.slice(1).split('?')[0]
    : location.pathname;
  return (
    document.hidden &&
    route === '/pages/player/index' &&
    !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
  );
}

export function preferNativeHls(userAgent: string, nativeHls: boolean) {
  return (
    nativeHls && /iPhone|iPad|iPod|Version\/[\d.]+.*Safari/i.test(userAgent)
  );
}

export function mountWebVideo(
  id: string,
  options: {
    url: string;
    session: string;
    onInterrupt: () => void;
    onExpanded: (expanded: boolean) => void;
    autoplay: boolean;
    rate?: number;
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
  video.disablePictureInPicture = true;
  video.controls = false;
  video.crossOrigin = 'anonymous';
  video.preload = 'metadata';
  video.loop = options.loop;
  let rate = options.rate ?? 1;
  video.defaultPlaybackRate = rate;
  video.playbackRate = rate;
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
      video.playbackRate = rate;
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
  let completed = false;
  const notifyEnded = () => {
    if (disposed || completed) return;
    completed = true;
    options.onEnded();
  };
  const notifyError = () => {
    if (!disposed && !completed) options.onError();
  };
  video.addEventListener('ended', notifyEnded, events);
  video.addEventListener('error', notifyError, events);
  video.addEventListener(
    'seeking',
    () => {
      completed = false;
    },
    events,
  );
  // Chromium also advertises native HLS. Prefer MSE so our bounded buffering
  // policy applies there; retain native playback where MSE is unavailable.
  const nativeHls = !!video.canPlayType('application/vnd.apple.mpegurl');
  if (preferNativeHls(navigator.userAgent, nativeHls)) {
    video.src = options.url;
  } else if (Hls.isSupported()) {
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
      if (!disposed && data.fatal) notifyError();
    });
    hls.loadSource(options.url);
    hls.attachMedia(video);
  } else if (nativeHls) {
    video.src = options.url;
  } else {
    queueMicrotask(() => {
      if (!disposed) options.onError();
    });
  }
  const player = host.closest<HTMLElement>('.player');
  const syncFullscreen = () =>
    options.onExpanded(!!player && document.fullscreenElement === player);
  document.addEventListener('fullscreenchange', syncFullscreen, events);
  const unguard = guardVideo(host, video, options.session, () => {
    dispose();
    options.onInterrupt();
  });
  function dispose() {
    if (disposed) return;
    disposed = true;
    unguard();
    listeners.abort();
    if (frameCallback !== undefined)
      video.cancelVideoFrameCallback(frameCallback);
    video.pause();
    hls?.destroy();
    peers?.close();
    video.style.display = 'none';
    video.removeAttribute('src');
    video.load();
    if (
      document.fullscreenElement &&
      (document.fullscreenElement === player ||
        document.fullscreenElement === video)
    )
      void document.exitFullscreen().catch(() => {});
    options.onExpanded(false);
  }
  return {
    async fullscreen(expand: boolean) {
      if (!expand) {
        if (player && document.fullscreenElement === player)
          await document.exitFullscreen();
        options.onExpanded(false);
        return;
      }
      // Video-only fullscreen drops every DOM overlay. Keep the inline
      // player with its own controls on browsers lacking container fullscreen.
      if (!player?.requestFullscreen || !document.fullscreenEnabled) {
        options.onExpanded(true);
        return;
      }
      await player.requestFullscreen();
      if (disposed || document.fullscreenElement !== player) return;
      const orientation = screen.orientation as ScreenOrientation & {
        lock?: (mode: string) => Promise<void>;
      };
      await orientation?.lock?.('landscape').catch(() => {});
    },
    play,
    seek,
    playbackRate(next: number) {
      rate = next;
      video.defaultPlaybackRate = next;
      video.playbackRate = next;
    },
    pause() {
      wantsPlay = false;
      video.pause();
    },
    fit(fit: 'cover' | 'contain') {
      requestedFit = fit;
      applyFit();
    },
    dispose,
  };
}
