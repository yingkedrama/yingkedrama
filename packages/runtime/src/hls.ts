export function hlsSegments(playlist: string) {
  // Generated VOD lists contain one segment URI per EXTINF, with possible key tags in between.
  let duration = 0;
  const segments: { file: string; duration: number }[] = [];
  for (const line of playlist.split(/\r?\n/)) {
    const timing = /^#EXTINF:(\d+(?:\.\d+)?),/.exec(line);
    if (timing) duration = Number(timing[1]);
    else if (/^seg\d{5}\.ts$/.test(line) && duration > 0) {
      segments.push({ file: line, duration });
      duration = 0;
    }
  }
  return segments;
}

export function hlsStartSegment(playlist: string, positionMs: number) {
  const segments = hlsSegments(playlist);
  let end = 0;
  for (const segment of segments) {
    end += segment.duration * 1000;
    if (positionMs < end) return segment.file;
  }
  return segments.at(-1)?.file ?? null;
}

export function hlsRates(playlist: string, sizes: readonly number[]) {
  const durations = hlsSegments(playlist).map(({ duration }) => duration);
  const target = Number(
    /^#EXT-X-TARGETDURATION:(\d+)\r?$/m.exec(playlist)?.[1],
  );
  if (durations.length !== sizes.length || !durations.length || !(target > 0))
    return null;
  let peak = 0;
  let totalBits = 0;
  let totalSeconds = 0;
  for (let i = 0; i < sizes.length; i++) {
    totalBits += (sizes[i] ?? 0) * 8;
    totalSeconds += durations[i] ?? 0;
    let bits = 0;
    let seconds = 0;
    for (let j = i; j < sizes.length; j++) {
      bits += (sizes[j] ?? 0) * 8;
      seconds += durations[j] ?? 0;
      if (seconds > target * 1.5) break;
      if (seconds >= target * 0.5) peak = Math.max(peak, bits / seconds);
    }
  }
  const average = Math.ceil(totalBits / totalSeconds);
  return [Math.max(average, Math.ceil(peak)), average] as const;
}

export function hlsVariantRates(
  high: string,
  low: string,
  highSizes: readonly number[],
  lowSizes: readonly number[],
) {
  const main = hlsRates(high, highSizes);
  const economy = hlsRates(low, lowSizes);
  if (
    !main ||
    !economy ||
    economy[0] >= main[0] ||
    economy[1] >= main[1] ||
    main[0] > 2147483647
  )
    return null;
  const highTimeline = hlsSegments(high);
  const lowTimeline = hlsSegments(low);
  if (
    highTimeline.length !== lowTimeline.length ||
    high.match(/^#EXT-X-TARGETDURATION:\d+/m)?.[0] !==
      low.match(/^#EXT-X-TARGETDURATION:\d+/m)?.[0] ||
    !highTimeline.every(
      (segment, i) =>
        Math.abs(segment.duration - (lowTimeline[i]?.duration ?? 0)) < 0.001,
    )
  )
    return null;
  return [...main, ...economy];
}

export function hlsMaster(rates: readonly number[] | null, preferLow: boolean) {
  const high =
    rates?.[0] && rates[1]
      ? `#EXT-X-STREAM-INF:BANDWIDTH=${rates[0]},AVERAGE-BANDWIDTH=${rates[1]}\nindex.m3u8\n`
      : '#EXT-X-STREAM-INF:BANDWIDTH=1800000\nindex.m3u8\n';
  const low =
    rates?.[2] && rates[3]
      ? `#EXT-X-STREAM-INF:BANDWIDTH=${rates[2]},AVERAGE-BANDWIDTH=${rates[3]}\n480p.m3u8\n`
      : '';
  return '#EXTM3U\n' + (preferLow ? low + high : high + low);
}
