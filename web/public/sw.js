// The desk's notifications on this device: shows the one the engine sent, and brings the desk up on what it is about
// when it is touched (read by useNoticeTarget). It caches nothing and answers no request.
addEventListener('install', () => skipWaiting());
addEventListener('activate', (event) => event.waitUntil(clients.claim()));

const pages = () => clients.matchAll({ type: 'window', includeUncontrolled: true });

addEventListener('push', (event) => {
  const { title, body, tag, open } = event.data.json();
  // Always shown, as the browsers ask of a push; without a sound while the desk is on screen, which tells it itself.
  const show = (desks) => registration.showNotification(title, { body, tag, icon: '/icon-192.png', data: open, silent: desks.some((desk) => desk.visibilityState === 'visible') });
  event.waitUntil(pages().then(show));
});

addEventListener('notificationclick', (event) => {
  const { notification } = event;
  notification.close();
  event.waitUntil(
    pages().then(async ([desk]) => {
      if (!desk) return clients.openWindow(`/?open=${encodeURIComponent(JSON.stringify(notification.data))}`);
      // A page this worker controls, not a window: it takes no target origin.
      // oxlint-disable-next-line unicorn/require-post-message-target-origin
      desk.postMessage({ open: notification.data });
      await desk.focus();
    }),
  );
});
