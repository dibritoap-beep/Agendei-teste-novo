export const PAINEL_URL = 'https://painel-rarb-coding.railton-brito-mcp.workers.dev';
export const APP_SLUG = 'agendei';
export const APP_NAME = 'Agendei';

const DEVICE_ID_KEY = 'rarb_device_id';
const LICENSE_CACHE_KEY = 'rarb_licenca_agendei';
const SUPPORT_WA_CACHE_KEY = 'rarb_suporte_whatsapp_agendei';
const PENDING_PRESENTATION_KEY = 'rarb_pending_presentation_agendei';

export interface RarbLicenseCache {
  installation_number: number | null;
  verified_at: string;
  offline_tolerance_days: number;
  offline_receipt: string | null;
  status: 'allowed' | 'locked';
  reason?: string | null;
}

export interface RarbConnectResult {
  allowed: boolean;
  offline?: boolean;
  pendingSync?: boolean;
  reason?: string | null;
  message?: string | null;
  installation_number?: number | null;
}

export interface RarbSupportResult {
  opened: boolean;
  usedFallback?: boolean;
  whatsappUrl?: string;
  error?: string;
}

let memoryDeviceId: string | null = null;

export function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.trim()) {
      return existing.trim();
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `dev-${crypto.randomUUID()}`
        : `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    if (!memoryDeviceId) {
      memoryDeviceId = `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }
    return memoryDeviceId;
  }
}

export function getLicenseCache(): RarbLicenseCache | null {
  try {
    const raw = localStorage.getItem(LICENSE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed as RarbLicenseCache;
    }
    return null;
  } catch {
    return null;
  }
}

