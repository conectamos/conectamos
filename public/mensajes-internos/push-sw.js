/* global self, clients */

const chatPath = "/mensajes-internos";

function hasForegroundAudio(client) {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const finish = ready => {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(ready);
    };
    const timeout = setTimeout(() => finish(false), 200);
    channel.port1.onmessage = event => finish(event.data === true);
    try {
      client.postMessage({ type: "internal-chat-audio-status" }, [channel.port2]);
    } catch {
      channel.port2.close();
      finish(false);
    }
  });
}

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
  event.waitUntil(clients.matchAll({ type: "window" }).catch(() => []).then(async open => {
    const visibleChats = open.filter(client => client.visibilityState === "visible" && new URL(client.url).pathname === chatPath);
    const audioReady = await Promise.all(visibleChats.map(hasForegroundAudio));
    return self.registration.showNotification("Mensajes internos · CONECTAMOS", {
      body: "Tienes un mensaje interno nuevo.",
      icon: "/branding/conectamos-logo.png",
      tag: `internal-message-${messageId}`,
      // If the app cannot chime, let the system use the device's normal alert settings.
      ...(audioReady.some(Boolean) ? { silent: true } : {}),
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
