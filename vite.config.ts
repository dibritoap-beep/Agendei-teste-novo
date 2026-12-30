import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(() => {
    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
        hmr: false,
        ws: false as const,
      },
      envPrefix: ['VITE_', 'API_KEY'],
      plugins: [
        react(),
        tailwindcss(),
        VitePWA({
          registerType: 'autoUpdate',
          includeManifestIcons: false,
          includeAssets: ['manifest.json'],
          manifest: {
            id: '/',
            name: "Agendei - Assistente Executivo",
            short_name: "Agendei",
            description: "Agenda Inteligente e Transcrição de Reuniões com IA",
            lang: "pt-BR",
            theme_color: "#0A1931",
            background_color: "#0A1931",
            display: "standalone",
            orientation: "portrait",
            start_url: "/",
            scope: "/",
            categories: ["productivity", "business", "utilities"],
            icons: [
              {
                src: "/icon-192.png",
                sizes: "192x192",
                type: "image/png",
                purpose: "any"
              },
              {
                src: "/icon-512.png",
                sizes: "512x512",
                type: "image/png",
                purpose: "any"
              },
              {
                src: "/icon-512-maskable.png",
                sizes: "512x512",
                type: "image/png",
                purpose: "maskable"
              }
            ]
          },
          workbox: {
            maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
            cleanupOutdatedCaches: true,
            skipWaiting: true,
            clientsClaim: true,
            importScripts: ['/sw-push.js'],
            globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
            globIgnores: ['server.cjs', 'server.cjs.map', '_routes.json', '_headers'],
            navigateFallback: null,
            runtimeCaching: [
              {
                urlPattern: ({ request, url }) =>
                  (request.mode === 'navigate' || url.pathname === '/') &&
                  !url.pathname.startsWith('/api/') &&
                  !url.pathname.startsWith('/manifest.') &&
                  !url.pathname.startsWith('/sw'),
                handler: 'NetworkFirst',
                options: {
                  cacheName: 'agendei-pages',
                  networkTimeoutSeconds: 4,
                  precacheFallback: {
                    fallbackURL: 'index.html'
                  },
                  cacheableResponse: {
                    statuses: [0, 200]
                  },
                  expiration: {
                    maxEntries: 10,
                    maxAgeSeconds: 60 * 60 * 24 * 7
                  }
                }
              },
              {
                urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
                handler: 'CacheFirst',
                options: {
                  cacheName: 'google-fonts-cache',
                  expiration: {
                    maxEntries: 10,
                    maxAgeSeconds: 60 * 60 * 24 * 365
                  },
                  cacheableResponse: {
                    statuses: [0, 200]
                  }
                }
              },
              {
                urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
                handler: 'CacheFirst',
                options: {
                  cacheName: 'gstatic-fonts-cache',
                  expiration: {
                    maxEntries: 10,
                    maxAgeSeconds: 60 * 60 * 24 * 365
                  },
                  cacheableResponse: {
                    statuses: [0, 200]
                  }
                }
              }
            ]
          },
          devOptions: {
            enabled: false,
            type: 'classic'
          }
        })
      ],
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});
