import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      // Include icons in the precache
      includeAssets: ['favicon.svg', 'icons/icon-192.png', 'icons/icon-512.png'],
      manifest: {
        name: 'SLStream',
        short_name: 'SLStream',
        description: 'SLStream - Sri Lankan & international live TV. Favorites, search, categories, HLS playback.',
        theme_color: '#0b0b0b',
        background_color: '#0b0b0b',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: '/icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        // Cache app shell: JS/CSS chunks, HTML, fonts, SVGs, local images
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // Never cache stream URLs, m3u8 playlists, or external API calls
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/api\//, /\.m3u8$/, /\.ts$/],
        runtimeCaching: [
          {
            // Channel logos (remote images): show the cached copy immediately and
            // refresh it in the background. Network-first made every visit wait
            // on hundreds of third-party image hosts before painting a logo.
            urlPattern: /^https?:\/\/.*\.(png|jpg|jpeg|svg|webp|gif)(\?.*)?$/i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'channel-logos',
              expiration: {
                maxEntries: 300,
                maxAgeSeconds: 60 * 60 * 24 * 14, // 14 days
                purgeOnQuotaError: true,
              },
              // Cross-origin <img> responses are opaque (status 0)
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  build: {
    // Raise chunk warning threshold (channel data is intentionally large)
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        /**
         * manualChunks - keep react + react-dom ALWAYS together in one chunk.
         * Splitting them apart causes duplicate React instances and broken hooks.
         * Only split unrelated heavy vendor libs (hls.js, framer-motion, etc.).
         */
        manualChunks(id) {
          // Channel catalog + nightly health status change every day. Keeping
          // them in their own chunk means the daily deploy only invalidates
          // this file, not React and the rest of the app code.
          if (id.includes('/src/lib/multipleChannelData') || id.includes('/src/lib/streamStatus')) {
            return 'channels'
          }

          if (!id.includes('node_modules')) return

          // React runtime + router: one long-lived vendor chunk (react and
          // react-dom stay together, see note above)
          if (/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler)\//.test(id)) {
            return 'vendor'
          }

          // hls.js is ~500 kB - isolate so it only loads on the Player page
          if (id.includes('hls.js')) return 'player'

          // lucide icons ~11 kB - separate cached chunk
          if (id.includes('lucide-react')) return 'ui'

          // zustand ~2.5 kB - keep with react-router in a shared vendor chunk
          // react + react-dom MUST stay in the same chunk (default vendor)
          // so we do NOT split them here - let Vite handle them automatically
        },
      },
    },
  },
})
