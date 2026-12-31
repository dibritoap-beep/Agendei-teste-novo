export const PAINEL_URL = 'https://painel-rarb-coding.railton-brito-mcp.workers.dev';
export const APP_SLUG = 'agendei';
export const APP_NAME = 'Agendei';

const DEVICE_ID_KEY = 'rarb_device_id';
const LICENSE_CACHE_KEY = 'rarb_licenca_agendei';
const REGISTRATION_CACHE_KEY = 'rarb_user_registration_agendei';
const SUPPORT_WA_CACHE_KEY = 'rarb_suporte_whatsapp_agendei';
const PENDING_PRESENTATION_KEY = 'rarb_pending_presentation_agendei';

export interface RarbDeviceInfo {
  device_os: string;
  device_model: string;
  device_label: string;
}

export interface RarbUserRegistration {
  verified: boolean;
  device_id: string;
  name: string;
  email: string;
  phone: string;
  device_os: string;
  device_model: string;
  installation_number: number | null;
  painel_synced?: boolean;
  verified_at: string;
}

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

export interface RequestOtpResult {
  ok: boolean;
  expiresInSeconds?: number;
  resendAfterSeconds?: number;
  emailMasked?: string;
  error?: string;
  code?: string;
}

export interface VerifyOtpResult {
  ok: boolean;
  registration?: RarbUserRegistration;
  allowed?: boolean;
  reason?: string | null;
  installation_number?: number | null;
  painelSynced?: boolean;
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

export function getRegistrationCache(): RarbUserRegistration | null {
  try {
    const raw = localStorage.getItem(REGISTRATION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.verified === true &&
      typeof parsed.device_id === 'string' &&
      parsed.device_id.trim()
    ) {
      const currentDeviceId = getOrCreateDeviceId();
      if (parsed.device_id !== currentDeviceId) {
        return null;
      }
      return parsed as RarbUserRegistration;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveRegistrationCache(registration: RarbUserRegistration): void {
  try {
    localStorage.setItem(REGISTRATION_CACHE_KEY, JSON.stringify(registration));
  } catch {
    // ignore storage errors
  }
}

export function detectDeviceInfo(): RarbDeviceInfo {
  try {
    const ua = navigator.userAgent || '';
    const platform = (navigator as any).userAgentData?.platform || navigator.platform || '';

    let device_os = 'Outro';
    let device_model = 'Navegador';

    const isIPad =
      /iPad/i.test(ua) ||
      (/Macintosh/i.test(ua) && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1);
    const isIPhone = /iPhone/i.test(ua);
    const isAndroid = /Android/i.test(ua);

    if (isIPhone) {
      const match = ua.match(/OS\s+(\d+)[_.](\d+)/i);
      device_os = match ? `iOS ${match[1]}.${match[2]}` : 'iOS';
      device_model = 'iPhone';
    } else if (isIPad) {
      const match = ua.match(/OS\s+(\d+)[_.](\d+)/i);
      device_os = match ? `iPadOS ${match[1]}.${match[2]}` : 'iPadOS';
      device_model = 'iPad';
    } else if (isAndroid) {
      const osMatch = ua.match(/Android\s+(\d+(?:\.\d+)?)/i);
      device_os = osMatch ? `Android ${osMatch[1]}` : 'Android';
      const modelMatch = ua.match(/Android\s+[\d.]+;\s*([^;)]+?)(?:\s+Build\/|\))/i);
      const rawModel = modelMatch?.[1]?.trim() || '';
      device_model = rawModel && rawModel.toLowerCase() !== 'k' ? rawModel.slice(0, 40) : 'Android';
    } else if (/Windows/i.test(ua) || /Win/i.test(platform)) {
      device_os = 'Windows';
      device_model = 'Computador';
    } else if (/Mac OS X|Macintosh/i.test(ua) || /Mac/i.test(platform)) {
      device_os = 'macOS';
      device_model = 'Mac';
    } else if (/Linux/i.test(ua) || /Linux/i.test(platform)) {
      device_os = 'Linux';
      device_model = 'Computador';
    }

    const device_label = `${device_model} • ${device_os}`.slice(0, 60);
    return { device_os, device_model, device_label };
  } catch {
    return {
      device_os: 'Outro',
      device_model: 'Aparelho',
      device_label: 'Agendei',
    };
  }
}

export async function detectDeviceInfoAsync(): Promise<RarbDeviceInfo> {
  const base = detectDeviceInfo();
  try {
    const uaData = (navigator as any).userAgentData;
    if (!uaData || typeof uaData.getHighEntropyValues !== 'function') {
      return base;
    }
    const hints = await uaData.getHighEntropyValues(['model', 'platform', 'platformVersion']);
    let device_os = base.device_os;
    let device_model = base.device_model;

    const hintPlatform = typeof hints?.platform === 'string' ? hints.platform.trim() : '';
    const hintVersion = typeof hints?.platformVersion === 'string' ? hints.platformVersion.trim() : '';
    const hintModel = typeof hints?.model === 'string' ? hints.model.trim() : '';

    if (/android/i.test(hintPlatform)) {
      const majorVer = hintVersion ? hintVersion.split('.')[0] : '';
      if (majorVer && Number(majorVer) > 0) {
        device_os = `Android ${majorVer}`;
      } else if (!device_os.toLowerCase().includes('android')) {
        device_os = 'Android';
      }
      if (hintModel) {
        device_model = hintModel.slice(0, 40);
      }
    }

    const device_label = `${device_model} • ${device_os}`.slice(0, 60);
    return { device_os, device_model, device_label };
  } catch {
    return base;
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

function buildRichDeviceLabelClient(reg: RarbUserRegistration, info: RarbDeviceInfo): string {
  const name = (reg.name || '').replace(/\s+/g, ' ').trim().slice(0, 42);
  const email = reg.email && !reg.email.includes('***') ? reg.email.trim().slice(0, 50) : '';
  const phone = (reg.phone || '').trim().slice(0, 20);
  const model = (reg.device_model || info.device_model || '').trim().slice(0, 24);
  const os = (reg.device_os || info.device_os || '').trim().slice(0, 18);
  const device = os && os !== model ? `${model} (${os})` : model || os;
  return [name, email, phone, device].filter(Boolean).join(' | ').slice(0, 160);
}

function getDeviceLabel(): string {
  const reg = getRegistrationCache();
  const info = detectDeviceInfo();
  if (reg?.name) {
    return buildRichDeviceLabelClient(reg, info);
  }
  return `Agendei - ${info.device_label}`.slice(0, 60);
}

export async function syncVerifiedRegistrationToPainel(force = false): Promise<{
  synced: boolean;
  installation_number: number | null;
}> {
  const device_id = getOrCreateDeviceId();
  const info = await detectDeviceInfoAsync();
  try {
    const resp = await fetch('/api/registration/sync-painel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_id,
        device_os: info.device_os,
        device_model: info.device_model,
        force,
      }),
    });
    if (!resp.ok) {
      return { synced: false, installation_number: null };
    }
    const data = await resp.json().catch(() => ({}));
    const synced = Boolean(data?.synced);
    const installation_number =
      typeof data?.installation_number === 'number' ? data.installation_number : null;

    const existing = getRegistrationCache();
    if (existing && synced) {
      saveRegistrationCache({
        ...existing,
        device_os: info.device_os || existing.device_os,
        device_model: info.device_model || existing.device_model,
        installation_number: installation_number ?? existing.installation_number,
        painel_synced: true,
      });
    }

    return { synced, installation_number };
  } catch {
    return { synced: false, installation_number: null };
  }
}

export async function checkServerRegistrationStatus(): Promise<{
  checked: boolean;
  registered: boolean;
  registration?: RarbUserRegistration;
}> {
  const device_id = getOrCreateDeviceId();
  try {
    const resp = await fetch(
      `/api/registration/status?device_id=${encodeURIComponent(device_id)}`,
      { method: 'GET', cache: 'no-store' }
    );
    if (!resp.ok) {
      return { checked: false, registered: false };
    }
    const data = await resp.json().catch(() => ({}));
    if (data?.registered === true && data?.registration) {
      const painelSynced = Boolean(data.registration.painel_synced);
      const reg: RarbUserRegistration = {
        verified: true,
        device_id,
        name: String(data.registration.name || ''),
        email: String(data.registration.email || ''),
        phone: String(data.registration.phone || ''),
        device_os: String(data.registration.device_os || ''),
        device_model: String(data.registration.device_model || ''),
        installation_number:
          typeof data.registration.installation_number === 'number'
            ? data.registration.installation_number
            : null,
        painel_synced: painelSynced,
        verified_at: String(data.registration.verified_at || new Date().toISOString()),
      };
      saveRegistrationCache(reg);
      if (!painelSynced) {
        syncVerifiedRegistrationToPainel(true).catch(() => {});
      }
      return { checked: true, registered: true, registration: reg };
    }
    return { checked: true, registered: false };
  } catch {
    return { checked: false, registered: false };
  }
}

export async function requestRegistrationCode(payload: {
  name: string;
  email: string;
  phone: string;
}): Promise<RequestOtpResult> {
  const device_id = getOrCreateDeviceId();
  const deviceInfo = await detectDeviceInfoAsync();
  try {
    const resp = await fetch('/api/registration/request-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_id,
        name: payload.name,
        email: payload.email,
        phone: payload.phone,
        device_os: deviceInfo.device_os,
        device_model: deviceInfo.device_model,
        device_label: deviceInfo.device_label,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return {
        ok: false,
        error: data?.error || 'Não foi possível enviar o código de confirmação.',
        code: data?.code,
        resendAfterSeconds:
          typeof data?.resendAfterSeconds === 'number' ? data.resendAfterSeconds : undefined,
      };
    }
    return {
      ok: true,
      expiresInSeconds: typeof data?.expiresInSeconds === 'number' ? data.expiresInSeconds : 600,
      resendAfterSeconds: typeof data?.resendAfterSeconds === 'number' ? data.resendAfterSeconds : 60,
      emailMasked: typeof data?.emailMasked === 'string' ? data.emailMasked : undefined,
    };
  } catch {
    return {
      ok: false,
      error: 'Sem conexão com a internet. Verifique sua rede e tente novamente.',
    };
  }
}

export async function verifyRegistrationCode(payload: {
  email: string;
  code: string;
}): Promise<VerifyOtpResult> {
  const device_id = getOrCreateDeviceId();
  try {
    const resp = await fetch('/api/registration/verify-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_id,
        email: payload.email,
        code: payload.code,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data?.ok || !data?.registration) {
      return {
        ok: false,
        error: data?.error || 'Código inválido ou expirado. Confira e tente novamente.',
      };
    }

    const reg: RarbUserRegistration = {
      verified: true,
      device_id,
      name: String(data.registration.name || ''),
      email: String(data.registration.email || ''),
      phone: String(data.registration.phone || ''),
      device_os: String(data.registration.device_os || ''),
      device_model: String(data.registration.device_model || ''),
      installation_number:
        typeof data.registration.installation_number === 'number'
          ? data.registration.installation_number
          : null,
      painel_synced: Boolean(data?.painelSynced),
      verified_at: String(data.registration.verified_at || new Date().toISOString()),
    };

    saveRegistrationCache(reg);

    if (typeof data?.painel?.allowed === 'boolean') {
      const existingCache = getLicenseCache();
      cacheSupportWhatsAppIfPresent(data.painel);
      saveLicenseCache({
        installation_number:
          typeof data.registration.installation_number === 'number'
            ? data.registration.installation_number
            : existingCache?.installation_number ?? null,
        verified_at: reg.verified_at,
        offline_tolerance_days: Number(data.painel.offline_tolerance_days) || 0,
        offline_receipt: data.painel.offline_receipt || null,
        status: data.painel.allowed ? 'allowed' : 'locked',
        reason: data.painel.allowed ? null : data.painel.reason || 'activation_required',
      });
    }

    return {
      ok: true,
      registration: reg,
      allowed: typeof data?.painel?.allowed === 'boolean' ? data.painel.allowed : undefined,
      reason: data?.painel?.reason || null,
      installation_number: reg.installation_number,
      painelSynced: Boolean(data?.painelSynced),
    };
  } catch {
    return {
      ok: false,
      error: 'Sem conexão com a internet para confirmar o código. Tente novamente.',
    };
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
    const reg = getRegistrationCache();
    const deviceInfo = detectDeviceInfo();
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

      const hasFullEmail = Boolean(reg?.email && !reg.email.includes('***'));
      if (reg && (!hasFullEmail || reg.painel_synced === false)) {
        syncVerifiedRegistrationToPainel(reg.painel_synced === false).catch(() => {});
      }
      const userPayload = reg
        ? {
            user_name: reg.name,
            ...(hasFullEmail ? { user_email: reg.email, email: reg.email } : {}),
            user_phone: reg.phone,
            device_os: reg.device_os || deviceInfo.device_os,
            device_model: reg.device_model || deviceInfo.device_model,
            name: reg.name,
            phone: reg.phone,
            os: reg.device_os || deviceInfo.device_os,
            platform: reg.device_os || deviceInfo.device_os,
          }
        : {
            device_os: deviceInfo.device_os,
            device_model: deviceInfo.device_model,
            os: deviceInfo.device_os,
            platform: deviceInfo.device_os,
          };

      // Se já temos instalação registrada e nenhum código novo foi digitado, conferimos online (heartbeat);
      // caso o aparelho ainda não esteja registrado ou um código tenha sido digitado, apresentamos em /activate.
      if (!trimmedCode && existingCache?.installation_number) {
        data = await fetchJsonWithTimeout(`${PAINEL_URL}/api/client/verify`, {
          app_slug: APP_SLUG,
          app_name: APP_NAME,
          device_id,
          device_label: getDeviceLabel(),
          accessed_at,
          ...userPayload,
        });

        if (!data?.allowed && data?.reason === 'not_registered') {
          data = await fetchJsonWithTimeout(`${PAINEL_URL}/api/client/activate`, {
            app_slug: APP_SLUG,
            app_name: APP_NAME,
            device_id,
            device_label: getDeviceLabel(),
            accessed_at,
            activation_code: '',
            ...userPayload,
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
          ...userPayload,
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
