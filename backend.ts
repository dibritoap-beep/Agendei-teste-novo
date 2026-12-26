import express from "express";
import fs from "fs";
import os from "os";
import path from "path";
import { GoogleGenAI } from "@google/genai";
import webpush from "web-push";
import {
  buildFormalClosing,
  buildFormalOpening,
  formatClosingTime,
  formatMeetingMinutes,
} from "./src/utils/minutesFormat";

export const app = express();

app.use(express.json({ limit: '10mb' }));

// Helper handler: Health Check
const handleHealth = (_req: express.Request, res: express.Response) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
};

const formatDateBR = (dateStr?: string) => {
  if (!dateStr) return new Date().toLocaleDateString('pt-BR');
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return dateStr.split('-').reverse().join('/');
  }
  return dateStr;
};

const formatDateExtensoBR = (dateStr?: string) => {
  const baseDate =
    dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
      ? new Date(`${dateStr}T12:00:00`)
      : new Date();
  return baseDate.toLocaleDateString('pt-BR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
};

// Helper handler: Analyze Meeting
const handleAnalyzeMeeting = async (req: express.Request, res: express.Response) => {
  const {
    transcript = '',
    language = 'Português',
    activeAppointmentTitle = '',
    activeAppointmentDate = '',
    activeAppointmentTime = '',
    activeAppointmentLocation = '',
    closingTime = '',
  } = req.body || {};

  const cleanTranscript = typeof transcript === 'string' ? transcript.trim() : '';
  if (!cleanTranscript) {
    return res.status(400).json({
      error: "Nenhum comentário ou nota foi informado para gerar a ata.",
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: "Chave da API Gemini não configurada no servidor.",
    });
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const formattedDate = formatDateBR(activeAppointmentDate);
    const formattedTime =
      activeAppointmentTime ||
      new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const formattedLocation = activeAppointmentLocation?.trim() || 'Local não informado';
    const fullDateExtenso = formatDateExtensoBR(activeAppointmentDate);
    const resolvedClosingTime = formatClosingTime(closingTime);
    const formalOpening = buildFormalOpening(activeAppointmentDate);
    const formalClosing = buildFormalClosing(resolvedClosingTime);

    const contextInfo = `
Compromisso: ${activeAppointmentTitle || 'Reunião Executiva'}
Data: ${formattedDate}
Horário de início: ${formattedTime}
Horário de encerramento: ${resolvedClosingTime}
Local: ${formattedLocation}
Data por extenso: ${fullDateExtenso}
`;

    const requestPayload = {
      model: "gemini-helium",
      input: `Contexto do Compromisso:\n${contextInfo}\n\nComentário completo capturado na reunião (leia na íntegra para compreender tudo, mas NÃO transcreva nem repita o texto integral na ata):\n"${cleanTranscript}"`,
      system_instruction: `Você é a inteligência executiva do sistema "AGENDEI", especializada em elaborar Atas Executivas sucintas em ${language || 'Português'}.

PRINCÍPIO FUNDAMENTAL (OBRIGATÓRIO):
Você ouve e analisa o comentário inteiro para não perder nenhuma decisão relevante, mas deve construir APENAS um resumo executivo sucinto.
- PROIBIDO fazer leitura na íntegra, transcrição literal, relato passo a passo de tudo o que foi falado ou reprodução de trechos longos da fala.
- Elimine saudações, rodeios, repetições, exemplos secundários e comentários paralelos.
- Sintetize exclusivamente: (1) o que foi discutido e (2) os principais encaminhamentos.

FORMATO OFICIAL OBRIGATÓRIO (siga exatamente esta ordem, sem títulos extras acima da abertura e sem blocos extras após o encerramento):

${formalOpening}

### RESUMO EXECUTIVO
[Redija em NO MÁXIMO 1 parágrafo curto (2 a 4 frases diretas) o que foi discutido e o alinhamento central da reunião.]

### PRINCIPAIS ENCAMINHAMENTOS
* [Encaminhamento principal 1 — objetivo, curto, com responsável e prazo somente se mencionados]
* [Encaminhamento principal 2 — objetivo, curto]
(Liste apenas os encaminhamentos concretos e essenciais, no máximo 5 tópicos curtos. Caso não haja ações futuras explícitas, registre de 1 a 2 sínteses objetivas das definições do encontro.)

${formalClosing}

DIRETRIZES ADICIONAIS:
1. Idioma: Português do Brasil (PT-BR).
2. A primeira linha da ata deve ser EXATAMENTE: "${formalOpening}"
3. A última linha da ata deve ser EXATAMENTE: "${formalClosing}"
4. Não inclua cabeçalhos extras como "DATA E HORÁRIO:", "PRESENTES:" ou "LOCAL E DATA:".
5. Não utilize emojis para garantir compatibilidade perfeita na exportação em PDF e Word.
6. Não invente nomes, datas, prazos ou decisões não mencionados no comentário ou no contexto.`,
      store: false,
      generation_config: {
        thinking_level: "low" as const,
      },
      response_format: {
        type: "text" as const,
        mime_type: "application/json" as const,
        schema: {
          type: "object",
          properties: {
            markdownReport: {
              type: "string",
              description: "Ata executiva sucinta em Markdown com resumo do que foi discutido e principais encaminhamentos, sem transcrição na íntegra.",
            },
          },
          required: ["markdownReport"],
        },
      },
    };

    let interaction: any;
    let lastErr: any;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        interaction = await ai.interactions.create(requestPayload);
        break;
      } catch (err: any) {
        lastErr = err;
        const status = err?.status || err?.statusCode;
        if (attempt === 0 && (!status || status === 429 || status >= 500)) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          continue;
        }
        throw err;
      }
    }

    if (!interaction && lastErr) {
      throw lastErr;
    }

    let text = (interaction?.output_text || '').trim();
    if (text.startsWith('```')) {
      text = text.replace(/^```(?:json|markdown|md)?\s*/i, '').replace(/\s*```$/, '').trim();
    }

    try {
      const jsonResponse = JSON.parse(text);
      if (jsonResponse && typeof jsonResponse.markdownReport === 'string' && jsonResponse.markdownReport.trim()) {
        return res.json({
          markdownReport: formatMeetingMinutes(jsonResponse.markdownReport.trim(), {
            date: activeAppointmentDate,
            closingTime: resolvedClosingTime,
          }),
        });
      }
    } catch {
      if (text && !text.startsWith('{') && (text.includes('#') || text.length > 40)) {
        return res.json({
          markdownReport: formatMeetingMinutes(text, {
            date: activeAppointmentDate,
            closingTime: resolvedClosingTime,
          }),
        });
      }
    }

    return res.status(502).json({
      error: "Não foi possível gerar o resumo executivo da ata. Tente novamente.",
    });
  } catch (error: any) {
    console.error("Analyze Meeting Error:", error);
    return res.status(502).json({
      error: error?.message || "Erro ao processar a ata executiva no servidor.",
    });
  }
};

