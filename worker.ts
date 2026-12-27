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
    return stub.fetch(
      new Request(targetUrl.toString(), {
        method,
        headers: isRead
          ? undefined
          : { "Content-Type": request.headers.get("Content-Type") || "application/json" },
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

      if (pathname === "/api/health" || pathname === "/health") {
        return jsonResponse({
          status: "ok",
          runtime: "cloudflare-worker",
          hasGeminiKey: Boolean(env?.GEMINI_API_KEY?.trim()),
          hasPushScheduler: Boolean(env?.PUSH_SCHEDULER),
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
