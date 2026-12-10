// Phone alerts: shows what the back end pushes and opens that conversation when tapped. It caches nothing,
// so the page always comes from the server. Registered only on a phone, from the Phone alerts screen.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// only a conversation can be opened from an alert
const conversation = (hash) => (/^#\/(channel|dm)\/[0-9A-Za-z]+$/.test(hash || '') ? hash : '');

// an iPhone withdraws the permission when a push shows nothing, so every push shows an alert
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data.json() || {}; } catch (e) { /* unreadable: still say that something came */ }
  event.waitUntil(self.registration.showNotification(data.title || 'MeshChat', {
    body: data.body || '', tag: data.tag || 'meshchat', icon: 'icon-192.png', data: { hash: conversation(data.hash) } }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const hash = conversation(event.notification.data && event.notification.data.hash);
  event.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((c) => c.url.startsWith(self.registration.scope));
    if (!open) { await self.clients.openWindow(self.registration.scope + hash); return; }
    try { await open.focus(); } catch (e) { /* the phone brings it forward by itself */ }
    if (hash) open.postMessage({ type: 'open', hash });
  })());
});
