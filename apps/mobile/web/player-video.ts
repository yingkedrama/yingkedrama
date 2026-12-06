import Hls from 'hls.js';

export function mountWebVideo(
  id: string,
  options: {
    url: string;
    autoplay: boolean;
    muted: boolean;
    loop: boolean;
    start: number;
    fit: 'cover' | 'contain';
    onTime: (currentTime: number, duration: number) => void;
    onPlay: () => void;
    onPause: () => void;
    onEnded: () => void;
    onError: () => void;
  },
) {
  const host = document.getElementById(id);
  if (!host) return undefined;
  const video = document.createElement('video');
  video.playsInline = true;
  video.crossOrigin = 'anonymous';
  video.preload = 'metadata';
  video.muted = options.muted;
  video.loop = options.loop;
  video.style.cssText =
    'display:block;width:100%;height:100%;object-fit:' + options.fit;
  host.append(video);
  let hls: Hls | undefined;
  let disposed = false;
  let wantsPlay = options.autoplay;
  let pendingSeek = options.start;
  const play = () => {
    wantsPlay = true;
    if (disposed || video.readyState < 1) return;
    void video.play().catch((error: unknown) => {
      if (disposed || !wantsPlay) return;
      if (error instanceof DOMException && error.name === 'NotSupportedError')
        options.onError();
      else options.onPause(); // A user tap can retry autoplay blocked by browser policy.
    });
  };
  const seek = (seconds: number) => {
    pendingSeek = seconds;
    if (video.readyState >= 1) video.currentTime = seconds;
  };
  video.addEventListener('loadedmetadata', () => {
    if (pendingSeek > 0 && pendingSeek < video.duration) seek(pendingSeek);
    if (wantsPlay) play();
  });
  video.addEventListener('timeupdate', () =>
    options.onTime(video.currentTime, video.duration),
  );
  video.addEventListener('play', options.onPlay);
  video.addEventListener('pause', options.onPause);
  video.addEventListener('ended', options.onEnded);
  video.addEventListener('error', options.onError);
  if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = options.url;
  } else if (Hls.isSupported()) {
    hls = new Hls({ maxBufferLength: 20, backBufferLength: 20 });
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!disposed && data.fatal) options.onError();
    });
    hls.loadSource(options.url);
    hls.attachMedia(video);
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
    mute(muted: boolean) {
      video.muted = muted;
    },
    fit(fit: 'cover' | 'contain') {
      video.style.objectFit = fit;
    },
    dispose() {
      disposed = true;
      hls?.destroy();
      video.remove();
      video.removeAttribute('src');
      video.load();
    },
  };
}
