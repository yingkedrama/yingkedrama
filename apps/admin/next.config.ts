import type { NextConfig } from 'next';
const config: NextConfig = {
  reactStrictMode: true,
  // The production reverse proxy adds a slash to /uploads. Do not redirect it back.
  skipTrailingSlashRedirect: true,
  outputFileTracingRoot: process.cwd() + '/../..',
  output: 'standalone',
  productionBrowserSourceMaps: false,
  agentRules: false,
  transpilePackages: [
    '@shortvideo/cast-editor',
    '@shortvideo/cover-cropper',
    '@shortvideo/contracts',
  ],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
};
export default config;
