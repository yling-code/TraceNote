import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['@course-notes/core', 'pdfjs-dist'],
  output: process.env.DOCKER_BUILD === '1' ? 'standalone' : undefined,
  webpack: (config) => {
    config.resolve.alias = { ...(config.resolve.alias ?? {}), canvas: false };
    return config;
  },
};

export default nextConfig;
