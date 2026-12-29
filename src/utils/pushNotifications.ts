import { Appointment } from '../types';

/**
 * Utilitários para Web Push Notifications e Alarmes em Segundo Plano no AGENDEI
 */

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding)
    .replace(/-/g, '+')
    .replace(/_/g, '/');

  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);

  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function uint8ArraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function parseAppointmentTimestamp(dateStr: string, timeStr: string): number {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateStr || '').trim());
  const timeMatch = /^(\d{1,2}):(\d{1,2})/.exec((timeStr || '09:00').trim());
  if (!dateMatch) return NaN;

  const year = parseInt(dateMatch[1], 10);
  const month = parseInt(dateMatch[2], 10) - 1;
  const day = parseInt(dateMatch[3], 10);
  const hour = timeMatch ? Math.min(23, Math.max(0, parseInt(timeMatch[1], 10))) : 9;
  const minute = timeMatch ? Math.min(59, Math.max(0, parseInt(timeMatch[2], 10))) : 0;

  return new Date(year, month, day, hour, minute, 0, 0).getTime();
}

export function formatNormalizedTime(timeStr: string): string {
  const timeMatch = /^(\d{1,2}):(\d{1,2})/.exec((timeStr || '09:00').trim());
  if (!timeMatch) return '09:00';
  const h = String(Math.min(23, Math.max(0, parseInt(timeMatch[1], 10)))).padStart(2, '0');
  const m = String(Math.min(59, Math.max(0, parseInt(timeMatch[2], 10)))).padStart(2, '0');
  return `${h}:${m}`;
}

async function waitForActivatedRegistration(): Promise<ServiceWorkerRegistration> {
  if (!('serviceWorker' in navigator)) {
    throw new Error('Navegador não suporta Service Worker');
  }

  const readyWithTimeout = (timeoutMs: number) =>
    Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);

  let registration = await readyWithTimeout(2500);
  if (!registration || !registration.active) {
    // Fallback direto para /sw.js caso o SW dev ainda não tenha ativado
    registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    if (!registration.active) {
      await new Promise<void>((resolve) => {
        const sw = registration!.installing || registration!.waiting;
        if (!sw) {
          resolve();
          return;
        }
        const timer = setTimeout(resolve, 4000);
        sw.addEventListener('statechange', () => {
          if (sw.state === 'activated') {
            clearTimeout(timer);
            resolve();
          }
        });
      });
    }
  }

  if (!registration) {
    throw new Error('Não foi possível ativar o Service Worker para notificações');
  }
  return registration;
}

async function fetchVapidPublicKey(): Promise<string> {
  const keyRes = await fetch('/api/push-vapid-public-key', { cache: 'no-store' });
  if (!keyRes.ok) {
    throw new Error('Servidor de notificações indisponível para fornecer a chave VAPID.');
  }
  const data = await keyRes.json();
  if (!data || typeof data.publicKey !== 'string' || !data.publicKey.trim()) {
    throw new Error('Chave VAPID pública ausente no servidor.');
  }
  return data.publicKey.trim();
}

export type NotificationPermissionState = NotificationPermission | 'unsupported';

let hasAttemptedInitialNotifRequest = false;

const NOTIF_PROMPTED_WEB_KEY = 'agendei_notif_prompted_web';
const NOTIF_PROMPTED_STANDALONE_KEY = 'agendei_notif_prompted_standalone';
const NOTIF_GRANTED_WEB_KEY = 'agendei_notif_granted_web';
const NOTIF_GRANTED_STANDALONE_KEY = 'agendei_notif_granted_standalone';

const isStandalonePwa = (): boolean => {
  try {
    if (typeof window === 'undefined') return false;
    return (
      window.matchMedia?.('(display-mode: standalone)')?.matches === true ||
      (window.navigator as any)?.standalone === true
    );
  } catch {
    return false;
  }
};

const getNotifPromptedKey = (): string =>
  isStandalonePwa() ? NOTIF_PROMPTED_STANDALONE_KEY : NOTIF_PROMPTED_WEB_KEY;

const getNotifGrantedKey = (): string =>
  isStandalonePwa() ? NOTIF_GRANTED_STANDALONE_KEY : NOTIF_GRANTED_WEB_KEY;