// Helper handler: Voice Assistant
const handleVoiceAssistant = async (req: express.Request, res: express.Response) => {
  try {
    const { message = '', history = [], selectedDate = '' } = req.body || {};
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      console.warn("GEMINI_API_KEY is not configured. Returning fallback directive.");
      return res.json({ fallback: true, text: "Chave da API não configurada. Usando assistente local." });
    }

    const ai = new GoogleGenAI({ 
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });

    const today = new Date().toISOString().split('T')[0];
    const now = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const userSelectedDate = selectedDate ? new Date(selectedDate).toISOString().split('T')[0] : today;

    const formattedHistory = Array.isArray(history) && history.length > 0
      ? history.map((msg: any) => `${msg.role === 'user' ? 'Usuário' : 'Assistente'}: ${msg.parts?.[0]?.text || ''}`).join('\n')
      : '';

    const promptInput = formattedHistory
      ? `Histórico recente:\n${formattedHistory}\n\nFala do usuário para agendamento:\n"${message}"`
      : `Fala do usuário para agendamento:\n"${message}"`;

    const interaction = await ai.interactions.create({
      model: "gemini-helium",
      input: promptInput,
      system_instruction: `Você é a inteligência de captação por voz do aplicativo AGENDEI.
Sua tarefa é interpretar a fala do usuário e preencher com precisão os 4 itens do cartão de agendamento:
1. O QUE É O COMPROMISSO: classifique o tipo principal exatamente como "Reunião", "Visita" ou "Agenda" em "tipo_compromisso", e preencha "titulo" com o nome claro do compromisso (ex: "Reunião com João", "Visita Técnica", "Agenda Dra. Maria").
2. HORÁRIO E DATA: interprete data e hora faladas em "data_inicio" no formato "YYYY-MM-DDTHH:mm:00" (ex: "às 15h" -> 15:00, "9 e meia" -> 09:30, "3 da tarde" -> 15:00, "meio-dia" -> 12:00).
   - DATA REAL ATUAL: ${today}
   - HORA ATUAL: ${now}
   - DATA SELECIONADA NO CALENDÁRIO: ${userSelectedDate}
   - Se o usuário disser "hoje" ou "amanhã", use a data real relativa a ${today}.
   - Se o usuário NÃO citar uma data específica, use a data selecionada no calendário (${userSelectedDate}).
3. LOCAL: extraia exatamente o local citado pelo usuário (ex: "Escritório Central", "Sala 2", "Prefeitura de Campinas", "Google Meet"). Se não houver local falado, retorne "".
4. ASSUNTOS: extraia todos os assuntos, pautas ou objetivos citados (ex: "Orçamento anual, metas e contrato"). Se não houver assuntos falados, retorne "".

Sempre defina is_scheduling=true quando o usuário descrever um compromisso, reunião, visita, agenda, horário, local ou assunto para agendar.`,
      store: false,
      generation_config: {
        thinking_level: "low",
      },
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: {
          type: "object",
          properties: {
            is_scheduling: { type: "boolean" },
            tipo_compromisso: {
              type: "string",
              description: "Deve ser 'Reunião', 'Visita' ou 'Agenda'."
            },
            titulo: { type: "string" },
            data_inicio: { type: "string" },
            duracao_minutos: { type: "integer" },
            local: { type: "string" },
            assuntos: { type: "string" },
            me_ligar_antes: { type: "boolean" },
            resposta_curta: { type: "string" }
          },
          required: [
            "is_scheduling",
            "tipo_compromisso",
            "titulo",
            "data_inicio",
            "local",
            "assuntos"
          ]
        }
      }
    });

    const rawOutput = (interaction.output_text || '').trim();
    const cleanedJson = rawOutput
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();

    const parsed = JSON.parse(cleanedJson || '{}');
    const rawType = String(parsed.tipo_compromisso || '').toLowerCase();
    const normalizedType = rawType.includes('reuni')
      ? 'Reunião'
      : rawType.includes('visit')
        ? 'Visita'
        : 'Agenda';

    const rawLocal = String(parsed.local || '').trim();
    const normalizedLocal = /^(não informado|nao informado|não definido|nao definido|nenhum|n\/a)$/i.test(rawLocal)
      ? ''
      : rawLocal;

    const args = {
      titulo: String(parsed.titulo || '').trim() || normalizedType,
      data_inicio: String(parsed.data_inicio || `${userSelectedDate}T09:00:00`),
      duration: Number(parsed.duracao_minutos) > 0 ? Number(parsed.duracao_minutos) : 30,
      descricao: String(parsed.assuntos || '').trim(),
      local: normalizedLocal,
      categoria: normalizedType,
      me_ligar_antes: !!parsed.me_ligar_antes,
    };

    return res.json({
      text: parsed.resposta_curta || "Compromisso interpretado com sucesso.",
      toolCalls: parsed.is_scheduling !== false
        ? [{ name: 'create_appointment', args }]
        : [],
    });
  } catch (error: any) {
    console.error("Voice Assistant Error:", error);
    res.status(500).json({ error: error.message });
  }
};

