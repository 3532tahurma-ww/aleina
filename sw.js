'use strict';

// Bump VERSION on every release: files are served cache-first, so users only
// get changes when this file changes.
const VERSION = 'aleina-v4';
const FILES = [
  './',
  'index.html',
  'style.css',
  'js/app.js',
  'js/engine.js',
  'js/cutout.js',
  'manifest.webmanifest',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const key of await caches.keys())
      if (key.startsWith('aleina-') && key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', e => { if (e.data === 'activate') self.skipWaiting(); });

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const target = e.request.mode === 'navigate' ? 'index.html' : e.request;
    return (await cache.match(target, { ignoreSearch: true })) || fetch(e.request);
  })());
});
