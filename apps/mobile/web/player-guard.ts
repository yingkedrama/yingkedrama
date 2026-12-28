import { PlaybackMark, traceLabel } from '../common/playback-mark';

export function inspectShortcut(event: KeyboardEvent) {
  const key = event.code?.startsWith('Key')
    ? event.code.slice(3).toLowerCase()
    : event.key.toLowerCase();
  return (
    key === 'f12' ||
    (event.ctrlKey && event.shiftKey && ['i', 'j', 'c', 'k'].includes(key)) ||
    (event.metaKey &&
      event.altKey &&
      ['i', 'j', 'c', 'k', 'u'].includes(key)) ||
    (event.ctrlKey && key === 'u')
  );
}

export function installViewerRestrictions(target: Window) {
  target.addEventListener(
    'contextmenu',
    (event) => event.preventDefault(),
    true,
  );
  target.addEventListener(
    'keydown',
    (event) => {
      if (inspectShortcut(event)) event.preventDefault();
    },
    true,
  );
}

export function guardVideo(
  host: HTMLElement,
  video: HTMLVideoElement,
  session: string,
  interrupt: () => void,
) {
  const frame = host.parentElement;
  const player = frame?.parentElement;
  const label = traceLabel(session);
  const source = video.getAttribute('src');
  const mark = document.createElement('span');
  mark.setAttribute('aria-hidden', 'true');
  mark.textContent = label;
  mark.style.cssText =
    'position:absolute;display:block;pointer-events:none;user-select:none;white-space:pre;' +
    'z-index:1;visibility:visible;color:white;opacity:0;font:600 12px/15px monospace;' +
    'text-shadow:0 1px 3px black;background:rgba(0,0,0,.18);padding:1px 4px;border-radius:3px';
  host.append(mark);
  const schedule = new PlaybackMark();
  let expected = mark.style.cssText;
  let point: { x: number; y: number } | null = null;
  let stopped = false;
  const listeners = new AbortController();
  const events = { signal: listeners.signal };

  function intact() {
    return (
      host.isConnected &&
      host.parentElement === frame &&
      frame?.parentElement === player &&
      !video.controls &&
      !video.querySelector('source') &&
      (source === null || video.getAttribute('src') === source) &&
      host.firstElementChild === video &&
      host.lastElementChild === mark &&
      host.childElementCount === 2 &&
      mark.textContent === label &&
      mark.childNodes.length === 1 &&
      mark.firstChild?.nodeType === 3 &&
      mark.style.cssText === expected &&
      !mark.hidden &&
      !mark.className
    );
  }

  let lastWidth = 0,
    lastHeight = 0;
  function visible() {
    if (lastWidth !== video.clientWidth || lastHeight !== video.clientHeight)
      position();
    const css = getComputedStyle(mark);
    if (
      css.display === 'none' ||
      css.visibility !== 'visible' ||
      Number(css.opacity) < 0.32 ||
      css.filter !== 'none' ||
      css.clipPath !== 'none' ||
      css.transform !== 'none' ||
      css.color === 'rgba(0, 0, 0, 0)' ||
      css.getPropertyValue('-webkit-text-fill-color') === 'rgba(0, 0, 0, 0)' ||
      Number(css.zIndex) < 1 ||
      parseFloat(css.fontSize) < 10
    )
      return false;
    const box = mark.getBoundingClientRect();
    const bounds = video.getBoundingClientRect();
    // A route transition or orientation change can temporarily hide both.
    if (!bounds.width || !bounds.height) return true;
    return (
      box.width >= 80 &&
      box.height >= 20 &&
      box.left >= bounds.left - 1 &&
      box.top >= bounds.top - 1 &&
      box.right <= bounds.right + 1 &&
      box.bottom <= bounds.bottom + 1
    );
  }

  // Reposition after layout settles, including tablet and sheet transitions.
  const size =
    typeof ResizeObserver === 'function' ? new ResizeObserver(position) : null;
  size?.observe(video);
  function stop() {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    size?.disconnect();
    listeners.abort();
    mark.remove();
  }

  function fail() {
    if (stopped) return;
    stop();
    video.style.setProperty('visibility', 'hidden', 'important');
    interrupt();
  }

  function check() {
    if (stopped) return;
    if (!intact() || (point && !document.hidden && !visible())) fail();
  }

  function position() {
    if (!point || stopped) return;
    if (!intact()) return fail();
    const w = video.clientWidth,
      h = video.clientHeight;
    if (!w || !h) return;
    lastWidth = w;
    lastHeight = h;
    // Center inside the actual picture, excluding letterboxing.
    const scale =
      video.style.objectFit === 'cover'
        ? Infinity
        : Math.min(w / video.videoWidth, h / video.videoHeight);
    const width = video.videoWidth ? Math.min(w, video.videoWidth * scale) : w;
    const height = video.videoHeight
      ? Math.min(h, video.videoHeight * scale)
      : h;
    const dx = Math.min(w, Math.max(width, mark.offsetWidth));
    const dy = Math.min(h, Math.max(height, mark.offsetHeight));
    mark.style.left =
      Math.round((w - dx) / 2 + (dx - mark.offsetWidth) * point.x) + 'px';
    mark.style.top =
      Math.round((h - dy) / 2 + (dy - mark.offsetHeight) * point.y) + 'px';
    mark.style.opacity = '0.4';
    expected = mark.style.cssText;
  }

  function hide() {
    point = null;
    mark.style.opacity = '0';
    expected = mark.style.cssText;
  }

  const observer = new MutationObserver(check);
  observer.observe(host, { childList: true });
  if (frame) observer.observe(frame, { childList: true });
  if (player) observer.observe(player, { childList: true });
  observer.observe(video, {
    attributes: true,
    attributeFilter: ['controls', 'src'],
    childList: true,
  });
  observer.observe(mark, {
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true,
  });
  video.addEventListener(
    'timeupdate',
    () => {
      if (!intact()) return fail();
      if (video.paused || video.seeking || document.hidden) return;
      const change = schedule.tick(performance.now());
      if (change === null) hide();
      else if (change) {
        point = change;
        position();
      }
      check();
    },
    events,
  );
  video.addEventListener(
    'pause',
    () => {
      schedule.pause();
      hide();
    },
    events,
  );
  window.addEventListener('resize', position, events);
  video.addEventListener('resize', position, events);
  document.addEventListener('fullscreenchange', position, events);
  video.addEventListener('enterpictureinpicture', fail, events);
  video.addEventListener('webkitbeginfullscreen', fail, events);
  document.addEventListener(
    'fullscreenchange',
    () => {
      if (document.fullscreenElement === video) fail();
    },
    events,
  );
  queueMicrotask(check);
  return stop;
}