// ==========================================
// WEB PUSH NOTIFICATIONS (BACKGROUND ALERTS)
// ==========================================
// Chaves VAPID permanentes padrão do AGENDEI (podem ser sobrescritas por variáveis de ambiente)
const DEFAULT_VAPID_PUBLIC = 'BIUatPKLDp5ebV9MQvxz1Ik4imaKcU6me0cRGO1EuzKGHtLa2ZZ-4PuKwCaKUAtosZTow8H7SMPWDhofsFDLJwE';
const DEFAULT_VAPID_PRIVATE = 'XLaVilpQrkezGVP7A_b9WBZa22kRwRa9O6eekWB_r4M';

const vapidKeys = {
  publicKey: process.env.VAPID_PUBLIC_KEY || DEFAULT_VAPID_PUBLIC,
  privateKey: process.env.VAPID_PRIVATE_KEY || DEFAULT_VAPID_PRIVATE
};

try {
  webpush.setVapidDetails(
    'mailto:contato@agendei.app',
    vapidKeys.publicKey,
    vapidKeys.privateKey
  );
} catch (err) {
  console.error("Vapid initialization error:", err);
}

interface StoredSubscription {
  endpoint: string;
  deviceId?: string;
  subscription: webpush.PushSubscription;
  updatedAt: number;
}

