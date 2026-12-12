import path from 'node:path'
import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // Self-contained server for the container image (apps/docs/Dockerfile).
  output: 'standalone',
  // Trace from the monorepo root so the workspace packages (@aspiralabs/ui) land in the bundle.
  outputFileTracingRoot: path.join(__dirname, '../..'),
  // lib/docs.ts reads the package's MDX and package.json by a computed path, which
  // the tracer cannot follow. Pages not prerendered at build still need them.
  outputFileTracingIncludes: {
    '/**': ['./node_modules/@aspiralabs/ui/package.json', './node_modules/@aspiralabs/ui/docs/**/*.mdx'],
  },
}

export default nextConfig