function saveLicenseCache(cache: RarbLicenseCache): void {
  try {
    localStorage.setItem(LICENSE_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore storage errors
  }
}

export function hasPendingPresentation(): boolean {
  try {
    return localStorage.getItem(PENDING_PRESENTATION_KEY) === 'true';
  } catch {
    return false;
  }
}

function setPendingPresentation(pending: boolean): void {
  try {
    if (pending) {
      localStorage.setItem(PENDING_PRESENTATION_KEY, 'true');
    } else {
      localStorage.removeItem(PENDING_PRESENTATION_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function getSavedSupportWhatsApp(): string | null {
  try {
    const raw = localStorage.getItem(SUPPORT_WA_CACHE_KEY);
    return raw && /^\d{8,}$/.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

function extractWhatsAppNumber(data: any): string | null {
  const candidates = [
    data?.whatsapp_support_number,
    data?.whatsapp_number,
    data?.support_whatsapp,
    data?.whatsapp,
  ];
  for (const c of candidates) {
    if (typeof c === 'string') {
      const digits = c.replace(/\D/g, '');
      if (digits.length >= 8) return digits;
    }
  }
  if (typeof data?.whatsapp_url === 'string') {
    const waMeMatch = data.whatsapp_url.match(/wa\.me\/(\d{8,})/i);
    if (waMeMatch?.[1]) return waMeMatch[1];
    const phoneParamMatch = data.whatsapp_url.match(/[?&]phone=(\d{8,})/i);
    if (phoneParamMatch?.[1]) return phoneParamMatch[1];
  }
  return null;
}

function cacheSupportWhatsAppIfPresent(data: any): void {
  const digits = extractWhatsAppNumber(data);
  if (digits) {
    try {
      localStorage.setItem(SUPPORT_WA_CACHE_KEY, digits);
    } catch {
      // ignore storage errors
    }
  }
}

async function fetchJsonWithTimeout(url: string, body: Record<string, unknown>, timeoutMs = 6000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await resp.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`Resposta inválida da base (${resp.status})`);
    }
    if (!resp.ok && typeof data?.allowed !== 'boolean' && !data?.whatsapp_url) {
      throw new Error(data?.error || data?.message || `Erro HTTP ${resp.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

function getDeviceLabel(): string {
  try {
    const ua = navigator.userAgent || 'Web';
    return `Agendei - ${ua}`.slice(0, 60);
  } catch {
    return 'Agendei';
  }
}

let inFlightPresentation: Promise<RarbConnectResult> | null = null;

export async function presentAppToBase(activationCode = ''): Promise<RarbConnectResult> {
  const trimmedCode = activationCode.trim();
  if (!trimmedCode && inFlightPresentation) {
    return inFlightPresentation;
  }

  const run = async (): Promise<RarbConnectResult> => {
    const device_id = getOrCreateDeviceId();
    const existingCache = getLicenseCache();
    const accessed_at = new Date().toISOString();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setPendingPresentation(true);
      if (existingCache?.status === 'locked') {
        return {
          allowed: false,
          offline: true,
          pendingSync: true,
          reason: existingCache.reason || 'activation_required',
          installation_number: existingCache.installation_number ?? null,
        };
      }
      return {
        allowed: true,
        offline: true,
        pendingSync: true,
        installation_number: existingCache?.installation_number ?? null,
      };
    }

    try {
      let data: any;

      // Se já temos instalação registrada e nenhum código novo foi digitado, conferimos online (heartbeat);
      // caso o aparelho ainda não esteja registrado ou um código tenha sido digitado, apresentamos em /activate.
      if (!trimmedCode && existingCache?.installation_number) {
        data = await fetchJsonWithTimeout(`${PAINEL_URL}/api/client/verify`, {
          app_slug: APP_SLUG,
          app_name: APP_NAME,
          device_id,
          accessed_at,
        });

        if (!data?.allowed && data?.reason === 'not_registered') {
          data = await fetchJsonWithTimeout(`${PAINEL_URL}/api/client/activate`, {
            app_slug: APP_SLUG,
            app_name: APP_NAME,
            device_id,
            device_label: getDeviceLabel(),
            accessed_at,
            activation_code: '',
          });
        }
      } else {
        data = await fetchJsonWithTimeout(`${PAINEL_URL}/api/client/activate`, {
          app_slug: APP_SLUG,
          app_name: APP_NAME,
          device_id,
          device_label: getDeviceLabel(),
          accessed_at,
          activation_code: trimmedCode,
        });
      }

      cacheSupportWhatsAppIfPresent(data);
      setPendingPresentation(false);

      const installationNumber =
        typeof data?.installation_number === 'number'
          ? data.installation_number
          : existingCache?.installation_number ?? null;

      if (data?.allowed) {
        saveLicenseCache({
          installation_number: installationNumber,
          verified_at: data.verified_at || accessed_at,
          offline_tolerance_days: Number(data.offline_tolerance_days) || 0,
          offline_receipt: data.offline_receipt || null,
          status: 'allowed',
          reason: null,
        });

        return {
          allowed: true,
          installation_number: installationNumber,
        };
      }

      // Bloqueado ou exigindo código de ativação — preserva todos os dados do usuário no aparelho
      saveLicenseCache({
        installation_number: installationNumber,
        verified_at: existingCache?.verified_at || accessed_at,
        offline_tolerance_days: existingCache?.offline_tolerance_days || 0,
        offline_receipt: existingCache?.offline_receipt || null,
        status: 'locked',
        reason: data?.reason || 'activation_required',
      });

      return {
        allowed: false,
        reason: data?.reason || 'activation_required',
        message: data?.message || data?.error || null,
        installation_number: installationNumber,
      };
    } catch {
      // Sem internet ou base inacessível: continua funcionando normalmente e tenta novamente quando houver conexão
      setPendingPresentation(true);
      if (existingCache?.status === 'locked') {
        return {
          allowed: false,
          offline: true,
          pendingSync: true,
          reason: existingCache.reason || 'activation_required',
          installation_number: existingCache.installation_number ?? null,
        };
      }
      return {
        allowed: true,
        offline: true,
        pendingSync: true,
        installation_number: existingCache?.installation_number ?? null,
      };
    }
  };

  if (!trimmedCode) {
    inFlightPresentation = run().finally(() => {
      inFlightPresentation = null;
    });
    return inFlightPresentation;
  }

  return run();
}

function buildReadySupportMessage(installationNumber: number | null, deviceId: string): string {
  if (installationNumber) {
    return `Olá! Preciso de suporte no aplicativo ${APP_NAME} (Instalação #${installationNumber}).`;
  }
  return `Olá! Preciso de suporte no aplicativo ${APP_NAME} (ID da instalação: ${deviceId}).`;
}

function openExternalUrl(url: string): boolean {
  try {
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (win) return true;
  } catch {
    // fallback below
  }
  try {
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return true;
  } catch {
    return false;
  }
}

export async function openSupportWhatsApp(): Promise<RarbSupportResult> {
  const device_id = getOrCreateDeviceId();
  const cache = getLicenseCache();
  const installationNumber = cache?.installation_number ?? null;
  const readyMessage = buildReadySupportMessage(installationNumber, device_id);

  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('offline');
    }

    const data = await fetchJsonWithTimeout(
      `${PAINEL_URL}/api/client/support`,
      {
        app_slug: APP_SLUG,
        app_name: APP_NAME,
        device_id,
        installation_number: installationNumber,
        message: readyMessage,
      },
      5000
    );

    cacheSupportWhatsAppIfPresent(data);

    if (typeof data?.whatsapp_url === 'string' && data.whatsapp_url.trim()) {
      const targetUrl = data.whatsapp_url.trim();
      openExternalUrl(targetUrl);
      return { opened: true, usedFallback: false, whatsappUrl: targetUrl };
    }
  } catch {
    // Fallback para o último número de WhatsApp salvo localmente
  }

  const savedNumber = getSavedSupportWhatsApp();
  if (savedNumber) {
    const fallbackUrl = `https://wa.me/${savedNumber}?text=${encodeURIComponent(readyMessage)}`;
    openExternalUrl(fallbackUrl);
    return { opened: true, usedFallback: true, whatsappUrl: fallbackUrl };
  }

  return {
    opened: false,
    error: 'Não foi possível consultar o WhatsApp de suporte agora e ainda não há um número salvo neste aparelho.',
  };
}