interface ScheduledPushItem {
  id: string;
  deviceId?: string;
  targetTimestamp: number;
  title: string;
  body: string;
  callAlert: boolean;
  appointmentId?: string;
  kind?: 'at_time' | 'reminder' | 'test';
  tag?: string;
  attempts?: number;
}

interface PushStoreData {
  subscriptions: StoredSubscription[];
  scheduledPushes: ScheduledPushItem[];
  dispatchedIds: Record<string, number>;
}

const resolvePushStorePath = (): string => {
  const preferredDir = process.env.PUSH_STORE_DIR
    ? path.resolve(process.env.PUSH_STORE_DIR)
    : path.join(process.cwd(), '.data');
  try {
    fs.mkdirSync(preferredDir, { recursive: true });
    fs.accessSync(preferredDir, fs.constants.W_OK);
    return path.join(preferredDir, 'push-store.json');
  } catch {
    const fallbackDir = path.join(os.tmpdir(), 'agendei-data');
    try {
      fs.mkdirSync(fallbackDir, { recursive: true });
    } catch {
      // ignore fallback mkdir errors
    }
    return path.join(fallbackDir, 'push-store.json');
  }
};

const PUSH_STORE_FILE = resolvePushStorePath();

const loadPushStore = (): PushStoreData => {
  try {
    if (fs.existsSync(PUSH_STORE_FILE)) {
      const raw = fs.readFileSync(PUSH_STORE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
        scheduledPushes: Array.isArray(parsed.scheduledPushes) ? parsed.scheduledPushes : [],
        dispatchedIds: parsed.dispatchedIds && typeof parsed.dispatchedIds === 'object' ? parsed.dispatchedIds : {},
      };
    }
  } catch (err) {
    console.warn("Não foi possível carregar push-store.json, iniciando vazio:", err);
  }
  return { subscriptions: [], scheduledPushes: [], dispatchedIds: {} };
};

let pushStore: PushStoreData = loadPushStore();