const safeNotifStorageGet = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const safeNotifStorageSet = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
};

export function getNotificationPermissionState(): NotificationPermissionState {
  try {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return 'unsupported';
    }
    const perm = Notification.permission;
    if (perm === 'granted' || perm === 'denied' || perm === 'default') {
      return perm;
    }
    return 'unsupported';
  } catch {
    return 'unsupported';
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  try {
    if (typeof window === 'undefined' || !('Notification' in window) || typeof Notification.requestPermission !== 'function') {
      return 'denied';
    }
    if (Notification.permission === 'granted') {
      safeNotifStorageSet(getNotifGrantedKey(), 'true');
      return 'granted';
    }
    const result = await new Promise<NotificationPermission>((resolve) => {
      try {
        const fallbackPerm = (): NotificationPermission => {
          const cur = getNotificationPermissionState();
          return cur === 'granted' || cur === 'denied' ? cur : 'default';
        };
        const maybePromise = Notification.requestPermission((cbPerm) => resolve(cbPerm));
        if (maybePromise && typeof (maybePromise as Promise<NotificationPermission>).then === 'function') {
          (maybePromise as Promise<NotificationPermission>).then(resolve).catch(() => resolve(fallbackPerm()));
        }
      } catch {
        const cur = getNotificationPermissionState();
        resolve(cur === 'granted' || cur === 'denied' ? cur : 'default');
      }
    });
    if (result === 'granted') {
      safeNotifStorageSet(getNotifGrantedKey(), 'true');
    }
    return result;
  } catch {
    const cur = getNotificationPermissionState();
    return cur === 'granted' || cur === 'denied' ? cur : 'default';
  }
}

export async function requestNotificationsOnFirstOpen(
  deviceId?: string
): Promise<{ permission: NotificationPermissionState; subscribed: boolean }> {
  try {
    const current = getNotificationPermissionState();
    if (current === 'unsupported') {
      return { permission: 'unsupported', subscribed: false };
    }
    if (typeof window === 'undefined' || hasAttemptedInitialNotifRequest) {
      return { permission: current, subscribed: current === 'granted' && safeNotifStorageGet('agendei_push_subscribed') === 'true' };
    }
    hasAttemptedInitialNotifRequest = true;

    if (current === 'granted') {
      safeNotifStorageSet(getNotifGrantedKey(), 'true');
      const ok = deviceId ? await ensureServerPushSubscription(deviceId) : (await registerPushNotifications(deviceId)).success;
      return { permission: 'granted', subscribed: ok };
    }
    if (current === 'denied') {
      return { permission: 'denied', subscribed: false };
    }

    const promptedKey = getNotifPromptedKey();
    if (safeNotifStorageGet(promptedKey) === 'true') {
      return { permission: current, subscribed: false };
    }

    safeNotifStorageSet(promptedKey, 'true');
    const res = await registerPushNotifications(deviceId);
    return { permission: getNotificationPermissionState(), subscribed: res.success };
  } catch {
    return { permission: getNotificationPermissionState(), subscribed: false };
  }
}

export function requestNotificationsOnInstall(
  deviceId?: string,
  onResult?: (result: { permission: NotificationPermissionState; subscribed: boolean }) => void
): void {
  try {
    const current = getNotificationPermissionState();
    if (current === 'unsupported') {
      onResult?.({ permission: 'unsupported', subscribed: false });
      return;
    }
    if (current === 'granted') {
      safeNotifStorageSet(getNotifGrantedKey(), 'true');
      void (deviceId ? ensureServerPushSubscription(deviceId) : registerPushNotifications(deviceId).then((r) => r.success))
        .then((ok) => onResult?.({ permission: 'granted', subscribed: ok }))
        .catch(() => onResult?.({ permission: 'granted', subscribed: false }));
      return;
    }
    if (current === 'denied') {
      onResult?.({ permission: 'denied', subscribed: false });
      return;
    }

    safeNotifStorageSet(getNotifPromptedKey(), 'true');
    void registerPushNotifications(deviceId)
      .then((res) => onResult?.({ permission: getNotificationPermissionState(), subscribed: res.success }))
      .catch(() => onResult?.({ permission: getNotificationPermissionState(), subscribed: false }));
  } catch {
    onResult?.({ permission: 'unsupported', subscribed: false });
  }
}

