import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// The PWA service worker caches the app shell so the POS reloads and keeps selling with no internet.
export default defineConfig({
  // which build a reported fault came from: the commit on the host, the day otherwise
  define: { __APP_VERSION__: JSON.stringify((process.env.CF_PAGES_COMMIT_SHA || '').slice(0, 7) || new Date().toISOString().slice(0, 10)) },
  // preview from any device: the browser talks to /sb on the app's own address and the dev server forwards it to Supabase
  server: {
    allowedHosts: true,
    proxy: { '/sb': { target: process.env.SUPABASE_PROXY_TARGET || 'http://127.0.0.1:54321', changeOrigin: true, ws: true, rewrite: (p) => p.replace(/^\/sb/, '') } },
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'Z Trust',
        short_name: 'Z Trust',
        description: 'POS, store, inventory and books in one place',
        theme_color: '#2346D8',
        background_color: '#F3F5F9',
        display: 'standalone',
        icons: [{ src: 'favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
      workbox: {
        navigateFallback: '/index.html',
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        // every language is kept on the device, so a till that starts without internet opens in its own language
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com',
            handler: 'CacheFirst',
            options: { cacheName: 'fonts', expiration: { maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 365 } },
          },
        ],
      },
    }),
  ],
})