const savePushStore = () => {
  try {
    // Limpar IDs disparados há mais de 7 dias para manter o arquivo enxuto
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const [key, ts] of Object.entries(pushStore.dispatchedIds)) {
      if (typeof ts !== 'number' || ts < cutoff) {
        delete pushStore.dispatchedIds[key];
      }
    }

    const dir = path.dirname(PUSH_STORE_FILE);
    fs.mkdirSync(dir, { recursive: true });
    const tmpFile = `${PUSH_STORE_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(pushStore, null, 2), 'utf8');
    fs.renameSync(tmpFile, PUSH_STORE_FILE);
  } catch (err) {
    console.warn("Erro ao persistir push-store.json:", err);
  }
};

const isValidPushSubscription = (sub: any): sub is webpush.PushSubscription => {
  if (!sub || typeof sub !== 'object' || typeof sub.endpoint !== 'string') return false;
  try {
    const parsedUrl = new URL(sub.endpoint);
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') return false;
  } catch {
    return false;
  }
  return !!sub.keys && typeof sub.keys.p256dh === 'string' && typeof sub.keys.auth === 'string';
};

const sanitizeDeviceId = (raw: any): string | undefined => {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().slice(0, 120);
  return cleaned || undefined;
};

const upsertSubscription = (subscription: webpush.PushSubscription, deviceId?: string) => {
  const idx = pushStore.subscriptions.findIndex((s) => s.endpoint === subscription.endpoint);
  const entry: StoredSubscription = {
    endpoint: subscription.endpoint,
    deviceId: deviceId || (idx >= 0 ? pushStore.subscriptions[idx].deviceId : undefined),
    subscription,
    updatedAt: Date.now(),
  };
  if (idx >= 0) {
    pushStore.subscriptions[idx] = entry;
  } else {
    pushStore.subscriptions.push(entry);
  }
  savePushStore();
};

const getTargetSubscriptions = (deviceId?: string): StoredSubscription[] => {
  if (deviceId) {
    const matching = pushStore.subscriptions.filter((s) => s.deviceId === deviceId);
    if (matching.length > 0) return matching;
  }
  // Fallback para assinaturas legadas sem deviceId quando não há vínculo específico
  if (!deviceId) {
    return pushStore.subscriptions;
  }
  const unmapped = pushStore.subscriptions.filter((s) => !s.deviceId);
  return unmapped;
};

const PUSH_SEND_OPTIONS: webpush.RequestOptions = {
  TTL: 60 * 60,
  urgency: 'high',
};

const PUSH_RETRY_WINDOW_MS = 5 * 60 * 1000;
const PUSH_MAX_ATTEMPTS = 3;

let isDispatchingPushes = false;

const dispatchDuePushes = async (): Promise<{ processed: number; sentNotifications: number }> => {
  if (isDispatchingPushes) {
    return { processed: 0, sentNotifications: 0 };
  }
  isDispatchingPushes = true;
  try {
    const now = Date.now();
    const due = pushStore.scheduledPushes.filter((item) => item.targetTimestamp <= now);
    if (due.length === 0) {
      return { processed: 0, sentNotifications: 0 };
    }

    const remainingFuture = pushStore.scheduledPushes.filter((item) => item.targetTimestamp > now);
    const keepForRetry: ScheduledPushItem[] = [];
    let processedCount = 0;
    let sentNotifications = 0;
    const deadEndpoints = new Set<string>();

    for (const item of due) {
      const ageMs = now - item.targetTimestamp;
      const targets = getTargetSubscriptions(item.deviceId);

      // Se ainda não há assinatura cadastrada para o aparelho, mantém na fila dentro da janela de 5 min
      // para não perder o alerta caso o aparelho sincronize logo em seguida.
      if (targets.length === 0) {
        if (ageMs <= PUSH_RETRY_WINDOW_MS) {
          keepForRetry.push(item);
        } else {
          if (item.id && item.kind !== 'test') {
            pushStore.dispatchedIds[item.id] = now;
          }
          processedCount++;
        }
        continue;
      }

      const payload = JSON.stringify({
        title: item.title,
        body: item.body,
        callAlert: item.callAlert,
        appointmentId: item.appointmentId,
        kind: item.kind || 'at_time',
        tag: item.tag,
        timestamp: now,
        url: item.callAlert ? `/?call=true&title=${encodeURIComponent(item.title)}` : '/'
      });

      let deliveredToAny = false;
      let hadTransientFailure = false;

      for (const target of targets) {
        try {
          await webpush.sendNotification(target.subscription, payload, PUSH_SEND_OPTIONS);
          sentNotifications++;
          deliveredToAny = true;
        } catch (err: any) {
          if (err?.statusCode === 404 || err?.statusCode === 410) {
            deadEndpoints.add(target.endpoint);
          } else {
            hadTransientFailure = true;
            console.error("Error dispatching background push:", err?.message || err);
          }
        }
      }

      const nextAttempts = (item.attempts || 0) + 1;
      if (!deliveredToAny && hadTransientFailure && nextAttempts < PUSH_MAX_ATTEMPTS && ageMs <= PUSH_RETRY_WINDOW_MS) {
        keepForRetry.push({ ...item, attempts: nextAttempts });
      } else {
        processedCount++;
        if (item.id && item.kind !== 'test') {
          pushStore.dispatchedIds[item.id] = now;
        }
      }
    }

    pushStore.scheduledPushes = [...remainingFuture, ...keepForRetry];
    if (deadEndpoints.size > 0) {
      pushStore.subscriptions = pushStore.subscriptions.filter((s) => !deadEndpoints.has(s.endpoint));
    }
    savePushStore();

    return { processed: processedCount, sentNotifications };
  } finally {
    isDispatchingPushes = false;
  }
};

// Background dispatcher loop: verifica a cada 5 segundos para disparar no horário exato programado
setInterval(() => {
  dispatchDuePushes().catch((err) => console.error("Push loop error:", err));
}, 5000);

const handleGetVapidKey = (_req: express.Request, res: express.Response) => {
  res.json({ publicKey: vapidKeys.publicKey });
};

const handlePushStatus = (req: express.Request, res: express.Response) => {
  const deviceId = sanitizeDeviceId(req.query.deviceId);
  const subsForDevice = deviceId
    ? pushStore.subscriptions.filter((s) => s.deviceId === deviceId).length
    : pushStore.subscriptions.length;
  const scheduledForDevice = deviceId
    ? pushStore.scheduledPushes.filter((p) => p.deviceId === deviceId).length
    : pushStore.scheduledPushes.length;
  res.json({
    ok: true,
    subscriptions: subsForDevice,
    totalSubscriptions: pushStore.subscriptions.length,
    scheduledCount: scheduledForDevice,
  });
};

const handlePushSubscribe = (req: express.Request, res: express.Response) => {
  const { subscription, deviceId } = req.body || {};
  if (!isValidPushSubscription(subscription)) {
    return res.status(400).json({ error: "Assinatura Push inválida" });
  }

  upsertSubscription(subscription, sanitizeDeviceId(deviceId));
  res.json({ success: true, count: pushStore.subscriptions.length });
};

const handlePushTest = async (req: express.Request, res: express.Response) => {
  const { delaySeconds = 5, callAlert = false, title, body, deviceId } = req.body || {};
  const cleanDeviceId = sanitizeDeviceId(deviceId);
  const delayNum = Math.max(0, Math.min(300, Number(delaySeconds) || 0));

  const notifTitle = String(title || (callAlert ? '📞 LIGAÇÃO: AGENDEI IA' : 'AGENDEI - Alerta de Compromisso')).slice(0, 140);
  const notifBody = String(body || (callAlert ? 'Chamada urgente: Reunião Executiva em instantes!' : 'Seu compromisso agendado começa agora!')).slice(0, 300);

  if (delayNum > 0) {
    pushStore.scheduledPushes.push({
      id: `test_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      deviceId: cleanDeviceId,
      targetTimestamp: Date.now() + (delayNum * 1000),
      title: notifTitle,
      body: notifBody,
      callAlert: !!callAlert,
      kind: 'test',
      tag: `agendei-test-${Date.now()}`
    });
    savePushStore();
    return res.json({
      success: true,
      message: `Notificação agendada para daqui a ${delayNum} segundos. Você pode bloquear a tela ou fechar o app para testar!`
    });
  }

  const targets = cleanDeviceId
    ? (pushStore.subscriptions.filter((s) => s.deviceId === cleanDeviceId).length > 0
      ? pushStore.subscriptions.filter((s) => s.deviceId === cleanDeviceId)
      : pushStore.subscriptions)
    : pushStore.subscriptions;

  const payload = JSON.stringify({
    title: notifTitle,
    body: notifBody,
    callAlert: !!callAlert,
    kind: 'test',
    tag: `agendei-test-${Date.now()}`,
    timestamp: Date.now(),
    url: callAlert ? `/?call=true&title=${encodeURIComponent(notifTitle)}` : '/'
  });

  let sent = 0;
  const deadEndpoints = new Set<string>();
  for (const target of targets) {
    try {
      await webpush.sendNotification(target.subscription, payload, PUSH_SEND_OPTIONS);
      sent++;
    } catch (err: any) {
      if (err?.statusCode === 404 || err?.statusCode === 410) {
        deadEndpoints.add(target.endpoint);
      }
    }
  }
  if (deadEndpoints.size > 0) {
    pushStore.subscriptions = pushStore.subscriptions.filter((s) => !deadEndpoints.has(s.endpoint));
    savePushStore();
  }

  res.json({ success: true, sent });
};

