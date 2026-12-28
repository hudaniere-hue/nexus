// Aucun cache et aucun texte venu du réseau : l'alerte choisit parmi ces phrases.
const phrases = {
  attente: ['Un agent attend ta réponse.', ' points attendent ta réponse ou ton attention.'],
  probleme: ['Un agent est bloqué ou s’est arrêté.', ' points demandent ton attention.'],
  fin: ['Un travail que tu suis est terminé.', ' travaux que tu suis sont terminés.'],
  rappel: ['Tu as un rappel.', ' rappels t’attendent.'],
  bilan: ['Ton bilan est prêt, un point à voir.', ' points à voir dans ton bilan.'],
  depart: ['C’est bientôt l’heure de partir.', ''],
  essai: ['Les alertes fonctionnent sur cet appareil.', ''],
};
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('push', (event) => {
  let body = 'Du nouveau dans Dot.';
  try {
    const { categorie, n } = event.data.json();
    if (Object.hasOwn(phrases, categorie)) {
      const [une, plusieurs] = phrases[categorie];
      body = categorie === 'bilan' && n === 0 ? 'Ton bilan est prêt, personne ne t’attend.' : Number.isInteger(n) && n > 1 && n < 1000 && plusieurs ? n + plusieurs : une;
    }
  } catch {}
  // iOS retire l'abonnement si une alerte reçue n'affiche rien : toujours montrer quelque chose.
  event.waitUntil(self.registration.showNotification('Dot', { body, icon: '/nexus-icon.png', tag: 'dot', renotify: true, lang: 'fr' }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const page = pages.find((p) => new URL(p.url).pathname.startsWith('/m/'));
      if (page) return page.focus();
      return self.clients.openWindow('/m/index.html');
    })(),
  );
});
