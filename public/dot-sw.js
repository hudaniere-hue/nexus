// Aucun cache, interception réseau ou historique des alertes.
self.addEventListener('push', (event) => {
  event.waitUntil(
    self.registration.showNotification('Dot · NEXUS', {
      body: 'Une mise à jour t’attend dans Dot.',
      icon: '/nexus-icon.png',
      tag: 'nexus-dot',
      lang: 'fr',
    }),
  );
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const address = new URL('/#/dot', self.location.origin).href;
      const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const dot = pages.find((page) => page.url === address);
      if (dot) await dot.focus();
      else await self.clients.openWindow(address);
    })(),
  );
});