export async function getActivePushSubscription(): Promise<PushSubscription | null> {
  try {
    if (
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      Notification.permission !== 'granted' ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      return null;
    }
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function registerPushNotifications(deviceId?: string): Promise<{ success: boolean; message?: string }> {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      return { success: false, message: 'Navegador não suporta Web Push' };
    }

    const permission = await requestNotificationPermission();
    if (permission !== 'granted') {
      return { success: false, message: 'Permissão de notificação não concedida' };
    }

    const registration = await waitForActivatedRegistration();
    const publicKey = await fetchVapidPublicKey();
    const expectedKeyBytes = urlBase64ToUint8Array(publicKey);

    let subscription = await registration.pushManager.getSubscription();

    // Se já existe inscrição mas com chave VAPID antiga/diferente, recria
    if (subscription && subscription.options?.applicationServerKey) {
      const currentKeyBytes = new Uint8Array(subscription.options.applicationServerKey);
      if (!uint8ArraysEqual(currentKeyBytes, expectedKeyBytes)) {
        try {
          await subscription.unsubscribe();
        } catch {
          // ignore unsubscribe failure
        }
        subscription = null;
      }
    }

    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKeyBytes,
      });
    }

    const subRes = await fetch('/api/push-subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription, deviceId }),
    });

    if (!subRes.ok) {
      localStorage.removeItem('agendei_push_subscribed');
      return { success: false, message: 'Não foi possível salvar a assinatura de avisos no servidor.' };
    }

    localStorage.setItem('agendei_push_subscribed', 'true');
    return { success: true };
  } catch (error: any) {
    console.error('Erro ao registrar push notifications:', error);
    return { success: false, message: error.message || 'Erro ao registrar notificações' };
  }
}

export async function ensureServerPushSubscription(deviceId: string): Promise<boolean> {
  if (
    typeof window === 'undefined' ||
    !('Notification' in window) ||
    Notification.permission !== 'granted'
  ) {
    localStorage.removeItem('agendei_push_subscribed');
    return false;
  }

  let localSub: PushSubscription | null = null;
  try {
    localSub = await getActivePushSubscription();
    const [statusRes, serverKey] = await Promise.all([
      fetch(`/api/push-status?deviceId=${encodeURIComponent(deviceId)}`, { cache: 'no-store' }),
      fetchVapidPublicKey(),
    ]);
    if (statusRes.ok && localSub) {
      const status = await statusRes.json();
      const expectedKeyBytes = urlBase64ToUint8Array(serverKey);
      const currentKeyBytes = localSub.options?.applicationServerKey
        ? new Uint8Array(localSub.options.applicationServerKey)
        : null;
      const keyMatches = !!currentKeyBytes && uint8ArraysEqual(currentKeyBytes, expectedKeyBytes);

      if (status && status.subscriptions > 0 && keyMatches) {
        localStorage.setItem('agendei_push_subscribed', 'true');
        return true;
      }
    }
  } catch {
    // Se o servidor estiver momentaneamente inacessível, preserva a assinatura local
    return !!localSub;
  }

  const res = await registerPushNotifications(deviceId);
  return res.success;
}

export interface ScheduledPushSyncItem {
  id: string;
  targetTimestamp: number;
  title: string;
  body: string;
  callAlert: boolean;
  appointmentId: string;
  kind: 'at_time' | 'reminder';
  tag: string;
}

