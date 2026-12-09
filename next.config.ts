import type { NextConfig } from 'next';

// Self-hosted build (Node standalone behind nginx at /payroll). Matches the production
// config: standalone output, basePath and assetPrefix from
// NEXT_PUBLIC_BASE_PATH, no x-powered-by header.
const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? '').replace(/\/+$/, '');

const nextConfig: NextConfig = {
  basePath,
  assetPrefix: basePath || undefined,
  output: 'standalone',
  poweredByHeader: false,
  serverExternalPackages: ['better-sqlite3', 'pg'],
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
};

export default nextConfig;
