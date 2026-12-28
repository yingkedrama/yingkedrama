import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export async function probeApkRelay(root, brand) {
  const download = brand.media.replace(/^media\./, 'download.');
  const hosts = [brand.media, download];
  const directory = await mkdtemp(join(root, '.local/edge/apk-relay-probe-'));
  const report = {
    checkedAt: new Date().toISOString(),
    mainlandDeviceTested: false,
    samples: [],
  };
  const headersPath = join(directory, 'headers');
  const bodyPath = join(directory, 'body');
  // Signed URLs go only over stdin, never into argv, logs or the report.
  async function request(label, url, options = {}) {
    const args = [
      '--noproxy',
      '*',
      '--silent',
      '--connect-timeout',
      '5',
      '--max-time',
      String(options.full ? 90 : 25),
      '--max-filesize',
      String(options.full || options.head ? 67108864 : 1048576),
      '--dump-header',
      headersPath,
      '--output',
      bodyPath,
      '--write-out',
      '%{json}',
      '--config',
      '-',
    ];
    if (options.head) args.push('--head');
    if (options.range) args.push('--header', 'Range: ' + options.range);
    const result = spawnSync('curl', args, {
      input: 'url = ' + JSON.stringify(url) + '\n',
      encoding: 'utf8',
      timeout: options.full ? 95000 : 30000,
    });
    let metrics;
    try {
      metrics = JSON.parse(result.stdout);
    } catch {
      metrics = {};
    }
    const headers = {};
    for (const line of (
      await readFile(headersPath, 'utf8').catch(() => '')
    ).split('\n')) {
      const index = line.indexOf(':');
      const name = line.slice(0, index).toLowerCase();
      if (
        [
          'content-range',
          'content-length',
          'cache-control',
          'x-edge-download-cache',
          'x-download-relay',
          'cf-ray',
        ].includes(name)
      )
        headers[name] = line.slice(index + 1).trim();
      if (
        [
          'location',
          'x-asset-upstream',
          'x-asset-resource',
          'x-media-upstream',
        ].includes(name)
      )
        throw new Error('Private upstream metadata escaped');
    }
    const sample = {
      label,
      exit: result.status,
      status: metrics.http_code,
      seconds: metrics.time_total,
      ttfb: metrics.time_starttransfer,
      bytes: metrics.size_download,
      bytesPerSecond: metrics.speed_download,
      headers,
    };
    if (
      (options.full || options.range) &&
      result.status === 0 &&
      [200, 206].includes(metrics.http_code)
    )
      sample.sha256 = createHash('sha256')
        .update(await readFile(bodyPath))
        .digest('hex');
    report.samples.push(sample);
    console.log(JSON.stringify(sample));
    return sample;
  }
  try {
    // Lookup has a separately bounded response; never log its signed URL.
    const response = await fetch(
      brand.api +
        '/app-updates/check?versionCode=1&sdk=36&channel=direct_android',
      { signal: AbortSignal.timeout(20000) },
    );
    if (!response.ok) throw new Error('APK update lookup failed');
    const { update } = await response.json();
    if (
      !update ||
      !/^[a-f0-9]{64}$/.test(update.sha256) ||
      !Number.isSafeInteger(update.sizeBytes) ||
      update.sizeBytes > 67108864
    )
      throw new Error('Invalid APK metadata');
    const source = new URL(update.downloadUrl);
    if (
      !hosts.includes(source.host) ||
      source.protocol !== 'https:' ||
      source.search ||
      source.username ||
      source.password ||
      source.hash ||
      !/^\/app-downloads\/[a-f0-9-]{36}\/\d{10}\/[a-f0-9]{64}$/.test(
        source.pathname,
      )
    )
      throw new Error('Unexpected APK diagnostic URL');
    report.versionCode = update.versionCode;
    report.returnedOrigin = source.origin;
    const relay = 'https://' + download + source.pathname;
    let securityPassed = true;
    for (const [label, target, options, expected] of [
      ['head', relay, { head: true }, 200],
      [
        'forged',
        relay.slice(0, -1) + (relay.endsWith('0') ? '1' : '0'),
        {},
        403,
      ],
      ['expired', relay.replace(/\/[0-9]{10}\//, '/1000000000/'), {}, 403],
      ['query-rejected', relay + '?url=https://example.com', {}, 404],
      ['multi-range', relay, { range: 'bytes=0-1,4-5' }, 400],
    ]) {
      const sample = await request(label, target, options);
      securityPassed &&=
        sample.exit === 0 &&
        sample.status === expected &&
        sample.headers['cache-control'] === 'private, no-store';
    }
    for (let i = 0; i < 2; i++) {
      for (const host of hosts)
        await request(
          host + '-range-' + (i + 1),
          'https://' + host + source.pathname,
          { range: 'bytes=1048576-2097151' },
        );
    }
    const full = await request('relay-full', relay, { full: true });
    const fullBytes =
      full.exit === 0 && full.status === 200 ? await readFile(bodyPath) : null;
    const rangeDigest = fullBytes
      ? createHash('sha256')
          .update(fullBytes.subarray(1048576, 2097152))
          .digest('hex')
      : null;
    report.relayRangesPassed = report.samples
      .filter((s) => s.label.startsWith(download + '-range-'))
      .every(
        (s) =>
          s.exit === 0 &&
          s.status === 206 &&
          s.bytes === 1048576 &&
          s.headers['content-range'] ===
            `bytes 1048576-2097151/${update.sizeBytes}` &&
          s.sha256 === rangeDigest,
      );
    report.securityPassed = securityPassed;
    report.relayPassed =
      securityPassed &&
      report.relayRangesPassed &&
      full.exit === 0 &&
      full.status === 200 &&
      full.bytes === update.sizeBytes &&
      full.sha256 === update.sha256;
    if (!report.relayPassed) throw new Error('APK relay acceptance failed');
  } finally {
    await writeFile(
      join(
        root,
        '.local/edge',
        brand.id === 'ouba'
          ? 'ouba-apk-relay-acceptance.json'
          : 'apk-relay-acceptance.json',
      ),
      JSON.stringify(report, null, 2) + '\n',
      { mode: 0o600 },
    );
    await rm(directory, { recursive: true, force: true });
  }
}
