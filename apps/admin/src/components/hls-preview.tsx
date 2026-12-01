'use client';
import { useEffect, useRef } from 'react';
import Hls from 'hls.js';
export function HlsPreview({
  url,
  onError,
}: {
  url: string;
  onError: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const error = useRef(onError);
  error.current = onError;
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (!Hls.isSupported()) {
      if (element.canPlayType('application/vnd.apple.mpegurl')) {
        element.src = url;
        return () => {
          element.removeAttribute('src');
          element.load();
        };
      }
      error.current();
      return;
    }
    const hls = new Hls({ enableWorker: true, maxBufferLength: 30 });
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (data.fatal) error.current();
    });
    hls.loadSource(url);
    hls.attachMedia(element);
    return () => hls.destroy();
  }, [url]);
  return (
    <video
      ref={video}
      controls
      crossOrigin="anonymous"
      playsInline
      preload="metadata"
      onError={onError}
    />
  );
}
