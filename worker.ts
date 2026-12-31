import {
  DurableObject,
  type DurableObjectNamespace,
  type DurableObjectState,
  type ExecutionContext,
  type ScheduledController,
} from "cloudflare:workers";
import {
  buildPushPayload,
  type PushMessage,
  type PushSubscription,
  type VapidKeys,
} from "@block65/webcrypto-web-push";
import {
  handleAnalyzeMeetingOptions,
  handleAnalyzeMeetingRequest,
} from "./functions/api/analyze-meeting";

interface AssetsBinding {
  fetch(request: Request | URL | string): Promise<Response>;
}

export interface WorkerEnv {
  GEMINI_API_KEY?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  CRON_SECRET?: string;
  SPONSORS_ADMIN_PASSWORD?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  ASSETS?: AssetsBinding;
  PUSH_SCHEDULER: DurableObjectNamespace;
}

interface SubscriptionRow {
  endpoint: string;
  device_id: string | null;
  subscription_json: string;
  updated_at: number;
}

interface ScheduledPushRow {
  id: string;
  device_id: string | null;
  target_timestamp: number;
  next_attempt_at: number | null;
  title: string;
  body: string;
  call_alert: number;
  appointment_id: string | null;
  kind: string;
  tag: string | null;
  attempts: number;
}

interface VapidRow {
  public_key: string;
  private_key: string;
}

interface MetaRow {
  key: string;
  value: string;
}

const PUSH_RETRY_WINDOW_MS = 5 * 60 * 1000;
const PUSH_RETRY_DELAY_MS = 30 * 1000;
const PUSH_MAX_ATTEMPTS = 3;
const DISPATCHED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_VAPID_SUBJECT = "mailto:contato@agendei.app";

const jsonResponse = (body: Record<string, unknown>, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

const sanitizeDeviceId = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().slice(0, 120);
  return cleaned || null;
};

const resolveVapidSubject = (raw?: string): string => {
  const candidate = (raw || "").trim();
  if (candidate.startsWith("mailto:") || candidate.startsWith("https://")) {
    return candidate;
  }
  return DEFAULT_VAPID_SUBJECT;
};

const isValidPushSubscription = (sub: unknown): sub is PushSubscription => {
  if (!sub || typeof sub !== "object") return false;
  const candidate = sub as Record<string, unknown>;
  if (typeof candidate.endpoint !== "string" || candidate.endpoint.length > 2048) {
    return false;
  }
  try {
    const parsedUrl = new URL(candidate.endpoint);
    if (parsedUrl.protocol !== "https:") return false;
  } catch {
    return false;
  }
  const keys = candidate.keys as Record<string, unknown> | undefined;
  return (
    !!keys &&
    typeof keys.p256dh === "string" &&
    keys.p256dh.length > 10 &&
    keys.p256dh.length < 512 &&
    typeof keys.auth === "string" &&
    keys.auth.length > 6 &&
    keys.auth.length < 256
  );
};

interface SponsorRow {
  id: string;
  title: string;
  description: string;
  cta: string;
  link: string;
  image_url: string;
  active: number;
  color: string;
  text_color: string;
  created_at: number;
  updated_at: number;
}

interface AdminAuthRow {
  password_hash: string;
}

interface AdminSessionRow {
  token: string;
  expires_at: number;
}

interface AuthAttemptRow {
  client_key: string;
  count: number;
  reset_at: number;
}

const SPONSOR_STYLE_PRESETS: Record<string, { color: string; textColor: string }> = {
  brasil: { color: "bg-gradient-to-r from-[#002776] to-[#009B3A]", textColor: "text-white" },
  ouro: { color: "bg-gradient-to-r from-[#FEDF00] to-orange-400", textColor: "text-[#002776]" },
  grafite: { color: "bg-gradient-to-r from-slate-800 to-slate-600", textColor: "text-white" },
  azul: { color: "bg-gradient-to-r from-[#0F52BA] to-[#1A2B4C]", textColor: "text-white" },
  esmeralda: { color: "bg-gradient-to-r from-emerald-800 to-emerald-500", textColor: "text-white" },
  vinho: { color: "bg-gradient-to-r from-rose-900 to-rose-700", textColor: "text-white" },
};

const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const MAX_AUTH_ATTEMPTS = 10;
const PBKDF2_ITERATIONS = 100_000;
const SAFE_DATA_IMAGE_REGEX = /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const SPONSOR_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const PAINEL_RARB_URL = "https://painel-rarb-coding.railton-brito-mcp.workers.dev";
const PAINEL_APP_SLUG = "agendei";
const PAINEL_APP_NAME = "Agendei";
const REGISTRATION_OTP_TTL_MS = 10 * 60 * 1000;
const REGISTRATION_RESEND_COOLDOWN_MS = 60 * 1000;
const REGISTRATION_MAX_VERIFY_ATTEMPTS = 5;
const REGISTRATION_RATE_WINDOW_MS = 15 * 60 * 1000;
const REGISTRATION_MAX_REQUESTS_PER_WINDOW = 8;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

interface RegistrationOtpRow {
  device_id: string;
  email: string;
  name: string;
  phone: string;
  device_os: string;
  device_model: string;
  device_label: string;
  code_hash: string;
  salt: string;
  expires_at: number;
  attempts: number;
  created_at: number;
  resend_available_at: number;
}

interface UserRegistrationRow {
  device_id: string;
  name: string;
  email: string;
  phone: string;
  device_os: string;
  device_model: string;
  device_label: string;
  installation_number: number | null;
  painel_synced: number;
  verified_at: string;
  updated_at: number;
}

const escapeHtml = (input: string): string =>
  input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const isValidEmail = (email: string): boolean =>
  email.length >= 5 && email.length <= 160 && EMAIL_REGEX.test(email);

const normalizePhoneDigits = (raw: string): string => raw.replace(/\D/g, "");

const formatPhoneDisplay = (raw: string): string => {
  const digits = normalizePhoneDigits(raw);
  if (digits.length === 11) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return raw.trim().slice(0, 24);
};

const maskEmail = (email: string): string => {
  const atIdx = email.indexOf("@");
  if (atIdx <= 0) return "***";
  const local = email.slice(0, atIdx);
  const domain = email.slice(atIdx + 1);
  if (local.length <= 2) return `${local[0] || "*"}***@${domain}`;
  return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
};

const generateOtpCode = (): string => {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(arr[0] % 1_000_000).padStart(6, "0");
};

