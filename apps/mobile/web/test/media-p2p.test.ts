import assert from 'node:assert/strict';
import { test } from 'node:test';
import Hls, { Fragment } from 'hls.js';
import type {
  FragmentLoaderContext,
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
  PlaylistLevelType,
} from 'hls.js';
import { peerLoader, WebPeers } from '../media-p2p';

test('the web loader returns to the authorized URL after a peer miss and honors an HTTPS denial', async (t) => {
  const source = 'https://media.example.test/media/lease/index.m3u8';
  const url = new URL('seg00000.ts', source).href;
  Object.defineProperty(globalThis, 'location', {
    value: new URL(source),
    configurable: true,
  });
  t.after(() => Reflect.deleteProperty(globalThis, 'location'));
  const peers = new WebPeers({
    base: 'https://app.example.test/api/v1',
    token: '',
    playback: 'lease',
    enabled: () => true,
    uploading: () => false,
  });
  const context: FragmentLoaderContext = {
    url,
    responseType: 'arraybuffer',
    frag: new Fragment('main' as PlaylistLevelType, source),
    part: null,
  };
  const config: LoaderConfiguration = {
    loadPolicy: Hls.DefaultConfig.fragLoadPolicy.default,
    timeout: 5_000,
    maxRetry: 0,
    retryDelay: 0,
    maxRetryDelay: 0,
  };
  const requested: string[] = [];
  const http = t.mock.method(
    Hls.DefaultConfig.loader.prototype,
    'load',
    function (
      this: Loader<FragmentLoaderContext>,
      ctx: FragmentLoaderContext,
      _config: LoaderConfiguration,
      callbacks: LoaderCallbacks<FragmentLoaderContext>,
    ) {
      requested.push(ctx.url);
      callbacks.onError(
        { code: 403, text: 'Revoked' },
        ctx,
        undefined,
        this.stats,
      );
    },
  );
  const download = t.mock.method(peers, 'download', async () => null);
  const load = (buffered: boolean) =>
    new Promise<number>((resolve, reject) => {
      const Loader = peerLoader(peers, source, () => buffered);
      new Loader(Hls.DefaultConfig).load(context, config, {
        onSuccess: () => reject(new Error('Denied media was delivered')),
        onTimeout: () => reject(new Error('Unexpected timeout')),
        onError: (error) => resolve(error.code),
      });
    });
  assert.equal(await load(false), 403);
  assert.equal(download.mock.callCount(), 0);
  assert.equal(await load(true), 403);
  assert.equal(download.mock.callCount(), 1);
  download.mock.mockImplementation(async () => {
    throw new Error('Peer disconnected');
  });
  assert.equal(await load(true), 403);
  assert.equal(http.mock.callCount(), 3);
  assert.deepEqual(requested, [url, url, url]);
});
