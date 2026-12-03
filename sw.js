/* Daily Work Planner Service Worker for Background & Website-Closed Push Notifications */

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Daily Work Planner Reminder',
    body: 'You have a scheduled task or meeting now.',
    tag: 'daily-planner-reminder',
    url: './index.html',
    data: {},
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch (e) {
      try {
        payload.body = event.data.text();
      } catch (err) {
        // fallback to default body
      }
    }
  }

  const options = {
    body: payload.body,
    icon: './images/happy.svg',
    badge: './images/happy.svg',
    tag: payload.tag || 'daily-planner-reminder',
    renotify: true,
    requireInteraction: true,
    data: {
      url: payload.url || './index.html',
      ...(payload.data || {}),
    },
    actions: [
      { action: 'open', title: 'Open Planner' },
    ],
  };

  event.waitUntil(
    self.registration.showNotification(payload.title, options)
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || './index.html';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return null;
    })
  );
});

// Handle rotated or expired browser push subscriptions seamlessly
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    try {
      const appServerKey = event.oldSubscription && event.oldSubscription.options
        ? event.oldSubscription.options.applicationServerKey
        : null;
      if (!appServerKey) return;

      const newSub = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey,
      });

      const subJson = newSub.toJSON ? newSub.toJSON() : JSON.parse(JSON.stringify(newSub));
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientList) {
        client.postMessage({
          type: 'PUSH_SUBSCRIPTION_CHANGED',
          oldEndpoint: event.oldSubscription ? event.oldSubscription.endpoint : null,
          subscription: subJson,
        });
      }
    } catch (err) {
      console.warn('Service worker pushsubscriptionchange handling failed:', err);
    }
  })());
});
