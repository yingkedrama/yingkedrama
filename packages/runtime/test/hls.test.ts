import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hlsMaster, hlsStartSegment, hlsVariantRates } from '../src/hls';

const main =
  '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg00000.ts\n#EXTINF:4,\nseg00001.ts\n#EXTINF:2,\nseg00002.ts\n#EXT-X-ENDLIST';
const low = main.replace(/seg0/g, 'seg1');

test('HLS startup prewarm selects the rendition segment at the saved time', () => {
  assert.equal(hlsStartSegment(main, 0), 'seg00000.ts');
  assert.equal(hlsStartSegment(low, 4000), 'seg10001.ts');
  assert.equal(hlsStartSegment(low, 10000), 'seg10002.ts');
  assert.equal(hlsStartSegment('#EXTM3U', 0), null);
});

test('only aligned renditions with measured peak and average rates produce an adaptive master', () => {
  const rates = hlsVariantRates(
    main,
    low,
    [500000, 800000, 50000],
    [240000, 250000, 20000],
  );
  assert.deepEqual(rates, [1600000, 1080000, 500000, 408000]);
  assert.match(
    hlsMaster(rates, true),
    /BANDWIDTH=500000,AVERAGE-BANDWIDTH=408000\n480p.m3u8\n.*\nindex.m3u8/,
  );
  assert.equal(
    hlsVariantRates(
      main,
      low.replace('#EXTINF:2,', '#EXTINF:1,'),
      [500000, 800000, 50000],
      [240000, 250000, 20000],
    ),
    null,
  );
  assert.doesNotMatch(hlsMaster(null, true), /480p/);
});
