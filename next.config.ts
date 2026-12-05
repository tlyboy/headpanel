import type { NextConfig } from 'next'
import createNextIntlPlugin from 'next-intl/plugin'

const withNextIntl = createNextIntlPlugin('./i18n/request.ts')

const rawBasePath = process.env.HEADPANEL_BASE_PATH?.trim() ?? ''
if (
  rawBasePath &&
  (!rawBasePath.startsWith('/') || rawBasePath === '/' || rawBasePath.endsWith('/'))
) {
  throw new Error('HEADPANEL_BASE_PATH must start with / and must not end with /')
}

const nextConfig: NextConfig = {
  experimental: {
    agentFeedback: true,
    optimizePackageImports: ['simple-icons'],
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
  agentRules: false,
  compress: false,
  reactCompiler: true,
  basePath: rawBasePath,
}

export default withNextIntl(nextConfig)
