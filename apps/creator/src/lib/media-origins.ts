export function allowedOrigin(value: string | undefined) {
  if (!value) return '';
  const url = URL.parse(value);
  if (!url || url.username || url.password) return '';
  if (url.protocol === 'https:') return url.origin;
  if (
    url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
    return url.origin;
  return '';
}

export function coverOrigins() {
  const media = allowedOrigin(process.env.MEDIA_PUBLIC_BASE_URL);
  // Some installations advertise the media gateway only as the upload relay.
  return new Set(
    [
      media,
      allowedOrigin(process.env.UPLOAD_RELAY_PUBLIC_BASE_URL),
      media ? '' : allowedOrigin(process.env.S3_PUBLIC_ENDPOINT),
    ].filter(Boolean),
  );
}
