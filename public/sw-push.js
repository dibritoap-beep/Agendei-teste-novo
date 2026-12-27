// Handlers para Web Push em Segundo Plano e Notificações no AGENDEI
self.addEventListener('push', (event) => {
  let data = {
    title: 'AGENDEI - Alerta de Compromisso',
    body: 'Você tem um compromisso na sua agenda!',
    callAlert: false,
    url: '/'
  };

  if (event.data) {
    try {
      data = Object.assign(data, event.data.json());
    } catch (e) {
      data.body = event.data.text() || data.body;
    }
  }

  const isCall = !!data.callAlert || data.type === 'CALL';
  const uniqueTag =
    data.tag ||
    (data.appointmentId
      ? `agendei-${data.appointmentId}-${data.kind || 'due'}`
      : `agendei-${isCall ? 'call' : 'reminder'}-${Date.now()}`);

  const notificationOptions = {
    body: data.body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: uniqueTag,
    renotify: true,
    silent: false,
    vibrate: isCall ? [600, 200, 600, 200, 600, 200, 1000] : [300, 150, 300],
    requireInteraction: true,
    timestamp: Date.now(),
    data: {
      url: data.url || (isCall ? `/?call=true&title=${encodeURIComponent(data.title)}` : '/'),
      callAlert: isCall,
      appointmentId: data.appointmentId
    },
    actions: isCall ? [
      { action: 'answer', title: '📞 Atender Chamada' },
      { action: 'open', title: 'Ver Detalhes' }
    ] : [
      { action: 'open', title: 'Abrir Agenda' }
    ]
  };

  event.waitUntil(
    self.registration.showNotification(data.title, notificationOptions).catch(() =>
      self.registration.showNotification(data.title, {
        body: data.body,
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        tag: uniqueTag,
        data: notificationOptions.data
      })
    )
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        let applicationServerKey = event.oldSubscription?.options?.applicationServerKey;
        if (!applicationServerKey) {
          const keyRes = await fetch('/api/push-vapid-public-key', { cache: 'no-store' });
          if (keyRes.ok) {
            const keyData = await keyRes.json();
            if (keyData?.publicKey) {
              const base64 = (keyData.publicKey + '='.repeat((4 - (keyData.publicKey.length % 4)) % 4))
                .replace(/-/g, '+')
                .replace(/_/g, '/');
              const raw = atob(base64);
              const bytes = new Uint8Array(raw.length);
              for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
              applicationServerKey = bytes;
            }
          }
        }
        if (!applicationServerKey) return;
        const newSub = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey
        });
        await fetch('/api/push-subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subscription: newSub.toJSON ? newSub.toJSON() : newSub })
        });
      } catch (err) {
        console.warn('Falha ao renovar assinatura Push em segundo plano:', err);
      }
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = event.notification.data || {};
  let targetUrl = notifData.url || '/';

  if (event.action === 'answer' || notifData.callAlert) {
    targetUrl = targetUrl.includes('call=true') ? targetUrl : `/?call=true`;
  }

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
      for (const client of clientList) {
        if ('focus' in client && client.url && client.url.includes(self.location.origin)) {
          try {
            if ('navigate' in client) {
              await client.navigate(targetUrl);
            }
          } catch (_) {}
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});

self.addEventListener('message', (event) => {
  if (!event.data) return;

  if (event.data.type === 'SHOW_NOTIFICATION') {
    const { title, body, tag, callAlert, timestamp, url } = event.data;
    const isCall = !!callAlert;

    // Se o alarme possui timestamp futuro e o navegador não suporta TimestampTrigger nativo,
    // NÃO disparar imediatamente! O servidor enviará o push no momento exato agendado.
    if (timestamp && timestamp > Date.now()) {
      if ('showTrigger' in Notification.prototype && typeof TimestampTrigger !== 'undefined') {
        try {
          const options = {
            body: body || 'Você tem um compromisso agendado!',
            icon: '/icon-192.png',
            badge: '/icon-192.png',
            tag: tag || (isCall ? 'agendei-call-alert' : 'agendei-reminder'),
            vibrate: isCall ? [600, 200, 600, 200, 600, 200, 1000] : [300, 150, 300],
            requireInteraction: true,
            showTrigger: new TimestampTrigger(timestamp),
            data: {
              url: url || (isCall ? `/?call=true&title=${encodeURIComponent(title || '')}` : '/'),
              callAlert: isCall
            }
          };
          self.registration.showNotification(title || 'AGENDEI - Lembrete', options);
        } catch (e) {
          console.warn('TimestampTrigger não suportado, aguardando push do servidor:', e);
        }
      }
      // Não executa showNotification se o alarme for no futuro!
      return;
    }

    // Disparo imediato apenas quando explicitamente solicitado no momento presente
    const options = {
      body: body || 'Você tem um compromisso agendado!',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: tag || (isCall ? 'agendei-call-alert' : 'agendei-reminder'),
      renotify: true,
      silent: false,
      vibrate: isCall ? [600, 200, 600, 200, 600, 200, 1000] : [300, 150, 300],
      requireInteraction: true,
      timestamp: Date.now(),
      data: {
        url: url || (isCall ? `/?call=true&title=${encodeURIComponent(title || '')}` : '/'),
        callAlert: isCall
      },
      actions: isCall ? [
        { action: 'answer', title: '📞 Atender Chamada' },
        { action: 'open', title: 'Ver Detalhes' }
      ] : [
        { action: 'open', title: 'Abrir Agenda' }
      ]
    };

    self.registration.showNotification(title || 'AGENDEI - Lembrete', options);
  }
});