const hashOtpCode = async (code: string, saltHex: string): Promise<string> => {
  const data = new TextEncoder().encode(`${saltHex}:${code}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return toHex(new Uint8Array(digest));
};

const verifyOtpCodeHash = async (code: string, saltHex: string, expectedHex: string): Promise<boolean> => {
  const actualHex = await hashOtpCode(code, saltHex);
  const a = fromHex(actualHex);
  const b = fromHex(expectedHex);
  if (!a || !b) return false;
  return timingSafeEqualBytes(a, b);
};

const sendOtpEmailViaResend = async (
  env: WorkerEnv,
  params: { toEmail: string; name: string; code: string }
): Promise<{ ok: true } | { ok: false; status: number; code?: string; error: string }> => {
  const apiKey = (env.RESEND_API_KEY || "").trim();
  const fromEmail = (env.EMAIL_FROM || "").trim();

  if (!apiKey || !fromEmail) {
    return {
      ok: false,
      status: 503,
      code: "EMAIL_NOT_CONFIGURED",
      error:
        "O envio de e-mail ainda não está configurado neste servidor. Configure RESEND_API_KEY e EMAIL_FROM no Cloudflare para enviar o código de confirmação.",
    };
  }

  const safeName = escapeHtml(params.name.split(/\s+/)[0] || params.name);
  const safeCode = escapeHtml(params.code);

  const html = `
    <div style="font-family: Arial, sans-serif; background-color: #0A1931; color: #FFFFFF; padding: 32px 20px;">
      <div style="max-width: 480px; margin: 0 auto; background-color: #112240; border: 2px solid #FDD835; border-radius: 20px; padding: 28px; text-align: center;">
        <h1 style="margin: 0 0 8px; color: #FDD835; font-size: 28px; letter-spacing: 2px;">AGENDEI</h1>
        <p style="margin: 0 0 20px; color: #CBD5E1; font-size: 13px; text-transform: uppercase; letter-spacing: 2px;">Confirmação de Cadastro</p>
        <p style="margin: 0 0 18px; color: #FFFFFF; font-size: 15px; line-height: 1.5;">
          Olá, <strong>${safeName}</strong>!<br/>Use o código abaixo para confirmar seu e-mail e liberar o aplicativo neste aparelho:
        </p>
        <div style="display: inline-block; background-color: #0A1931; border: 2px solid #FDD835; border-radius: 14px; padding: 14px 28px; margin: 8px 0 18px;">
          <span style="font-size: 32px; font-weight: 900; letter-spacing: 8px; color: #FDD835;">${safeCode}</span>
        </div>
        <p style="margin: 0; color: #94A3B8; font-size: 12px; line-height: 1.4;">
          Este código expira em <strong>10 minutos</strong>.<br/>Se você não solicitou este cadastro, pode ignorar este e-mail.
        </p>
      </div>
    </div>
  `;

  try {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [params.toEmail],
        subject: `Seu código de confirmação do Agendei: ${params.code}`,
        html,
        text: `Olá, ${params.name}! Seu código de confirmação do Agendei é: ${params.code}. Ele expira em 10 minutos.`,
      }),
    });

    if (!resp.ok) {
      return {
        ok: false,
        status: 502,
        code: "EMAIL_SEND_FAILED",
        error: "Não foi possível enviar o e-mail de confirmação agora. Confira o endereço digitado e tente novamente.",
      };
    }

    return { ok: true };
  } catch {
    return {
      ok: false,
      status: 502,
      code: "EMAIL_SEND_FAILED",
      error: "Erro de comunicação ao enviar o e-mail de confirmação. Tente novamente em instantes.",
    };
  }
};

const buildRichDeviceLabel = (payload: {
  name: string;
  email: string;
  phone: string;
  device_model: string;
  device_os: string;
}): string => {
  const name = payload.name.replace(/\s+/g, " ").trim().slice(0, 42);
  const email = payload.email.trim().slice(0, 50);
  const phone = payload.phone.trim().slice(0, 20);
  const model = payload.device_model.trim().slice(0, 24);
  const os = payload.device_os.trim().slice(0, 18);
  const device = os && os !== model ? `${model} (${os})` : model || os;
  return [name, email, phone, device].filter(Boolean).join(" | ").slice(0, 160);
};

const registerInstallationInPainel = async (payload: {
  device_id: string;
  name: string;
  email: string;
  phone: string;
  device_os: string;
  device_model: string;
  device_label: string;
  verified_at: string;
}): Promise<{ synced: boolean; installation_number: number | null; rich_label: string; data: Record<string, unknown> | null }> => {
  const richLabel = buildRichDeviceLabel(payload);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const resp = await fetch(`${PAINEL_RARB_URL}/api/client/activate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        app_slug: PAINEL_APP_SLUG,
        app_name: PAINEL_APP_NAME,
        device_id: payload.device_id,
        device_label: richLabel,
        accessed_at: payload.verified_at,
        activation_code: "",
        user_name: payload.name,
        user_email: payload.email,
        user_phone: payload.phone,
        device_os: payload.device_os,
        device_model: payload.device_model,
        name: payload.name,
        email: payload.email,
        phone: payload.phone,
        os: payload.device_os,
        platform: payload.device_os,
      }),
      signal: controller.signal,
    });
    const text = await resp.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      return { synced: false, installation_number: null, rich_label: richLabel, data: null };
    }
    const installationNumber =
      typeof data.installation_number === "number" ? data.installation_number : null;
    return {
      synced: resp.ok || typeof data.allowed === "boolean",
      installation_number: installationNumber,
      rich_label: richLabel,
      data,
    };
  } catch {
    return { synced: false, installation_number: null, rich_label: richLabel, data: null };
  } finally {
    clearTimeout(timer);
  }
};

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

const fromHex = (hex: string): Uint8Array | null => {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
};

const timingSafeEqualBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
};

const hashAdminPassword = async (password: string): Promise<string> => {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derivedBits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    keyMaterial,
    256
  );
  return `pbkdf2:${PBKDF2_ITERATIONS}:${toHex(salt)}:${toHex(new Uint8Array(derivedBits))}`;
};

const verifyPbkdf2Hash = async (password: string, storedHash: string): Promise<boolean> => {
  const parts = storedHash.split(":");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  const salt = fromHex(parts[2]);
  const expected = fromHex(parts[3]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 200_000 || !salt || !expected) {
    return false;
  }
  try {
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"]
    );
    const derivedBits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      keyMaterial,
      expected.length * 8
    );
    return timingSafeEqualBytes(new Uint8Array(derivedBits), expected);
  } catch {
    return false;
  }
};

const verifyEnvAdminPassword = async (password: string, envPass: string): Promise<boolean> => {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(password)),
    crypto.subtle.digest("SHA-256", enc.encode(envPass)),
  ]);
  return timingSafeEqualBytes(new Uint8Array(a), new Uint8Array(b));
};

const isValidHttpUrl = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
};

const sanitizeImageUrl = (raw: unknown): { ok: true; value: string } | { ok: false; error: string } => {
  if (raw === undefined || raw === null) return { ok: true, value: "" };
  if (typeof raw !== "string") {
    return { ok: false, error: "Formato de imagem inválido." };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: "" };
  if (trimmed.startsWith("data:")) {
    if (trimmed.length > 500_000) {
      return { ok: false, error: "A imagem enviada é muito grande. Use uma imagem menor." };
    }
    if (!SAFE_DATA_IMAGE_REGEX.test(trimmed)) {
      return { ok: false, error: "Formato de imagem não suportado. Use JPG, PNG, WebP ou GIF." };
    }
    return { ok: true, value: trimmed };
  }
  if (trimmed.length > 1000 || !isValidHttpUrl(trimmed)) {
    return { ok: false, error: "A URL da imagem deve começar com https:// ou http://." };
  }
  return { ok: true, value: trimmed };
};