const handlePushSchedule = (req: express.Request, res: express.Response) => {
  const { id, deviceId, targetTimestamp, title, body, callAlert, appointmentId, kind, tag } = req.body || {};
  const ts = Number(targetTimestamp);
  if (!Number.isFinite(ts) || !title) {
    return res.status(400).json({ error: "Parâmetros incompletos" });
  }

  if (ts <= Date.now() - 30_000) {
    return res.json({ success: true, ignored: true, reason: "Timestamp no passado" });
  }

  const itemId = String(id || `rem_${Date.now()}`).slice(0, 180);
  if (pushStore.dispatchedIds[itemId]) {
    return res.json({ success: true, alreadyDispatched: true });
  }

  pushStore.scheduledPushes = pushStore.scheduledPushes.filter((p) => p.id !== itemId);
  pushStore.scheduledPushes.push({
    id: itemId,
    deviceId: sanitizeDeviceId(deviceId),
    targetTimestamp: ts,
    title: String(title).slice(0, 140),
    body: String(body || 'Compromisso agendado no AGENDEI').slice(0, 320),
    callAlert: !!callAlert,
    appointmentId: typeof appointmentId === 'string' ? appointmentId.slice(0, 80) : undefined,
    kind: kind === 'reminder' ? 'reminder' : 'at_time',
    tag: typeof tag === 'string' ? tag.slice(0, 140) : undefined,
  });
  savePushStore();

  res.json({ success: true, scheduledCount: pushStore.scheduledPushes.length });
};