export function buildAppointmentPushItems(
  appointments: Appointment[],
  deviceId: string
): ScheduledPushSyncItem[] {
  const now = Date.now();
  const items: ScheduledPushSyncItem[] = [];

  for (const app of appointments) {
    const safeId = app && typeof app.id === 'string' ? app.id : '';
    if (!app || !safeId || safeId.startsWith('feriado_') || app.category === 'Feriado') {
      continue;
    }
    const appTimestamp = parseAppointmentTimestamp(app.date, app.time);
    if (!Number.isFinite(appTimestamp)) continue;

    const pushEnabled = app.pushAlert !== false;
    const callEnabled = !!app.callAlert;
    if (!pushEnabled && !callEnabled) {
      continue;
    }

    const normalizedTime = formatNormalizedTime(app.time);
    const titlePrefix = callEnabled ? '📞 CHAMADA: ' : 'AGENDEI - ';
    const locationPart = app.location ? ` • Local: ${app.location}` : '';
    const descPart = app.description ? ` • ${app.description}` : '';

    // 1. Notificação obrigatória NO HORÁRIO PROGRAMADO do compromisso
    if (appTimestamp > now - 90_000) {
      items.push({
        id: `${deviceId}::${app.id}::at_time::${app.date}_${normalizedTime}`,
        targetTimestamp: appTimestamp,
        title: `${titlePrefix}${app.title}`,
        body: `Compromisso agora às ${normalizedTime}${locationPart}${descPart}`,
        callAlert: callEnabled,
        appointmentId: app.id,
        kind: 'at_time',
        tag: `agendei-${app.id}-at_time-${app.date}_${normalizedTime}`,
      });
    }

    // 2. Lembretes antecipados configurados (24h, 2h, 1h antes — padrão: todos ativos)
    const reminders = Array.isArray(app.reminders) ? app.reminders : [1440, 120, 60];
    for (const reminderMinutes of reminders) {
      if (![1440, 120, 60].includes(reminderMinutes)) continue;
      const targetTimestamp = appTimestamp - reminderMinutes * 60000;
      if (targetTimestamp <= now - 90_000) continue;

      const timeStr =
        reminderMinutes === 1440
          ? '24 horas'
          : reminderMinutes === 120
            ? '2 horas'
            : '1 hora';

      items.push({
        id: `${deviceId}::${app.id}::rem_${reminderMinutes}::${app.date}_${normalizedTime}`,
        targetTimestamp,
        title: `${titlePrefix}${app.title}`,
        body: `Lembrete: começa em ${timeStr} (${normalizedTime})${locationPart}`,
        callAlert: callEnabled,
        appointmentId: app.id,
        kind: 'reminder',
        tag: `agendei-${app.id}-rem_${reminderMinutes}-${app.date}_${normalizedTime}`,
      });
    }
  }

  return items;
}

export async function syncPushSchedule(
  appointments: Appointment[],
  deviceId: string
): Promise<boolean> {
  try {
    if (!deviceId) return false;
    const subscription = await getActivePushSubscription();
    const items = buildAppointmentPushItems(appointments, deviceId);

    const res = await fetch('/api/push-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId,
        subscription: subscription ? subscription.toJSON() : undefined,
        items,
      }),
    });
    return res.ok;
  } catch (e) {
    console.warn('Erro ao sincronizar agenda push no servidor:', e);
    return false;
  }
}

export async function scheduleServerPushReminder(params: {
  id: string;
  deviceId?: string;
  targetTimestamp: number;
  title: string;
  body: string;
  callAlert?: boolean;
  appointmentId?: string;
  kind?: 'at_time' | 'reminder';
  tag?: string;
}): Promise<boolean> {
  try {
    const res = await fetch('/api/push-schedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return res.ok;
  } catch (e) {
    console.warn('Erro ao agendar push no servidor:', e);
    return false;
  }
}

export async function sendTestPushNotification(
  delaySeconds = 5,
  callAlert = false,
  deviceId?: string
): Promise<{ success: boolean; message: string }> {
  try {
    const reg = await registerPushNotifications(deviceId);
    if (!reg.success) {
      return {
        success: false,
        message: reg.message || 'Ative a permissão de notificações para testar.',
      };
    }

    const res = await fetch('/api/push-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delaySeconds, callAlert, deviceId }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      return {
        success: false,
        message: data.error || data.message || 'Não foi possível enviar a notificação de teste pelo servidor.',
      };
    }
    return {
      success: true,
      message: data.message || (callAlert ? 'Teste de chamada enviado!' : 'Notificação de teste enviada!'),
    };
  } catch (err: any) {
    return {
      success: false,
      message: err.message || 'Erro ao enviar teste',
    };
  }
}
