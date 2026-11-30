import type { NextConfig } from 'next';
import { serverEnv } from './src/shared/config/server-env';

const config: NextConfig = {
  output: 'standalone',
  transpilePackages: ['@docs/shared'],
  poweredByHeader: false,
  // Linting (including the layer rules) runs from the repository root in CI.
  eslint: { ignoreDuringBuilds: true },
  reactStrictMode: true,
  rewrites: async () => [
    { source: '/api/:path*', destination: `${serverEnv.API_INTERNAL_URL}/api/:path*` },
    { source: '/socket.io/:path*', destination: `${serverEnv.API_INTERNAL_URL}/socket.io/:path*` },
  ],
  // The monorepo root is traced so the standalone build includes workspace packages.
  outputFileTracingRoot: new URL('../..', import.meta.url).pathname,
};

export default config;
