// Service Worker de desenvolvimento / Web Push para AGENDEI
// Mantém apenas Web Push (/sw-push.js) e limpa caches antigos sem interceptar módulos/HTML em cache-first.
importScripts('/sw-push.js');

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) =>
      Promise.all(
        cacheNames
          .filter((name) => name.startsWith('agendei-cache-') || name.startsWith('workbox-precache-'))
          .map((name) => caches.delete(name))
      )
    ).then(() => self.clients.claim())
  );
});