const rowToSponsor = (row: SponsorRow) => ({
  id: row.id,
  title: row.title,
  description: row.description,
  cta: row.cta,
  link: row.link,
  imageUrl: row.image_url || "",
  active: Boolean(row.active),
  color: row.color,
  textColor: row.text_color,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const extractBearerToken = (request: Request): string | null => {
  const auth = request.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  const tok = auth.slice(7).trim();
  return tok || null;
};

const generateSessionToken = (): string => {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
};

export class PushSchedulerDO extends DurableObject<WorkerEnv> {
  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS vapid_config (
          id INTEGER PRIMARY KEY,
          public_key TEXT NOT NULL,
          private_key TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          endpoint TEXT PRIMARY KEY,
          device_id TEXT,
          subscription_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS scheduled_pushes (
          id TEXT PRIMARY KEY,
          device_id TEXT,
          target_timestamp INTEGER NOT NULL,
          next_attempt_at INTEGER,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          call_alert INTEGER NOT NULL DEFAULT 0,
          appointment_id TEXT,
          kind TEXT NOT NULL DEFAULT 'at_time',
          tag TEXT,
          attempts INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS dispatched_ids (
          id TEXT PRIMARY KEY,
          dispatched_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS push_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sponsors (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          cta TEXT NOT NULL,
          link TEXT NOT NULL,
          image_url TEXT NOT NULL DEFAULT '',
          active INTEGER NOT NULL DEFAULT 1,
          color TEXT NOT NULL,
          text_color TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sponsor_admin_auth (
          id INTEGER PRIMARY KEY,
          password_hash TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sponsor_admin_sessions (
          token TEXT PRIMARY KEY,
          expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sponsor_auth_attempts (
          client_key TEXT PRIMARY KEY,
          count INTEGER NOT NULL,
          reset_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS registration_otps (
          device_id TEXT PRIMARY KEY,
          email TEXT NOT NULL,
          name TEXT NOT NULL,
          phone TEXT NOT NULL,
          device_os TEXT NOT NULL,
          device_model TEXT NOT NULL,
          device_label TEXT NOT NULL,
          code_hash TEXT NOT NULL,
          salt TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          resend_available_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS user_registrations (
          device_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL,
          phone TEXT NOT NULL,
          device_os TEXT NOT NULL,
          device_model TEXT NOT NULL,
          device_label TEXT NOT NULL,
          installation_number INTEGER,
          painel_synced INTEGER NOT NULL DEFAULT 0,
          verified_at TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS registration_rate_limits (
          client_key TEXT PRIMARY KEY,
          count INTEGER NOT NULL,
          reset_at INTEGER NOT NULL
        );
      `);
      // Migração segura caso a tabela tenha sido criada antes da coluna next_attempt_at
      try {
        this.ctx.storage.sql.exec(
          "ALTER TABLE scheduled_pushes ADD COLUMN next_attempt_at INTEGER"
        );
      } catch {
        // Coluna já existe
      }
    });
  }

  private getEnvAdminPassword(): string {
    return (this.env.SPONSORS_ADMIN_PASSWORD || "").trim();
  }

  private getStoredAdminPasswordHash(): string | null {
    const rows = this.ctx.storage.sql
      .exec<AdminAuthRow>("SELECT password_hash FROM sponsor_admin_auth WHERE id = 1")
      .toArray();
    return rows[0]?.password_hash || null;
  }

  private getAdminAuthSource(): "env" | "local" | "none" {
    if (this.getEnvAdminPassword()) return "env";
    if (this.getStoredAdminPasswordHash()) return "local";
    return "none";
  }

  private createAdminSession(): string {
    const now = Date.now();
    this.ctx.storage.sql.exec("DELETE FROM sponsor_admin_sessions WHERE expires_at <= ?", now);
    const token = generateSessionToken();
    this.ctx.storage.sql.exec(
      "INSERT INTO sponsor_admin_sessions (token, expires_at) VALUES (?, ?)",
      token,
      now + ADMIN_SESSION_TTL_MS
    );
    return token;
  }

  private isAdminAuthenticated(request: Request): boolean {
    const token = extractBearerToken(request);
    if (!token) return false;
    const rows = this.ctx.storage.sql
      .exec<AdminSessionRow>(
        "SELECT token, expires_at FROM sponsor_admin_sessions WHERE token = ?",
        token
      )
      .toArray();
    if (rows.length === 0) return false;
    if (rows[0].expires_at <= Date.now()) {
      this.ctx.storage.sql.exec("DELETE FROM sponsor_admin_sessions WHERE token = ?", token);
      return false;
    }
    return true;
  }

  private getClientKey(request: Request): string {
    const ip =
      request.headers.get("cf-connecting-ip") ||
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "unknown";
    return ip.slice(0, 100);
  }

  private checkAuthRateLimit(request: Request): Response | null {
    const clientKey = this.getClientKey(request);
    const now = Date.now();
    this.ctx.storage.sql.exec("DELETE FROM sponsor_auth_attempts WHERE reset_at <= ?", now);
    const rows = this.ctx.storage.sql
      .exec<AuthAttemptRow>(
        "SELECT client_key, count, reset_at FROM sponsor_auth_attempts WHERE client_key = ?",
        clientKey
      )
      .toArray();
    if (rows.length === 0) {
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO sponsor_auth_attempts (client_key, count, reset_at) VALUES (?, 1, ?)",
        clientKey,
        now + AUTH_WINDOW_MS
      );
      return null;
    }
    if (rows[0].count >= MAX_AUTH_ATTEMPTS) {
      return jsonResponse(
        { error: "Muitas tentativas. Aguarde alguns minutos e tente novamente." },
        429
      );
    }
    this.ctx.storage.sql.exec(
      "UPDATE sponsor_auth_attempts SET count = count + 1 WHERE client_key = ?",
      clientKey
    );
    return null;
  }

  private clearAuthRateLimit(request: Request): void {
    const clientKey = this.getClientKey(request);
    this.ctx.storage.sql.exec("DELETE FROM sponsor_auth_attempts WHERE client_key = ?", clientKey);
  }

  private setMeta(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO push_meta (key, value) VALUES (?, ?)",
      key,
      value.slice(0, 300)
    );
  }

  private getMetaMap(): Record<string, string> {
    const rows = this.ctx.storage.sql
      .exec<MetaRow>("SELECT key, value FROM push_meta")
      .toArray();
    const map: Record<string, string> = {};
    for (const row of rows) {
      map[row.key] = row.value;
    }
    return map;
  }

  private async getVapidKeys(): Promise<{ keys: VapidKeys; source: "env" | "sqlite" }> {
    const subject = resolveVapidSubject(this.env.VAPID_SUBJECT);
    const envPub = (this.env.VAPID_PUBLIC_KEY || "").trim();
    const envPriv = (this.env.VAPID_PRIVATE_KEY || "").trim();

    if (envPub && envPriv) {
      return {
        source: "env",
        keys: {
          subject,
          publicKey: envPub,
          privateKey: envPriv,
        },
      };
    }

    const existing = this.ctx.storage.sql
      .exec<VapidRow>("SELECT public_key, private_key FROM vapid_config WHERE id = 1")
      .toArray();

    if (existing.length > 0 && existing[0].public_key && existing[0].private_key) {
      return {
        source: "sqlite",
        keys: {
          subject,
          publicKey: existing[0].public_key,
          privateKey: existing[0].private_key,
        },
      };
    }

    const keyPair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"]
    )) as CryptoKeyPair;

    const rawPublic = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
    const jwkPrivate = (await crypto.subtle.exportKey("jwk", keyPair.privateKey)) as JsonWebKey;
    const publicKey = toBase64Url(rawPublic);
    const privateKey = String(jwkPrivate.d || "");

    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO vapid_config (id, public_key, private_key) VALUES (1, ?, ?)",
      publicKey,
      privateKey
    );

    return {
      source: "sqlite",
      keys: {
        subject,
        publicKey,
        privateKey,
      },
    };
  }

  private async scheduleNextAlarm(): Promise<void> {
    const rows = this.ctx.storage.sql
      .exec<{ next_ts: number | null }>(
        "SELECT MIN(COALESCE(next_attempt_at, target_timestamp)) AS next_ts FROM scheduled_pushes"
      )
      .toArray();
    const nextTs = rows[0]?.next_ts;
    if (typeof nextTs === "number" && Number.isFinite(nextTs)) {
      await this.ctx.storage.setAlarm(Math.max(Date.now() + 1000, nextTs));
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  private getTargetSubscriptions(deviceId: string | null): SubscriptionRow[] {
    if (deviceId) {
      const matching = this.ctx.storage.sql
        .exec<SubscriptionRow>(
          "SELECT endpoint, device_id, subscription_json, updated_at FROM push_subscriptions WHERE device_id = ?",
          deviceId
        )
        .toArray();
      if (matching.length > 0) return matching;

      return this.ctx.storage.sql
        .exec<SubscriptionRow>(
          "SELECT endpoint, device_id, subscription_json, updated_at FROM push_subscriptions WHERE device_id IS NULL OR device_id = ''"
        )
        .toArray();
    }

    return this.ctx.storage.sql
      .exec<SubscriptionRow>(
        "SELECT endpoint, device_id, subscription_json, updated_at FROM push_subscriptions"
      )
      .toArray();
  }

  private upsertSubscription(subscription: PushSubscription, deviceId: string | null): void {
    const now = Date.now();
    const existing = this.ctx.storage.sql
      .exec<{ device_id: string | null }>(
        "SELECT device_id FROM push_subscriptions WHERE endpoint = ?",
        subscription.endpoint
      )
      .toArray();

    const resolvedDeviceId = deviceId || existing[0]?.device_id || null;
    const normalizedSub: PushSubscription = {
      endpoint: subscription.endpoint,
      expirationTime:
        typeof subscription.expirationTime === "number" ? subscription.expirationTime : null,
      keys: {
        auth: subscription.keys.auth,
        p256dh: subscription.keys.p256dh,
      },
    };

    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO push_subscriptions (endpoint, device_id, subscription_json, updated_at) VALUES (?, ?, ?, ?)",
      normalizedSub.endpoint,
      resolvedDeviceId,
      JSON.stringify(normalizedSub),
      now
    );
  }

  private async sendEncryptedPush(
    subscription: PushSubscription,
    payloadObj: Record<string, unknown>,
    vapidKeys: VapidKeys
  ): Promise<{ ok: boolean; status: number; dead: boolean; error?: string }> {
    const message: PushMessage = {
      data: JSON.stringify(payloadObj),
      options: {
        ttl: 3600,
        urgency: "high",
      },
    };

    const requestInit = await buildPushPayload(message, subscription, vapidKeys);
    const response = await fetch(subscription.endpoint, requestInit);
    if (response.status === 404 || response.status === 410) {
      return { ok: false, status: response.status, dead: true, error: `HTTP ${response.status} (expirada)` };
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 140);
      return {
        ok: false,
        status: response.status,
        dead: false,
        error: detail ? `HTTP ${response.status}: ${detail}` : `HTTP ${response.status}`,
      };
    }
    return {
      ok: true,
      status: response.status,
      dead: false,
    };
  }

  private async dispatchDue(): Promise<{
    processed: number;
    sentNotifications: number;
    remainingScheduled: number;
  }> {
    const now = Date.now();
    this.setMeta("last_dispatch_at", String(now));
    const cutoff = now - DISPATCHED_RETENTION_MS;
    this.ctx.storage.sql.exec("DELETE FROM dispatched_ids WHERE dispatched_at < ?", cutoff);

    const dueItems = this.ctx.storage.sql
      .exec<ScheduledPushRow>(
        "SELECT id, device_id, target_timestamp, next_attempt_at, title, body, call_alert, appointment_id, kind, tag, attempts FROM scheduled_pushes WHERE COALESCE(next_attempt_at, target_timestamp) <= ? ORDER BY target_timestamp ASC",
        now
      )
      .toArray();

    if (dueItems.length === 0) {
      await this.scheduleNextAlarm();
      const rem = this.ctx.storage.sql
        .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM scheduled_pushes")
        .toArray();
      return {
        processed: 0,
        sentNotifications: 0,
        remainingScheduled: rem[0]?.cnt || 0,
      };
    }

    const { keys: vapidKeys } = await this.getVapidKeys();
    let processedCount = 0;
    let sentNotifications = 0;

    for (const item of dueItems) {
      const ageMs = now - item.target_timestamp;
      const targets = this.getTargetSubscriptions(item.device_id);

      if (targets.length === 0) {
        if (ageMs > PUSH_RETRY_WINDOW_MS) {
          this.ctx.storage.sql.exec("DELETE FROM scheduled_pushes WHERE id = ?", item.id);
          if (item.kind !== "test") {
            this.ctx.storage.sql.exec(
              "INSERT OR REPLACE INTO dispatched_ids (id, dispatched_at) VALUES (?, ?)",
              item.id,
              now
            );
          }
          this.setMeta("last_push_error", "Sem assinatura push salva para este aparelho.");
          processedCount++;
        } else {
          // Evita alarme em loop contínuo enquanto aguarda assinatura do aparelho
          this.ctx.storage.sql.exec(
            "UPDATE scheduled_pushes SET next_attempt_at = ? WHERE id = ?",
            now + PUSH_RETRY_DELAY_MS,
            item.id
          );
        }
        continue;
      }

      const payloadObj = {
        title: item.title,
        body: item.body,
        callAlert: Boolean(item.call_alert),
        appointmentId: item.appointment_id || undefined,
        kind: item.kind || "at_time",
        tag: item.tag || undefined,
        timestamp: now,
        url: item.call_alert ? `/?call=true&title=${encodeURIComponent(item.title)}` : "/",
      };

      let deliveredToAny = false;
      let hadTransientFailure = false;

      for (const target of targets) {
        let sub: PushSubscription;
        try {
          sub = JSON.parse(target.subscription_json) as PushSubscription;
        } catch {
          this.ctx.storage.sql.exec(
            "DELETE FROM push_subscriptions WHERE endpoint = ?",
            target.endpoint
          );
          continue;
        }

        try {
          const result = await this.sendEncryptedPush(sub, payloadObj, vapidKeys);
          this.setMeta("last_push_status", String(result.status));
          if (result.dead) {
            this.ctx.storage.sql.exec(
              "DELETE FROM push_subscriptions WHERE endpoint = ?",
              target.endpoint
            );
            this.setMeta("last_push_error", result.error || "Assinatura expirada");
          } else if (result.ok) {
            sentNotifications++;
            deliveredToAny = true;
            this.setMeta("last_sent_at", String(now));
            this.setMeta("last_push_error", "");
          } else {
            hadTransientFailure = true;
            this.setMeta("last_push_error", result.error || `HTTP ${result.status}`);
          }
        } catch (err) {
          hadTransientFailure = true;
          const msg = err instanceof Error ? err.message : "Erro ao enviar push";
          this.setMeta("last_push_error", msg.slice(0, 180));
        }
      }

      const nextAttempts = (item.attempts || 0) + 1;
      if (
        !deliveredToAny &&
        hadTransientFailure &&
        nextAttempts < PUSH_MAX_ATTEMPTS &&
        ageMs <= PUSH_RETRY_WINDOW_MS
      ) {
        this.ctx.storage.sql.exec(
          "UPDATE scheduled_pushes SET attempts = ?, next_attempt_at = ? WHERE id = ?",
          nextAttempts,
          now + PUSH_RETRY_DELAY_MS,
          item.id
        );
      } else {
        this.ctx.storage.sql.exec("DELETE FROM scheduled_pushes WHERE id = ?", item.id);
        if (item.kind !== "test") {
          this.ctx.storage.sql.exec(
            "INSERT OR REPLACE INTO dispatched_ids (id, dispatched_at) VALUES (?, ?)",
            item.id,
            now
          );
        }
        processedCount++;
      }
    }

    await this.scheduleNextAlarm();

    const rem = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM scheduled_pushes")
      .toArray();

    return {
      processed: processedCount,
      sentNotifications,
      remainingScheduled: rem[0]?.cnt || 0,
    };
  }

  async alarm(): Promise<void> {
    await this.dispatchDue();
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    if (pathname === "/vapid-public-key" && method === "GET") {
      const { keys } = await this.getVapidKeys();
      return jsonResponse({ publicKey: keys.publicKey || "" });
    }

    if (pathname === "/status" && method === "GET") {
      const deviceId = sanitizeDeviceId(url.searchParams.get("deviceId"));
      const { keys: vapidKeys, source: vapidSource } = await this.getVapidKeys();
      const meta = this.getMetaMap();
      const totalSubs = this.ctx.storage.sql
        .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM push_subscriptions")
        .toArray();
      const subsForDevice = deviceId
        ? this.ctx.storage.sql
            .exec<{ cnt: number }>(
              "SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE device_id = ?",
              deviceId
            )
            .toArray()
        : totalSubs;
      const scheduledForDevice = deviceId
        ? this.ctx.storage.sql
            .exec<{ cnt: number }>(
              "SELECT COUNT(*) AS cnt FROM scheduled_pushes WHERE device_id = ?",
              deviceId
            )
            .toArray()
        : this.ctx.storage.sql
            .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM scheduled_pushes")
            .toArray();
      const nextAlarm = await this.ctx.storage.getAlarm();

      return jsonResponse({
        ok: true,
        runtime: "cloudflare-worker",
        subscriptions: subsForDevice[0]?.cnt || 0,
        totalSubscriptions: totalSubs[0]?.cnt || 0,
        scheduledCount: scheduledForDevice[0]?.cnt || 0,
        nextAlarmAt: typeof nextAlarm === "number" ? nextAlarm : null,
        vapidSource,
        vapidPublicKeyPrefix: vapidKeys.publicKey.slice(0, 12),
        lastDispatchAt: meta.last_dispatch_at ? Number(meta.last_dispatch_at) : null,
        lastSentAt: meta.last_sent_at ? Number(meta.last_sent_at) : null,
        lastPushStatus: meta.last_push_status ? Number(meta.last_push_status) : null,
        lastPushError: meta.last_push_error || null,
      });
    }

    if (pathname === "/subscribe" && method === "POST") {
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "Corpo JSON inválido." }, 400);
      }

      if (!isValidPushSubscription(body.subscription)) {
        return jsonResponse({ error: "Assinatura Push inválida" }, 400);
      }

      this.upsertSubscription(body.subscription, sanitizeDeviceId(body.deviceId));
      // Se havia algum aviso pendente aguardando assinatura dentro da janela de 5 min, envia agora
      await this.dispatchDue();
      const totalSubs = this.ctx.storage.sql
        .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM push_subscriptions")
        .toArray();

      return jsonResponse({ success: true, count: totalSubs[0]?.cnt || 0 });
    }

    if (pathname === "/schedule" && method === "POST") {
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "Corpo JSON inválido." }, 400);
      }

      const ts = Number(body.targetTimestamp);
      const title = typeof body.title === "string" ? body.title.trim().slice(0, 140) : "";
      if (!Number.isFinite(ts) || !title) {
        return jsonResponse({ error: "Parâmetros incompletos" }, 400);
      }

      if (ts <= Date.now() - 90_000) {
        return jsonResponse({ success: true, ignored: true, reason: "Timestamp no passado" });
      }

      const itemId = String(body.id || `rem_${Date.now()}`).slice(0, 180);
      const dispatched = this.ctx.storage.sql
        .exec<{ id: string }>("SELECT id FROM dispatched_ids WHERE id = ?", itemId)
        .toArray();
      if (dispatched.length > 0) {
        return jsonResponse({ success: true, alreadyDispatched: true });
      }

      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO scheduled_pushes (id, device_id, target_timestamp, next_attempt_at, title, body, call_alert, appointment_id, kind, tag, attempts) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 0)",
        itemId,
        sanitizeDeviceId(body.deviceId),
        Math.round(ts),
        title,
        String(body.body || "Compromisso agendado no AGENDEI").slice(0, 320),
        body.callAlert ? 1 : 0,
        typeof body.appointmentId === "string" ? body.appointmentId.slice(0, 80) : null,
        body.kind === "reminder" ? "reminder" : "at_time",
        typeof body.tag === "string" ? body.tag.slice(0, 140) : null
      );

      if (ts <= Date.now()) {
        await this.dispatchDue();
      } else {
        await this.scheduleNextAlarm();
      }

      const countRows = this.ctx.storage.sql
        .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM scheduled_pushes")
        .toArray();
      return jsonResponse({ success: true, scheduledCount: countRows[0]?.cnt || 0 });
    }

    if (pathname === "/sync" && method === "POST") {
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "Corpo JSON inválido." }, 400);
      }

      const cleanDeviceId = sanitizeDeviceId(body.deviceId);
      if (!cleanDeviceId || !Array.isArray(body.items)) {
        return jsonResponse({ error: "deviceId e lista items são obrigatórios" }, 400);
      }

      if (isValidPushSubscription(body.subscription)) {
        this.upsertSubscription(body.subscription, cleanDeviceId);
      }

      const now = Date.now();
      const dispatchedRows = this.ctx.storage.sql
        .exec<{ id: string }>("SELECT id FROM dispatched_ids")
        .toArray();
      const dispatchedSet = new Set(dispatchedRows.map((r) => r.id));

      this.ctx.storage.sql.exec(
        "DELETE FROM scheduled_pushes WHERE device_id = ? AND kind != 'test'",
        cleanDeviceId
      );

      let syncedCount = 0;
      for (const raw of body.items.slice(0, 500)) {
        if (!raw || typeof raw !== "object") continue;
        const entry = raw as Record<string, unknown>;
        const ts = Number(entry.targetTimestamp);
        const title = typeof entry.title === "string" ? entry.title.trim().slice(0, 140) : "";
        const itemId = typeof entry.id === "string" ? entry.id.trim().slice(0, 180) : "";
        if (!itemId || !title || !Number.isFinite(ts)) continue;
        if (ts <= now - 90_000) continue;
        if (dispatchedSet.has(itemId)) continue;

        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO scheduled_pushes (id, device_id, target_timestamp, next_attempt_at, title, body, call_alert, appointment_id, kind, tag, attempts) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 0)",
          itemId,
          cleanDeviceId,
          Math.round(ts),
          title,
          String(entry.body || "Compromisso agendado no AGENDEI").slice(0, 320),
          entry.callAlert ? 1 : 0,
          typeof entry.appointmentId === "string" ? entry.appointmentId.slice(0, 80) : null,
          entry.kind === "reminder" ? "reminder" : "at_time",
          typeof entry.tag === "string" ? entry.tag.slice(0, 140) : null
        );
        syncedCount++;
      }

      await this.dispatchDue();

      const totalRows = this.ctx.storage.sql
        .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM scheduled_pushes")
        .toArray();

      return jsonResponse({
        success: true,
        syncedCount,
        totalScheduled: totalRows[0]?.cnt || 0,
      });
    }

    if (pathname === "/test" && method === "POST") {
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "Corpo JSON inválido." }, 400);
      }

      const cleanDeviceId = sanitizeDeviceId(body.deviceId);
      const targets = this.getTargetSubscriptions(cleanDeviceId);
      if (targets.length === 0) {
        return jsonResponse(
          {
            success: false,
            error: "Nenhuma assinatura push salva no servidor para este aparelho. Permita as notificações e tente novamente.",
          },
          400
        );
      }

      const callAlert = Boolean(body.callAlert);
      const delayNum = Math.max(0, Math.min(300, Number(body.delaySeconds) || 0));
      const notifTitle = String(
        body.title || (callAlert ? "📞 LIGAÇÃO: AGENDEI IA" : "AGENDEI - Alerta de Compromisso")
      ).slice(0, 140);
      const notifBody = String(
        body.body ||
          (callAlert
            ? "Chamada urgente: Reunião Executiva em instantes!"
            : "Seu compromisso agendado começa agora!")
      ).slice(0, 300);

      if (delayNum > 0) {
        const testId = `test_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const targetTimestamp = Date.now() + delayNum * 1000;
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO scheduled_pushes (id, device_id, target_timestamp, next_attempt_at, title, body, call_alert, appointment_id, kind, tag, attempts) VALUES (?, ?, ?, NULL, ?, ?, ?, NULL, 'test', ?, 0)",
          testId,
          cleanDeviceId,
          targetTimestamp,
          notifTitle,
          notifBody,
          callAlert ? 1 : 0,
          `agendei-test-${Date.now()}`
        );
        await this.scheduleNextAlarm();

        return jsonResponse({
          success: true,
          message: `Notificação agendada para daqui a ${delayNum} segundos. Você pode bloquear a tela ou fechar o app para testar!`,
        });
      }

      const { keys: vapidKeys } = await this.getVapidKeys();
      const payloadObj = {
        title: notifTitle,
        body: notifBody,
        callAlert,
        kind: "test",
        tag: `agendei-test-${Date.now()}`,
        timestamp: Date.now(),
        url: callAlert ? `/?call=true&title=${encodeURIComponent(notifTitle)}` : "/",
      };

      let sent = 0;
      let lastError: string | null = null;
      for (const target of targets) {
        try {
          const sub = JSON.parse(target.subscription_json) as PushSubscription;
          const result = await this.sendEncryptedPush(sub, payloadObj, vapidKeys);
          this.setMeta("last_push_status", String(result.status));
          if (result.dead) {
            this.ctx.storage.sql.exec(
              "DELETE FROM push_subscriptions WHERE endpoint = ?",
              target.endpoint
            );
            lastError = result.error || "Assinatura expirada";
          } else if (result.ok) {
            sent++;
            this.setMeta("last_sent_at", String(Date.now()));
            this.setMeta("last_push_error", "");
          } else {
            lastError = result.error || `HTTP ${result.status}`;
            this.setMeta("last_push_error", lastError);
          }
        } catch (err) {
          lastError = err instanceof Error ? err.message : "Erro ao enviar teste";
          this.setMeta("last_push_error", lastError.slice(0, 180));
        }
      }

      return jsonResponse({ success: sent > 0, sent, error: sent > 0 ? null : lastError });
    }

    if (pathname === "/dispatch") {
      const result = await this.dispatchDue();
      return jsonResponse({
        success: true,
        processed: result.processed,
        sentNotifications: result.sentNotifications,
        remainingScheduled: result.remainingScheduled,
        timestamp: Date.now(),
      });
    }

    if (pathname === "/sponsors" && method === "GET") {
      const rows = this.ctx.storage.sql
        .exec<SponsorRow>(
          "SELECT id, title, description, cta, link, image_url, active, color, text_color, created_at, updated_at FROM sponsors WHERE active = 1 ORDER BY created_at ASC"
        )
        .toArray();
      return jsonResponse({ sponsors: rows.map(rowToSponsor) });
    }

    if (pathname === "/sponsors/admin/status" && method === "GET") {
      const source = this.getAdminAuthSource();
      return jsonResponse({
        configured: source !== "none",
        source,
        authenticated: this.isAdminAuthenticated(request),
      });
    }

    if (pathname === "/sponsors/admin/setup" && method === "POST") {
      const limited = this.checkAuthRateLimit(request);
      if (limited) return limited;
      if (this.getAdminAuthSource() !== "none") {
        return jsonResponse({ error: "A senha de administrador já está configurada." }, 409);
      }
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "Corpo JSON inválido." }, 400);
      }
      const password = typeof body.password === "string" ? body.password.trim() : "";
      if (password.length < 6 || password.length > 128) {
        return jsonResponse({ error: "A senha deve ter entre 6 e 128 caracteres." }, 400);
      }
      const hash = await hashAdminPassword(password);
      // Re-verificação atômica antes de gravar a senha inicial
      if (this.getAdminAuthSource() !== "none") {
        return jsonResponse({ error: "A senha de administrador já está configurada." }, 409);
      }
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO sponsor_admin_auth (id, password_hash, updated_at) VALUES (1, ?, ?)",
        hash,
        Date.now()
      );
      this.clearAuthRateLimit(request);
      const token = this.createAdminSession();
      return jsonResponse({ success: true, token }, 201);
    }

    if (pathname === "/sponsors/admin/login" && method === "POST") {
      const limited = this.checkAuthRateLimit(request);
      if (limited) return limited;
      const source = this.getAdminAuthSource();
      if (source === "none") {
        return jsonResponse({ error: "Configure a senha de administrador primeiro." }, 409);
      }
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "Corpo JSON inválido." }, 400);
      }
      const password = typeof body.password === "string" ? body.password.trim() : "";
      if (!password) {
        return jsonResponse({ error: "Informe a senha de administrador." }, 400);
      }
      const valid =
        source === "env"
          ? await verifyEnvAdminPassword(password, this.getEnvAdminPassword())
          : (() => {
              const stored = this.getStoredAdminPasswordHash();
              return stored ? verifyPbkdf2Hash(password, stored) : Promise.resolve(false);
            })();
      if (!(await valid)) {
        return jsonResponse({ error: "Senha incorreta." }, 401);
      }
      this.clearAuthRateLimit(request);
      const token = this.createAdminSession();
      return jsonResponse({ success: true, token });
    }

    if (pathname === "/sponsors/admin/logout" && method === "POST") {
      const token = extractBearerToken(request);
      if (token) {
        this.ctx.storage.sql.exec("DELETE FROM sponsor_admin_sessions WHERE token = ?", token);
      }
      return jsonResponse({ success: true });
    }

    if (pathname === "/sponsors/admin/list" && method === "GET") {
      if (!this.isAdminAuthenticated(request)) {
        return jsonResponse({ error: "Acesso restrito ao administrador." }, 401);
      }
      const rows = this.ctx.storage.sql
        .exec<SponsorRow>(
          "SELECT id, title, description, cta, link, image_url, active, color, text_color, created_at, updated_at FROM sponsors ORDER BY created_at ASC"
        )
        .toArray();
      return jsonResponse({ sponsors: rows.map(rowToSponsor) });
    }

    if (pathname === "/sponsors" && method === "POST") {
      if (!this.isAdminAuthenticated(request)) {
        return jsonResponse({ error: "Acesso restrito ao administrador." }, 401);
      }
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "Corpo JSON inválido." }, 400);
      }
      const title =
        typeof body.title === "string"
          ? body.title.trim()
          : typeof body.name === "string"
            ? body.name.trim()
            : "";
      const description = typeof body.description === "string" ? body.description.trim() : "";
      const cta = typeof body.cta === "string" ? body.cta.trim() : "";
      const link = typeof body.link === "string" ? body.link.trim() : "";
      const styleKey = typeof body.styleKey === "string" ? body.styleKey.trim() : "brasil";
      const active = body.active === undefined ? true : Boolean(body.active);
      const imageCheck = sanitizeImageUrl(body.imageUrl);

      if (!title || title.length > 80) {
        return jsonResponse({ error: "Informe o nome do patrocinador (até 80 caracteres)." }, 400);
      }
      if (!description || description.length > 180) {
        return jsonResponse({ error: "Informe o texto do banner (até 180 caracteres)." }, 400);
      }
      if (!cta || cta.length > 40) {
        return jsonResponse({ error: "Informe o texto do botão (até 40 caracteres)." }, 400);
      }
      if (!link || link.length > 500 || !isValidHttpUrl(link)) {
        return jsonResponse({ error: "Informe um link válido começando com https:// ou http://." }, 400);
      }
      if ('error' in imageCheck) {
        return jsonResponse({ error: imageCheck.error }, 400);
      }

      const preset = SPONSOR_STYLE_PRESETS[styleKey] || SPONSOR_STYLE_PRESETS.brasil;
      const now = Date.now();
      const id = `sponsor_${now.toString(36)}_${toHex(crypto.getRandomValues(new Uint8Array(4)))}`;
      this.ctx.storage.sql.exec(
        "INSERT INTO sponsors (id, title, description, cta, link, image_url, active, color, text_color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        title,
        description,
        cta,
        link,
        imageCheck.value,
        active ? 1 : 0,
        preset.color,
        preset.textColor,
        now,
        now
      );

      return jsonResponse(
        {
          success: true,
          sponsor: {
            id,
            title,
            description,
            cta,
            link,
            imageUrl: imageCheck.value,
            active,
            color: preset.color,
            textColor: preset.textColor,
            createdAt: now,
            updatedAt: now,
          },
        },
        201
      );
    }

    if (pathname.startsWith("/sponsors/") && (method === "PUT" || method === "PATCH")) {
      if (!this.isAdminAuthenticated(request)) {
        return jsonResponse({ error: "Acesso restrito ao administrador." }, 401);
      }
      const id = decodeURIComponent(pathname.slice("/sponsors/".length)).trim();
      if (!SPONSOR_ID_REGEX.test(id)) {
        return jsonResponse({ error: "Identificador de patrocinador inválido." }, 400);
      }
      const existingRows = this.ctx.storage.sql
        .exec<SponsorRow>(
          "SELECT id, title, description, cta, link, image_url, active, color, text_color, created_at, updated_at FROM sponsors WHERE id = ?",
          id
        )
        .toArray();
      if (existingRows.length === 0) {
        return jsonResponse({ error: "Patrocinador não encontrado." }, 404);
      }
      const existing = existingRows[0];

      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "Corpo JSON inválido." }, 400);
      }

      const nextTitle =
        body.title !== undefined
          ? (typeof body.title === "string" ? body.title.trim() : "")
          : body.name !== undefined
            ? (typeof body.name === "string" ? body.name.trim() : "")
            : existing.title;
      const nextDescription =
        body.description !== undefined
          ? (typeof body.description === "string" ? body.description.trim() : "")
          : existing.description;
      const nextCta =
        body.cta !== undefined
          ? (typeof body.cta === "string" ? body.cta.trim() : "")
          : existing.cta;
      const nextLink =
        body.link !== undefined
          ? (typeof body.link === "string" ? body.link.trim() : "")
          : existing.link;
      const nextActive = body.active !== undefined ? Boolean(body.active) : Boolean(existing.active);
      const imageCheck =
        body.imageUrl !== undefined
          ? sanitizeImageUrl(body.imageUrl)
          : ({ ok: true, value: existing.image_url || "" } as const);

      if (!nextTitle || nextTitle.length > 80) {
        return jsonResponse({ error: "Informe o nome do patrocinador (até 80 caracteres)." }, 400);
      }
      if (!nextDescription || nextDescription.length > 180) {
        return jsonResponse({ error: "Informe o texto do banner (até 180 caracteres)." }, 400);
      }
      if (!nextCta || nextCta.length > 40) {
        return jsonResponse({ error: "Informe o texto do botão (até 40 caracteres)." }, 400);
      }
      if (!nextLink || nextLink.length > 500 || !isValidHttpUrl(nextLink)) {
        return jsonResponse({ error: "Informe um link válido começando com https:// ou http://." }, 400);
      }
      if ('error' in imageCheck) {
        return jsonResponse({ error: imageCheck.error }, 400);
      }

      const styleKey = typeof body.styleKey === "string" ? body.styleKey.trim() : "";
      const preset = styleKey && SPONSOR_STYLE_PRESETS[styleKey] ? SPONSOR_STYLE_PRESETS[styleKey] : null;
      const nextColor = preset ? preset.color : existing.color;
      const nextTextColor = preset ? preset.textColor : existing.text_color;
      const updatedAt = Date.now();

      this.ctx.storage.sql.exec(
        "UPDATE sponsors SET title = ?, description = ?, cta = ?, link = ?, image_url = ?, active = ?, color = ?, text_color = ?, updated_at = ? WHERE id = ?",
        nextTitle,
        nextDescription,
        nextCta,
        nextLink,
        imageCheck.value,
        nextActive ? 1 : 0,
        nextColor,
        nextTextColor,
        updatedAt,
        id
      );

      return jsonResponse({
        success: true,
        sponsor: {
          id,
          title: nextTitle,
          description: nextDescription,
          cta: nextCta,
          link: nextLink,
          imageUrl: imageCheck.value,
          active: nextActive,
          color: nextColor,
          textColor: nextTextColor,
          createdAt: existing.created_at,
          updatedAt,
        },
      });
    }

    if (pathname.startsWith("/sponsors/") && method === "DELETE") {
      if (!this.isAdminAuthenticated(request)) {
        return jsonResponse({ error: "Acesso restrito ao administrador." }, 401);
      }
      const id = decodeURIComponent(pathname.slice("/sponsors/".length)).trim();
      if (!SPONSOR_ID_REGEX.test(id)) {
        return jsonResponse({ error: "Identificador de patrocinador inválido." }, 400);
      }
      const existingRows = this.ctx.storage.sql
        .exec<{ id: string }>("SELECT id FROM sponsors WHERE id = ?", id)
        .toArray();
      if (existingRows.length === 0) {
        return jsonResponse({ error: "Patrocinador não encontrado." }, 404);
      }
      this.ctx.storage.sql.exec("DELETE FROM sponsors WHERE id = ?", id);
      return jsonResponse({ success: true });
    }

    if (pathname === "/registration/status" && method === "GET") {
      const deviceId = sanitizeDeviceId(url.searchParams.get("device_id"));
      if (!deviceId) {
        return jsonResponse({ registered: false });
      }
      const rows = this.ctx.storage.sql
        .exec<UserRegistrationRow>(
          "SELECT device_id, name, email, phone, device_os, device_model, device_label, installation_number, painel_synced, verified_at, updated_at FROM user_registrations WHERE device_id = ?",
          deviceId
        )
        .toArray();
      if (rows.length === 0) {
        return jsonResponse({ registered: false });
      }
      const row = rows[0];
      return jsonResponse({
        registered: true,
        registration: {
          verified: true,
          device_id: row.device_id,
          name: row.name,
          email: maskEmail(row.email),
          phone: row.phone,
          device_os: row.device_os,
          device_model: row.device_model,
          installation_number: row.installation_number,
          painel_synced: Boolean(row.painel_synced),
          verified_at: row.verified_at,
        },
      });
    }

    if (pathname === "/registration/request-code" && method === "POST") {
      const clientKey =
        request.headers.get("cf-connecting-ip") ||
        (request.headers.get("x-forwarded-for") || "").split(",")[0]?.trim() ||
        "unknown";
      const now = Date.now();
      const rateKey = `otp:${clientKey}`;
      const rateRows = this.ctx.storage.sql
        .exec<AuthAttemptRow>(
          "SELECT client_key, count, reset_at FROM registration_rate_limits WHERE client_key = ?",
          rateKey
        )
        .toArray();
      if (rateRows.length > 0 && now <= rateRows[0].reset_at && rateRows[0].count >= REGISTRATION_MAX_REQUESTS_PER_WINDOW) {
        return jsonResponse(
          { error: "Muitas solicitações de código. Aguarde alguns minutos e tente novamente." },
          429
        );
      }

      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "Corpo JSON inválido." }, 400);
      }

      const deviceId = sanitizeDeviceId(body.device_id);
      const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const rawPhone = typeof body.phone === "string" ? body.phone.trim() : "";
      const phoneDigits = normalizePhoneDigits(rawPhone);
      const deviceOs =
        typeof body.device_os === "string" && body.device_os.trim()
          ? body.device_os.trim().slice(0, 60)
          : "Outro";
      const deviceModel =
        typeof body.device_model === "string" && body.device_model.trim()
          ? body.device_model.trim().slice(0, 60)
          : "Aparelho";
      const deviceLabel =
        typeof body.device_label === "string" && body.device_label.trim()
          ? body.device_label.trim().slice(0, 80)
          : `${deviceModel} • ${deviceOs}`.slice(0, 80);

      if (!deviceId) {
        return jsonResponse({ error: "Não foi possível identificar este aparelho." }, 400);
      }
      if (name.length < 3 || name.length > 100) {
        return jsonResponse({ error: "Informe seu nome completo." }, 400);
      }
      if (!isValidEmail(email)) {
        return jsonResponse({ error: "Informe um endereço de e-mail válido." }, 400);
      }
      if (phoneDigits.length < 10 || phoneDigits.length > 15) {
        return jsonResponse({ error: "Informe um número de celular válido com DDD." }, 400);
      }

      // Se este aparelho já concluiu cadastro anteriormente, libera sem reenviar código
      const existingReg = this.ctx.storage.sql
        .exec<UserRegistrationRow>(
          "SELECT device_id, name, email, phone, device_os, device_model, device_label, installation_number, painel_synced, verified_at, updated_at FROM user_registrations WHERE device_id = ?",
          deviceId
        )
        .toArray();
      if (existingReg.length > 0) {
        return jsonResponse({
          alreadyRegistered: true,
          error: "Este aparelho já está cadastrado e confirmado.",
        }, 409);
      }

      const existingOtpRows = this.ctx.storage.sql
        .exec<RegistrationOtpRow>(
          "SELECT device_id, email, name, phone, device_os, device_model, device_label, code_hash, salt, expires_at, attempts, created_at, resend_available_at FROM registration_otps WHERE device_id = ?",
          deviceId
        )
        .toArray();
      if (existingOtpRows.length > 0 && now < existingOtpRows[0].resend_available_at) {
        const waitSeconds = Math.ceil((existingOtpRows[0].resend_available_at - now) / 1000);
        return jsonResponse(
          {
            error: `Aguarde ${waitSeconds}s para solicitar um novo código.`,
            resendAfterSeconds: waitSeconds,
          },
          429
        );
      }

      const phoneFormatted = formatPhoneDisplay(rawPhone);
      const otpCode = generateOtpCode();
      const sendResult = await sendOtpEmailViaResend(this.env, {
        toEmail: email,
        name,
        code: otpCode,
      });

      if ("error" in sendResult) {
        return jsonResponse(
          { error: sendResult.error, code: sendResult.code },
          sendResult.status
        );
      }

      const saltHex = toHex(crypto.getRandomValues(new Uint8Array(16)));
      const codeHash = await hashOtpCode(otpCode, saltHex);
      const expiresAt = now + REGISTRATION_OTP_TTL_MS;
      const resendAvailableAt = now + REGISTRATION_RESEND_COOLDOWN_MS;

      this.ctx.storage.sql.exec(
        `INSERT INTO registration_otps (
          device_id, email, name, phone, device_os, device_model, device_label,
          code_hash, salt, expires_at, attempts, created_at, resend_available_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        ON CONFLICT(device_id) DO UPDATE SET
          email = excluded.email,
          name = excluded.name,
          phone = excluded.phone,
          device_os = excluded.device_os,
          device_model = excluded.device_model,
          device_label = excluded.device_label,
          code_hash = excluded.code_hash,
          salt = excluded.salt,
          expires_at = excluded.expires_at,
          attempts = 0,
          created_at = excluded.created_at,
          resend_available_at = excluded.resend_available_at`,
        deviceId,
        email,
        name,
        phoneFormatted,
        deviceOs,
        deviceModel,
        deviceLabel,
        codeHash,
        saltHex,
        expiresAt,
        now,
        resendAvailableAt
      );

      if (rateRows.length === 0 || now > rateRows[0].reset_at) {
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO registration_rate_limits (client_key, count, reset_at) VALUES (?, ?, ?)",
          rateKey,
          1,
          now + REGISTRATION_RATE_WINDOW_MS
        );
      } else {
        this.ctx.storage.sql.exec(
          "UPDATE registration_rate_limits SET count = ? WHERE client_key = ?",
          rateRows[0].count + 1,
          rateKey
        );
      }

      return jsonResponse({
        ok: true,
        expiresInSeconds: Math.floor(REGISTRATION_OTP_TTL_MS / 1000),
        resendAfterSeconds: Math.floor(REGISTRATION_RESEND_COOLDOWN_MS / 1000),
        emailMasked: maskEmail(email),
      });
    }

    if (pathname === "/registration/verify-code" && method === "POST") {
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "Corpo JSON inválido." }, 400);
      }

      const deviceId = sanitizeDeviceId(body.device_id);
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const code = typeof body.code === "string" ? body.code.replace(/\D/g, "").trim() : "";

      if (!deviceId || !isValidEmail(email) || code.length !== 6) {
        return jsonResponse({ error: "Informe o código de 6 dígitos enviado para o seu e-mail." }, 400);
      }

      const rows = this.ctx.storage.sql
        .exec<RegistrationOtpRow>(
          "SELECT device_id, email, name, phone, device_os, device_model, device_label, code_hash, salt, expires_at, attempts, created_at, resend_available_at FROM registration_otps WHERE device_id = ?",
          deviceId
        )
        .toArray();

      if (rows.length === 0) {
        return jsonResponse(
          { error: "Nenhum código pendente encontrado. Solicite um novo código." },
          404
        );
      }

      const pending = rows[0];
      const now = Date.now();

      if (pending.email !== email) {
        return jsonResponse(
          { error: "O e-mail informado não corresponde ao código enviado. Solicite um novo código." },
          400
        );
      }

      if (now > pending.expires_at) {
        this.ctx.storage.sql.exec("DELETE FROM registration_otps WHERE device_id = ?", deviceId);
        return jsonResponse(
          { error: "Este código expirou. Toque em Reenviar código para receber um novo." },
          400
        );
      }

      if (pending.attempts >= REGISTRATION_MAX_VERIFY_ATTEMPTS) {
        this.ctx.storage.sql.exec("DELETE FROM registration_otps WHERE device_id = ?", deviceId);
        return jsonResponse(
          { error: "Número máximo de tentativas excedido. Solicite um novo código." },
          429
        );
      }

      const isValid = await verifyOtpCodeHash(code, pending.salt, pending.code_hash);
      if (!isValid) {
        const nextAttempts = pending.attempts + 1;
        this.ctx.storage.sql.exec(
          "UPDATE registration_otps SET attempts = ? WHERE device_id = ?",
          nextAttempts,
          deviceId
        );
        const remaining = REGISTRATION_MAX_VERIFY_ATTEMPTS - nextAttempts;
        return jsonResponse(
          {
            error:
              remaining > 0
                ? `Código incorreto. Você ainda tem ${remaining} tentativa(s).`
                : "Código incorreto. Limite atingido; solicite um novo código.",
          },
          401
        );
      }

      // Código confirmado! Remove o OTP imediatamente para impedir reutilização
      this.ctx.storage.sql.exec("DELETE FROM registration_otps WHERE device_id = ?", deviceId);

      const verifiedAt = new Date().toISOString();

      // SOMENTE agora registra a instalação no Painel Rarb Coding
      const painelResult = await registerInstallationInPainel({
        device_id: pending.device_id,
        name: pending.name,
        email: pending.email,
        phone: pending.phone,
        device_os: pending.device_os,
        device_model: pending.device_model,
        device_label: pending.device_label,
        verified_at: verifiedAt,
      });

      this.ctx.storage.sql.exec(
        `INSERT INTO user_registrations (
          device_id, name, email, phone, device_os, device_model, device_label,
          installation_number, painel_synced, verified_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(device_id) DO UPDATE SET
          name = excluded.name,
          email = excluded.email,
          phone = excluded.phone,
          device_os = excluded.device_os,
          device_model = excluded.device_model,
          device_label = excluded.device_label,
          installation_number = COALESCE(excluded.installation_number, user_registrations.installation_number),
          painel_synced = excluded.painel_synced,
          verified_at = excluded.verified_at,
          updated_at = excluded.updated_at`,
        pending.device_id,
        pending.name,
        pending.email,
        pending.phone,
        pending.device_os,
        pending.device_model,
        painelResult.rich_label,
        painelResult.installation_number,
        painelResult.synced ? 1 : 0,
        verifiedAt,
        now
      );

      return jsonResponse({
        ok: true,
        painelSynced: painelResult.synced,
        painel: painelResult.data,
        registration: {
          verified: true,
          device_id: pending.device_id,
          name: pending.name,
          email: pending.email,
          phone: pending.phone,
          device_os: pending.device_os,
          device_model: pending.device_model,
          installation_number: painelResult.installation_number,
          painel_synced: painelResult.synced,
          verified_at: verifiedAt,
        },
      });
    }

    if (pathname === "/registration/sync-painel" && method === "POST") {
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "Corpo JSON inválido." }, 400);
      }

      const deviceId = sanitizeDeviceId(body.device_id);
      if (!deviceId) {
        return jsonResponse({ error: "Informe device_id." }, 400);
      }

      const rows = this.ctx.storage.sql
        .exec<UserRegistrationRow>(
          "SELECT device_id, name, email, phone, device_os, device_model, device_label, installation_number, painel_synced, verified_at, updated_at FROM user_registrations WHERE device_id = ?",
          deviceId
        )
        .toArray();

      if (rows.length === 0) {
        return jsonResponse({ ok: false, error: "Instalação não cadastrada." }, 404);
      }

      const row = rows[0];
      const now = Date.now();
      const force = Boolean(body.force);
      if (!force && row.painel_synced && now - row.updated_at < 60_000) {
        return jsonResponse({
          ok: true,
          synced: true,
          skipped: true,
          installation_number: row.installation_number,
        });
      }

      const nextDeviceOs =
        typeof body.device_os === "string" && body.device_os.trim()
          ? body.device_os.trim().slice(0, 60)
          : row.device_os;
      const nextDeviceModel =
        typeof body.device_model === "string" && body.device_model.trim()
          ? body.device_model.trim().slice(0, 60)
          : row.device_model;

      const painelResult = await registerInstallationInPainel({
        device_id: row.device_id,
        name: row.name,
        email: row.email,
        phone: row.phone,
        device_os: nextDeviceOs,
        device_model: nextDeviceModel,
        device_label: row.device_label,
        verified_at: row.verified_at,
      });

      this.ctx.storage.sql.exec(
        "UPDATE user_registrations SET device_os = ?, device_model = ?, device_label = ?, installation_number = COALESCE(?, installation_number), painel_synced = ?, updated_at = ? WHERE device_id = ?",
        nextDeviceOs,
        nextDeviceModel,
        painelResult.rich_label,
        painelResult.installation_number,
        painelResult.synced ? 1 : 0,
        now,
        row.device_id
      );

      return jsonResponse({
        ok: true,
        synced: painelResult.synced,
        installation_number: painelResult.installation_number ?? row.installation_number,
      });
    }

    return jsonResponse({ error: "Rota interna não encontrada." }, 404);
  }
}