const handlePushSync = async (req: express.Request, res: express.Response) => {
  const { deviceId, subscription, items } = req.body || {};
  const cleanDeviceId = sanitizeDeviceId(deviceId);
  if (!cleanDeviceId || !Array.isArray(items)) {
    return res.status(400).json({ error: "deviceId e lista items são obrigatórios" });
  }

  if (subscription && isValidPushSubscription(subscription)) {
    upsertSubscription(subscription, cleanDeviceId);
  }

  const now = Date.now();
  const nextItems: ScheduledPushItem[] = [];

  for (const raw of items.slice(0, 500)) {
    if (!raw || typeof raw !== 'object') continue;
    const ts = Number(raw.targetTimestamp);
    const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 140) : '';
    const itemId = typeof raw.id === 'string' ? raw.id.trim().slice(0, 180) : '';
    if (!itemId || !title || !Number.isFinite(ts)) continue;
    if (ts <= now - 30_000) continue;
    if (pushStore.dispatchedIds[itemId]) continue;

    nextItems.push({
      id: itemId,
      deviceId: cleanDeviceId,
      targetTimestamp: ts,
      title,
      body: String(raw.body || 'Compromisso agendado no AGENDEI').slice(0, 320),
      callAlert: !!raw.callAlert,
      appointmentId: typeof raw.appointmentId === 'string' ? raw.appointmentId.slice(0, 80) : undefined,
      kind: raw.kind === 'reminder' ? 'reminder' : 'at_time',
      tag: typeof raw.tag === 'string' ? raw.tag.slice(0, 140) : undefined,
    });
  }

  // Preserva pushes de outros dispositivos e testes curtos ativos; substitui apenas agendamentos deste aparelho
  pushStore.scheduledPushes = pushStore.scheduledPushes.filter(
    (p) => p.deviceId !== cleanDeviceId || p.kind === 'test'
  );
  pushStore.scheduledPushes.push(...nextItems);
  savePushStore();

  // Caso algum item esteja exatamente no momento de disparo, processa imediatamente
  await dispatchDuePushes();

  res.json({
    success: true,
    syncedCount: nextItems.length,
    totalScheduled: pushStore.scheduledPushes.length,
  });
};

const handlePushCron = async (_req: express.Request, res: express.Response) => {
  const result = await dispatchDuePushes();
  res.json({
    success: true,
    processed: result.processed,
    sentNotifications: result.sentNotifications,
    remainingScheduled: pushStore.scheduledPushes.length,
    timestamp: Date.now(),
  });
};

// Route Registrations (both /api/route and /route for Vercel rewrite compatibility)
app.get("/api/health", handleHealth);
app.get("/health", handleHealth);

app.post("/api/analyze-meeting", handleAnalyzeMeeting);
app.post("/analyze-meeting", handleAnalyzeMeeting);

app.post("/api/voice-assistant", handleVoiceAssistant);
app.post("/voice-assistant", handleVoiceAssistant);

app.get("/api/push-vapid-public-key", handleGetVapidKey);
app.get("/push-vapid-public-key", handleGetVapidKey);

app.get("/api/push-status", handlePushStatus);
app.get("/push-status", handlePushStatus);

app.post("/api/push-subscribe", handlePushSubscribe);
app.post("/push-subscribe", handlePushSubscribe);

app.post("/api/push-test", handlePushTest);
app.post("/push-test", handlePushTest);

app.post("/api/push-schedule", handlePushSchedule);
app.post("/push-schedule", handlePushSchedule);

app.post("/api/push-sync", handlePushSync);
app.post("/push-sync", handlePushSync);

app.get("/api/cron/check-reminders", handlePushCron);
app.get("/cron/check-reminders", handlePushCron);
app.post("/api/cron/check-reminders", handlePushCron);
app.post("/cron/check-reminders", handlePushCron);

