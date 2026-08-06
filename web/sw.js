const CACHE_NAME = "lumos-shell-v3";
const APP_SHELL_URLS = ["/", "/offline.html", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/sounds/woohoo.mp3"];
const FONT_URLS = [
  "/fonts/heebo-hebrew-400.woff2",
  "/fonts/heebo-hebrew-500.woff2",
  "/fonts/heebo-hebrew-700.woff2",
  "/fonts/heebo-hebrew-800.woff2",
  "/fonts/heebo-latin-400.woff2",
  "/fonts/heebo-latin-500.woff2",
  "/fonts/heebo-latin-700.woff2",
  "/fonts/heebo-latin-800.woff2",
  "/fonts/space-grotesk-latin-500.woff2",
  "/fonts/space-grotesk-latin-700.woff2",
];
const REMINDER_TAG = "lumos-next-reminder";
const REMINDER_SYNC_MESSAGE_TYPE = "lumos:reminder-sync";
const REMINDER_CLEAR_MESSAGE_TYPE = "lumos:reminder-clear";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        await cache.addAll(APP_SHELL_URLS);
        // Fonts are precached best-effort so one missing file never blocks install.
        await Promise.allSettled(FONT_URLS.map((url) => cache.add(url)));
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      clearOldCaches(),
      self.clients.claim(),
    ]),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") {
    return;
  }

  const requestUrl = new URL(event.request.url);

  if (requestUrl.origin !== self.location.origin) {
    return;
  }

  if (event.request.mode === "navigate") {
    event.respondWith(handleNavigationRequest(event.request));
    return;
  }

  if (
    requestUrl.pathname.startsWith("/assets/") ||
    requestUrl.pathname.startsWith("/fonts/") ||
    requestUrl.pathname.startsWith("/sounds/") ||
    APP_SHELL_URLS.includes(requestUrl.pathname)
  ) {
    event.respondWith(handleStaticAssetRequest(event.request));
  }
});

self.addEventListener("message", (event) => {
  if (!event.data || typeof event.data !== "object") {
    return;
  }

  if (event.data.type === REMINDER_SYNC_MESSAGE_TYPE) {
    event.waitUntil(syncScheduledReminder(event.data.reminder ?? null));
    return;
  }

  if (event.data.type === REMINDER_CLEAR_MESSAGE_TYPE) {
    event.waitUntil(clearScheduledReminder());
  }
});

self.addEventListener("notificationclick", (event) => {
  const action = event.action;
  const data = event.notification.data ?? {};

  event.notification.close();

  if (action === "log-outside") {
    event.waitUntil(handleQuickLog(data));
    return;
  }

  event.waitUntil(openAppWindow(data.url ?? "/"));
});

// Log a "pee · outside · now" event straight from the reminder notification,
// without opening the app. Reads the API base URL from the notification data.
async function handleQuickLog(data) {
  const apiBaseUrl = data && data.apiBaseUrl;
  const quickEvent = (data && data.quickEvent) || { eventType: "pee", location: "outside" };

  if (!apiBaseUrl) {
    return openAppWindow((data && data.url) || "/");
  }

  try {
    const response = await fetch(`${apiBaseUrl}/events`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(quickEvent),
    });

    if (!response.ok) {
      throw new Error(`status ${response.status}`);
    }

    await self.registration.showNotification("נשמר בלומוס 🐾", {
      body: "פיפי בחוץ נרשם ליומן.",
      tag: "lumos-quick-confirm",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      data: { url: (data && data.url) || "/" },
    });
  } catch {
    await self.registration.showNotification("לא הצלחנו לשמור", {
      body: "פתחו את לומוס כדי לרשום את היציאה.",
      tag: "lumos-quick-error",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      data: { url: (data && data.url) || "/" },
    });
  }
}

async function clearOldCaches() {
  const cacheKeys = await caches.keys();

  await Promise.all(
    cacheKeys
      .filter((key) => key !== CACHE_NAME)
      .map((key) => caches.delete(key)),
  );
}

async function handleNavigationRequest(request) {
  try {
    const response = await fetch(request);
    const cache = await caches.open(CACHE_NAME);

    cache.put(request, response.clone());

    return response;
  } catch {
    return (await caches.match(request)) ?? (await caches.match("/")) ?? (await caches.match("/offline.html"));
  }
}

async function handleStaticAssetRequest(request) {
  const cachedResponse = await caches.match(request);

  if (cachedResponse) {
    void refreshCachedAsset(request);
    return cachedResponse;
  }

  return refreshCachedAsset(request);
}

async function refreshCachedAsset(request) {
  const response = await fetch(request);
  const cache = await caches.open(CACHE_NAME);

  cache.put(request, response.clone());

  return response;
}

async function syncScheduledReminder(reminder) {
  await clearScheduledReminder();

  if (!reminder) {
    return;
  }

  if (!supportsNotificationTriggers()) {
    return;
  }

  if (reminder.notifyAt <= Date.now()) {
    return;
  }

  await self.registration.showNotification(reminder.title, {
    body: reminder.body,
    tag: REMINDER_TAG,
    renotify: false,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    timestamp: reminder.notifyAt,
    actions: [
      { action: "log-outside", title: "רשמתי · בחוץ" },
      { action: "open", title: "פתח" },
    ],
    data: {
      startsAt: reminder.startsAt,
      url: reminder.url,
      apiBaseUrl: reminder.apiBaseUrl ?? null,
      quickEvent: reminder.quickEvent ?? { eventType: "pee", location: "outside" },
    },
    showTrigger: new TimestampTrigger(reminder.notifyAt),
  });
}

async function clearScheduledReminder() {
  const notifications = await getTrackedNotifications();

  notifications.forEach((notification) => notification.close());
}

async function getTrackedNotifications() {
  try {
    return await self.registration.getNotifications({
      tag: REMINDER_TAG,
      includeTriggered: true,
    });
  } catch {
    return self.registration.getNotifications({
      tag: REMINDER_TAG,
    });
  }
}

function supportsNotificationTriggers() {
  return typeof Notification !== "undefined" && typeof TimestampTrigger !== "undefined" && "showTrigger" in Notification.prototype;
}

async function openAppWindow(targetUrl) {
  const resolvedUrl = new URL(targetUrl, self.location.origin).href;
  const windowClients = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });

  for (const client of windowClients) {
    if ("focus" in client) {
      await client.navigate(resolvedUrl).catch(() => undefined);
      return client.focus();
    }
  }

  return self.clients.openWindow(resolvedUrl);
}
