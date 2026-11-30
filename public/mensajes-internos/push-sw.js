/* global self, clients */

const chatPath = "/mensajes-internos";

self.addEventListener("install", event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", event => {
  event.waitUntil(clients.claim());
});

self.addEventListener("push", event => {
  let messageId;
  try { messageId = event.data?.json()?.messageId; } catch { return; }
  if (typeof messageId !== "string" || !/^[a-f0-9-]{36}$/i.test(messageId)) return;
  event.waitUntil(clients.matchAll({ type: "window" }).then(open => {
    const chatVisible = open.some(client => client.visibilityState === "visible" && new URL(client.url).pathname === chatPath);
    return self.registration.showNotification("Mensajes internos · CONECTAMOS", {
      body: "Tienes un mensaje interno nuevo.",
      icon: "/branding/conectamos-logo.png",
      tag: `internal-message-${messageId}`,
      silent: chatVisible,
    });
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(open => {
    const chat = open.find(client => new URL(client.url).pathname === chatPath);
    return chat ? chat.focus() : clients.openWindow(chatPath);
  }));
});