const getSchedulerStub = (env: WorkerEnv) => {
  if (!env?.PUSH_SCHEDULER) {
    throw new Error("Serviço de agendamento de notificações indisponível.");
  }
  const id = env.PUSH_SCHEDULER.idFromName("agendei-global-push-v1");
  return env.PUSH_SCHEDULER.get(id);
};

const forwardToScheduler = async (
  env: WorkerEnv,
  path: string,
  request?: Request
): Promise<Response> => {
  if (!env?.PUSH_SCHEDULER) {
    return jsonResponse(
      { ok: false, error: "Serviço de agendamento de notificações indisponível." },
      503
    );
  }
  const stub = getSchedulerStub(env);
  if (request) {
    const targetUrl = new URL(path, "https://push-scheduler.internal");
    const originalUrl = new URL(request.url);
    targetUrl.search = originalUrl.search;
    const method = request.method.toUpperCase();
    const isRead = method === "GET" || method === "HEAD";
    const bodyText = isRead ? undefined : await request.text();
    const headers = new Headers();
    if (!isRead) {
      headers.set("Content-Type", request.headers.get("Content-Type") || "application/json");
    }
    const authHeader = request.headers.get("authorization");
    if (authHeader) {
      headers.set("Authorization", authHeader);
    }
    const cfIp = request.headers.get("cf-connecting-ip");
    if (cfIp) {
      headers.set("CF-Connecting-IP", cfIp);
    }
    const forwardedFor = request.headers.get("x-forwarded-for");
    if (forwardedFor) {
      headers.set("X-Forwarded-For", forwardedFor);
    }
    return stub.fetch(
      new Request(targetUrl.toString(), {
        method,
        headers,
        body: bodyText,
      })
    );
  }
  return stub.fetch(new Request(`https://push-scheduler.internal${path}`, { method: "POST" }));
};

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    try {
      if (pathname === "/api/analyze-meeting" || pathname === "/analyze-meeting") {
        if (method === "OPTIONS") {
          return handleAnalyzeMeetingOptions();
        }
        if (method === "POST") {
          return handleAnalyzeMeetingRequest(request, env);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/push-vapid-public-key" || pathname === "/push-vapid-public-key") {
        if (method === "GET") {
          return await forwardToScheduler(env, "/vapid-public-key", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/push-status" || pathname === "/push-status") {
        if (method === "GET") {
          return await forwardToScheduler(env, "/status", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/push-subscribe" || pathname === "/push-subscribe") {
        if (method === "POST") {
          return await forwardToScheduler(env, "/subscribe", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/push-schedule" || pathname === "/push-schedule") {
        if (method === "POST") {
          return await forwardToScheduler(env, "/schedule", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/push-sync" || pathname === "/push-sync") {
        if (method === "POST") {
          return await forwardToScheduler(env, "/sync", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/push-test" || pathname === "/push-test") {
        if (method === "POST") {
          return await forwardToScheduler(env, "/test", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (
        pathname === "/api/cron/check-reminders" ||
        pathname === "/cron/check-reminders"
      ) {
        const configuredSecret = (env.CRON_SECRET || "").trim();
        if (configuredSecret) {
          const auth = request.headers.get("authorization") || "";
          if (auth !== `Bearer ${configuredSecret}`) {
            return jsonResponse({ error: "Não autorizado." }, 401);
          }
        }
        return await forwardToScheduler(env, "/dispatch");
      }

      if (pathname === "/api/sponsors" || pathname === "/sponsors") {
        if (method === "GET" || method === "POST") {
          return await forwardToScheduler(env, "/sponsors", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/sponsors/admin/status" || pathname === "/sponsors/admin/status") {
        if (method === "GET") {
          return await forwardToScheduler(env, "/sponsors/admin/status", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/sponsors/admin/setup" || pathname === "/sponsors/admin/setup") {
        if (method === "POST") {
          return await forwardToScheduler(env, "/sponsors/admin/setup", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/sponsors/admin/login" || pathname === "/sponsors/admin/login") {
        if (method === "POST") {
          return await forwardToScheduler(env, "/sponsors/admin/login", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/sponsors/admin/logout" || pathname === "/sponsors/admin/logout") {
        if (method === "POST") {
          return await forwardToScheduler(env, "/sponsors/admin/logout", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/sponsors/admin/list" || pathname === "/sponsors/admin/list") {
        if (method === "GET") {
          return await forwardToScheduler(env, "/sponsors/admin/list", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname.startsWith("/api/sponsors/") || pathname.startsWith("/sponsors/")) {
        const subId = pathname.startsWith("/api/sponsors/")
          ? pathname.slice("/api/sponsors/".length)
          : pathname.slice("/sponsors/".length);
        if (subId && !subId.includes("/")) {
          if (method === "PUT" || method === "PATCH" || method === "DELETE") {
            return await forwardToScheduler(env, `/sponsors/${subId}`, request);
          }
          return jsonResponse({ error: "Método não permitido." }, 405);
        }
      }

      if (pathname === "/api/registration/status" || pathname === "/registration/status") {
        if (method === "GET") {
          return await forwardToScheduler(env, "/registration/status", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/registration/request-code" || pathname === "/registration/request-code") {
        if (method === "POST") {
          return await forwardToScheduler(env, "/registration/request-code", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/registration/verify-code" || pathname === "/registration/verify-code") {
        if (method === "POST") {
          return await forwardToScheduler(env, "/registration/verify-code", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/registration/sync-painel" || pathname === "/registration/sync-painel") {
        if (method === "POST") {
          return await forwardToScheduler(env, "/registration/sync-painel", request);
        }
        return jsonResponse({ error: "Método não permitido." }, 405);
      }

      if (pathname === "/api/health" || pathname === "/health") {
        return jsonResponse({
          status: "ok",
          runtime: "cloudflare-worker",
          hasGeminiKey: Boolean(env?.GEMINI_API_KEY?.trim()),
          hasPushScheduler: Boolean(env?.PUSH_SCHEDULER),
          hasEmailService: Boolean(env?.RESEND_API_KEY?.trim() && env?.EMAIL_FROM?.trim()),
        });
      }

      if (pathname.startsWith("/api/")) {
        return jsonResponse({ error: "Rota de API não encontrada no Worker." }, 404);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erro interno no servidor.";
      return jsonResponse({ error: msg }, 500);
    }

    if (env?.ASSETS && typeof env.ASSETS.fetch === "function") {
      try {
        const assetResponse = await env.ASSETS.fetch(request);
        if (assetResponse.status !== 404) {
          return assetResponse;
        }
      } catch {
        // Fallback para index.html abaixo
      }

      // Retorno SPA apenas para rotas de página (nunca retorna HTML para arquivos JS/CSS/imagens ausentes)
      if (method === "GET" || method === "HEAD") {
        const isStaticAssetRequest =
          pathname.startsWith("/assets/") ||
          /\.(?:js|mjs|cjs|css|map|json|webmanifest|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|wasm)$/i.test(
            pathname
          );
        if (isStaticAssetRequest) {
          return new Response("Not Found", {
            status: 404,
            headers: { "Cache-Control": "no-store" },
          });
        }
        const indexUrl = new URL("/index.html", url.origin);
        return env.ASSETS.fetch(
          new Request(indexUrl.toString(), {
            method,
            headers: request.headers,
          })
        );
      }
    }

    return new Response("Not Found", { status: 404 });
  },

  async scheduled(_controller: ScheduledController, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(forwardToScheduler(env, "/dispatch").catch(() => undefined));
  },
};
