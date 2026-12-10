import path from 'node:path';
import type { NextConfig } from 'next';

const pdfjsTrace = [
  './node_modules/pdfjs-dist/package.json',
  './node_modules/pdfjs-dist/legacy/build/**/*',
  './node_modules/pdfjs-dist/build/**/*',
  './node_modules/pdfjs-dist/cmaps/**/*',
  './node_modules/pdfjs-dist/standard_fonts/**/*',
  '../../node_modules/pdfjs-dist/package.json',
  '../../node_modules/pdfjs-dist/legacy/build/**/*',
  '../../node_modules/pdfjs-dist/build/**/*',
  '../../node_modules/pdfjs-dist/cmaps/**/*',
  '../../node_modules/pdfjs-dist/standard_fonts/**/*',
];

const nextConfig: NextConfig = {
  serverExternalPackages: ['@course-notes/core', 'pdfjs-dist'],
  output:
    process.env.DOCKER_BUILD === '1' || process.env.TRACENOTE_STANDALONE === '1'
      ? 'standalone'
      : undefined,
  outputFileTracingRoot: path.resolve(import.meta.dirname, '..', '..'),
  outputFileTracingIncludes: {
    '/**': pdfjsTrace,
  },
  webpack: (config) => {
    config.resolve.alias = { ...(config.resolve.alias ?? {}), canvas: false };
    return config;
  },
};

export default nextConfig;
