import assert from 'node:assert/strict';
import { test } from 'node:test';
import Hls from 'hls.js';
import {
  keepWebPlaybackOnHide,
  mountWebVideo,
  preferNativeHls,
} from '../player-video';

class TestVideo extends EventTarget {
  playsInline = false;
  crossOrigin = '';
  preload = '';
  loop = false;
  style = { cssText: '', objectFit: '', display: '', setProperty() {} };
  getAttribute() {
    return this.src;
  }
  querySelector() {
    return null;
  }
  parentNode: object | null = null;
  readyState = 1;
  duration = 60;
  currentTime = 0;
  videoWidth = 720;
  videoHeight = 1280;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  src = '';
  paused = true;
  seeking = false;
  buffered = { length: 0, start: () => 0, end: () => 0 };
  canPlayType() {
    return 'probably';
  }
  async play() {
    this.paused = false;
    this.dispatchEvent(new Event('play'));
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
  load() {}
  removeAttribute() {
    this.src = '';
  }
}

test('Safari uses native HLS even with MSE and keeps speed across metadata and teardown', (t) => {
  const video = new TestVideo();
  const mark = {
    style: { cssText: '' },
    childNodes: [{}],
    firstChild: { nodeType: 3 },
    setAttribute() {},
    remove() {},
    textContent: '',
  };
  const host = {
    querySelector: () => video,
    closest: () => null,
    append: () => {},
    isConnected: true,
    firstElementChild: video,
    lastElementChild: mark,
    childElementCount: 2,
  };
  let changed = () => {};
  class Observer {
    constructor(check: () => void) {
      changed = check;
    }
    observe() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'MutationObserver', {
    value: Observer,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: new EventTarget(),
    configurable: true,
  });
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    getElementById: () => host,
    createElement: () => mark,
  });
  const ua =
    'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1';
  t.mock.method(Hls, 'isSupported', () => true);
  Object.defineProperty(globalThis, 'document', {
    value: document,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: ua },
    configurable: true,
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'MutationObserver');
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'navigator');
    Reflect.deleteProperty(globalThis, 'location');
  });
  let ended = 0,
    errors = 0;
  let interruptions = 0;
  const player = mountWebVideo('player', {
    session: '01234567-89ab-4000-8000-00000000000a',
    onInterrupt() {
      interruptions++;
    },
    onExpanded() {},
    url: 'https://example.test/index.m3u8',
    autoplay: true,
    loop: false,
    start: 15,
    startLow: false,
    rate: 1.5,
    fit: 'contain',
    onTime() {},
    onFrame() {},
    onPlay() {},
    onPause() {},
    onWaiting() {},
    onAutoplayBlocked() {},
    onEnded: () => ended++,
    onError: () => errors++,
  });
  assert.ok(player);
  assert.equal(video.src, 'https://example.test/index.m3u8');
  video.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(video.currentTime, 15);
  assert.equal(video.playbackRate, 1.5);
  player.playbackRate(2);
  video.playbackRate = 1;
  video.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(video.playbackRate, 2);
  video.dispatchEvent(new Event('error'));
  assert.equal(errors, 1, 'real mid-episode errors still surface');
  video.dispatchEvent(new Event('ended'));
  video.dispatchEvent(new Event('ended'));
  video.dispatchEvent(new Event('error'));
  assert.equal(ended, 1);
  assert.equal(
    errors,
    1,
    'late errors after completion cannot replace the completed state',
  );
  player.seek(0);
  video.dispatchEvent(new Event('seeking'));
  video.dispatchEvent(new Event('error'));
  assert.equal(
    errors,
    2,
    'replaying the same episode restores normal error handling',
  );
  changed();
  assert.equal(interruptions, 0);
  mark.textContent = 'changed';
  changed();
  changed();
  assert.equal(interruptions, 1);
  assert.equal(video.paused, true);
  assert.equal(video.src, '');
  assert.equal(video.style.display, 'none');
  player.dispose();
  video.dispatchEvent(new Event('ended'));
  video.dispatchEvent(new Event('error'));
  assert.equal(ended, 1);
  assert.equal(errors, 2);
});

test('only desktop document hiding preserves playback; mobile and visible route changes stop it', (t) => {
  const document = { hidden: true };
  const location = { hash: '#/pages/player/index?dramaId=test', pathname: '/' };
  Object.defineProperty(globalThis, 'location', {
    value: location,
    configurable: true,
  });
  const navigator = { userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140.0' };
  Object.defineProperty(globalThis, 'document', {
    value: document,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'navigator', {
    value: navigator,
    configurable: true,
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'navigator');
    Reflect.deleteProperty(globalThis, 'location');
  });
  assert.equal(keepWebPlaybackOnHide(), true);
  location.hash = '#/pages/detail/index?id=test';
  assert.equal(
    keepWebPlaybackOnHide(),
    false,
    'hidden route navigation must still stop the old player',
  );
  location.hash = '';
  location.pathname = '/pages/player/index';
  assert.equal(keepWebPlaybackOnHide(), true);
  document.hidden = false;
  assert.equal(keepWebPlaybackOnHide(), false);
  document.hidden = true;
  navigator.userAgent = 'Mozilla/5.0 (iPhone) Mobile';
  assert.equal(keepWebPlaybackOnHide(), false);
  assert.equal(preferNativeHls('Version/18.0 Safari/605.1.15', true), true);
  assert.equal(preferNativeHls('Chrome/140.0 Safari/537.36', true), false);
  assert.equal(preferNativeHls('Version/18.0 Safari/605.1.15', false), false);
});
