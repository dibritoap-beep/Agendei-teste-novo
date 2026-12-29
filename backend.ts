import express from "express";
import crypto from "crypto";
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

// Helper handler: Analyze Meeting
const handleAnalyzeMeeting = async (req: express.Request, res: express.Response) => {
  const {
    transcript = '',
    audioBase64 = '',
    audioMimeType = '',
    language = 'Português',
    activeAppointmentTitle = '',
    activeAppointmentDate = '',
    activeAppointmentTime = '',
    activeAppointmentLocation = '',
    closingTime = '',
    stream: requestStream = false,
  } = req.body || {};

  const normalizedTranscript =
    typeof transcript === 'string' ? transcript.replace(/\s+/g, ' ').trim() : '';
  const cleanAudioBase64 =
    typeof audioBase64 === 'string' ? audioBase64.replace(/^data:[^;]+;base64,/, '').trim() : '';
  const safeAudioMimeType =
    typeof audioMimeType === 'string' && /^audio\/[\w.+-]+/i.test(audioMimeType.trim())
      ? audioMimeType.trim().split(';')[0]
      : 'audio/webm';

  if (!normalizedTranscript && !cleanAudioBase64) {
    return res.status(400).json({
      error: "Nenhum comentário ou nota foi informado para gerar a ata.",
    });
  }

  // Limita excesso extremo para garantir resposta rápida mesmo em reuniões muito longas
  const cleanTranscript =
    normalizedTranscript.length > 24000
      ? `${normalizedTranscript.slice(0, 12000)} [...] ${normalizedTranscript.slice(-11500)}`
      : normalizedTranscript;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: "Chave da API Gemini não configurada no servidor.",
    });
  }

  const wantsStream =
    Boolean(requestStream) ||
    String(req.headers.accept || '').toLowerCase().includes('text/event-stream');

  const sendSse = (payload: Record<string, any>) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
    }
  });

  if (wantsStream) {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    (res as any).flushHeaders?.();
    sendSse({ type: 'progress', percent: 20, stage: 'Analisando pontos da reunião...' });
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
        timeout: 25000,
      },
    });

    const formattedDate = formatDateBR(activeAppointmentDate);
    const formattedTime =
      activeAppointmentTime ||
      new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const formattedLocation = activeAppointmentLocation?.trim() || 'Local não informado';
    const resolvedClosingTime = formatClosingTime(closingTime);
    const formalOpening = buildFormalOpening(activeAppointmentDate);
    const formalClosing = buildFormalClosing(resolvedClosingTime);

    const extractInteractionText = (interaction: any): string => {
      const direct = typeof interaction?.output_text === 'string' ? interaction.output_text.trim() : '';
      if (direct) return direct;
      if (Array.isArray(interaction?.steps)) {
        const parts: string[] = [];
        for (const step of interaction.steps) {
          if (step?.type === 'model_output' && Array.isArray(step.content)) {
            for (const block of step.content) {
              if (block?.type === 'text' && typeof block.text === 'string') {
                parts.push(block.text);
              }
            }
          }
        }
        return parts.join('').trim();
      }
      return '';
    };

    const normalizeModelMarkdown = (raw: string): string => {
      let out = (raw || '').trim();
      if (out.startsWith('```')) {
        out = out.replace(/^```(?:json|markdown|md)?\s*/i, '').replace(/\s*```$/, '').trim();
      }
      if (out.startsWith('{')) {
        try {
          const parsed = JSON.parse(out);
          if (parsed && typeof parsed.markdownReport === 'string' && parsed.markdownReport.trim()) {
            out = parsed.markdownReport.trim();
          }
        } catch {
          // segue com texto bruto se não for JSON válido
        }
      }
      return out;
    };

    const contextInfo = `Compromisso: ${activeAppointmentTitle || 'Reunião Executiva'} | Data: ${formattedDate} | Início: ${formattedTime} | Encerramento: ${resolvedClosingTime} | Local: ${formattedLocation}`;

    const systemInstruction = `Você é a inteligência executiva do sistema "AGENDEI". Gere uma ata executiva RÁPIDA e SUCINTA em ${language || 'Português'} (PT-BR).

REGRAS OBRIGATÓRIAS:
- Leia ou ouça todo o conteúdo para não perder decisões, mas NÃO transcreva na íntegra e NÃO repita falas longas.
- Elimine saudações, rodeios e repetições. Seja direto e objetivo.
- Responda APENAS em Markdown limpo (sem bloco \`\`\` e sem JSON), seguindo exatamente esta estrutura:

${formalOpening}

### RESUMO EXECUTIVO
[1 parágrafo curto (2 a 3 frases diretas) com o que foi discutido e a conclusão central.]

### PRINCIPAIS ENCAMINHAMENTOS
* [Encaminhamento 1 — objetivo e curto]
* [Encaminhamento 2 — objetivo e curto]
(No máximo 5 tópicos curtos. Sem emojis, sem "DATA E HORÁRIO:", sem "PRESENTES:", sem "LOCAL E DATA:" e sem inventar dados.)

${formalClosing}`;

    const textOnlyInput = `Contexto: ${contextInfo}\n\nNotas da reunião:\n"${cleanTranscript || `Reunião do compromisso "${activeAppointmentTitle || 'Reunião Executiva'}" encerrada após gravação.`}"`;

    const buildInput = (includeAudio: boolean): any =>
      includeAudio && cleanAudioBase64
        ? [
            {
              type: 'audio',
              mime_type: safeAudioMimeType,
              data: cleanAudioBase64,
            },
            {
              type: 'text',
              text: `Contexto: ${contextInfo}\n${cleanTranscript ? `Notas complementares:\n"${cleanTranscript}"\n` : ''}Ouça o áudio desta reunião e gere a ata executiva sucinta no formato oficial.`,
            },
          ]
        : textOnlyInput;

    const runSingleTurn = async (includeAudio: boolean): Promise<string> => {
      const interaction = await Promise.race([
        ai.interactions.create({
          model: 'gemini-3.5-flash-lite',
          input: buildInput(includeAudio),
          system_instruction: systemInstruction,
          store: false,
          generation_config: {
            thinking_level: 'minimal',
          },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Tempo limite excedido ao gerar a ata.')), 25000)
        ),
      ]);
      return normalizeModelMarkdown(extractInteractionText(interaction));
    };

    if (wantsStream) {
      let cleanOutput = '';
      let lastSentAt = 0;
      let currentPercent = 25;

      try {
        const streamIter = await Promise.race([
          ai.interactions.create({
            model: 'gemini-3.5-flash-lite',
            input: buildInput(true),
            system_instruction: systemInstruction,
            store: false,
            stream: true,
            generation_config: {
              thinking_level: 'minimal',
            },
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Tempo limite excedido ao iniciar geração da ata.')), 25000)
          ),
        ]);

        let rawText = '';
        for await (const event of streamIter) {
          if (clientClosed) break;
          if (event.event_type === 'step.delta' && event.delta?.type === 'text' && event.delta.text) {
            rawText += event.delta.text;
            const now = Date.now();
            if (now - lastSentAt >= 120) {
              lastSentAt = now;
              currentPercent = Math.min(92, Math.max(currentPercent + 4, Math.round(25 + Math.min(rawText.length, 600) / 9)));
              const stage = rawText.includes('PRINCIPAIS ENCAMINHAMENTOS')
                ? 'Organizando principais encaminhamentos...'
                : 'Redigindo resumo executivo...';
              sendSse({ type: 'progress', percent: currentPercent, stage });
            }
          }
        }
        cleanOutput = normalizeModelMarkdown(rawText);
      } catch (streamErr) {
        if (clientClosed) return res.end();
        console.warn('Stream failed, falling back to single-turn:', streamErr);
      }

      if (clientClosed) {
        return res.end();
      }

      // Fallback automático para chamada única (e sem áudio caso codec móvel falhe)
      if (!cleanOutput) {
        try {
          sendSse({ type: 'progress', percent: 65, stage: 'Finalizando redação executiva...' });
          cleanOutput = await runSingleTurn(false);
        } catch (fallbackErr) {
          console.error('Fallback single-turn failed:', fallbackErr);
        }
      }

      if (!cleanOutput) {
        sendSse({ type: 'error', error: 'Não foi possível gerar o resumo executivo da ata. Tente novamente.' });
        return res.end();
      }

      sendSse({ type: 'progress', percent: 96, stage: 'Aplicando formato formal da ata...' });
      const formattedReport = formatMeetingMinutes(cleanOutput, {
        date: activeAppointmentDate,
        closingTime: resolvedClosingTime,
      });

      sendSse({
        type: 'done',
        percent: 100,
        stage: 'Memória concluída!',
        markdownReport: formattedReport,
      });
      return res.end();
    }

    let text = '';
    try {
      text = await runSingleTurn(true);
    } catch (audioOrPrimaryErr) {
      if (cleanAudioBase64) {
        console.warn('Multimodal audio generation failed, retrying text context:', audioOrPrimaryErr);
        text = await runSingleTurn(false);
      } else {
        throw audioOrPrimaryErr;
      }
    }

    if (!text && cleanAudioBase64) {
      text = await runSingleTurn(false);
    }

    if (text) {
      return res.json({
        markdownReport: formatMeetingMinutes(text, {
          date: activeAppointmentDate,
          closingTime: resolvedClosingTime,
        }),
      });
    }

    return res.status(502).json({
      error: "Não foi possível gerar o resumo executivo da ata. Tente novamente.",
    });
  } catch (error: any) {
    console.error("Analyze Meeting Error:", error);
    const errMessage = error?.message || "Erro ao processar a ata executiva no servidor.";
    if (wantsStream && !res.writableEnded) {
      sendSse({ type: 'error', error: errMessage });
      return res.end();
    }
    return res.status(502).json({
      error: errMessage,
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
const pushIntervalTimer = setInterval(() => {
  dispatchDuePushes().catch((err) => console.error("Push loop error:", err));
}, 5000);
pushIntervalTimer.unref?.();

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

// ============================================================
// Gerenciamento Restrito de Patrocinadores (Acesso Admin)
// ============================================================
interface SponsorRecord {
  id: string;
  title: string;
  description: string;
  cta: string;
  link: string;
  imageUrl?: string;
  active: boolean;
  color: string;
  textColor: string;
  createdAt?: number;
  updatedAt?: number;
}

interface SponsorStoreData {
  sponsors: SponsorRecord[];
  adminPasswordHash: string | null;
}

const SPONSOR_STYLE_PRESETS: Record<string, { color: string; textColor: string }> = {
  brasil: { color: "bg-gradient-to-r from-[#002776] to-[#009B3A]", textColor: "text-white" },
  ouro: { color: "bg-gradient-to-r from-[#FEDF00] to-orange-400", textColor: "text-[#002776]" },
  grafite: { color: "bg-gradient-to-r from-slate-800 to-slate-600", textColor: "text-white" },
  azul: { color: "bg-gradient-to-r from-[#0F52BA] to-[#1A2B4C]", textColor: "text-white" },
  esmeralda: { color: "bg-gradient-to-r from-emerald-800 to-emerald-500", textColor: "text-white" },
  vinho: { color: "bg-gradient-to-r from-rose-900 to-rose-700", textColor: "text-white" },
};

const DEFAULT_SPONSORS: SponsorRecord[] = [];
const SAFE_DATA_IMAGE_REGEX = /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;

const resolveSponsorStorePath = (): string => {
  const dir = path.dirname(PUSH_STORE_FILE);
  try {
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, 'sponsors-store.json');
  } catch {
    const fallbackDir = path.join(os.tmpdir(), 'agendei-data');
    try {
      fs.mkdirSync(fallbackDir, { recursive: true });
    } catch {
      // ignore fallback mkdir errors
    }
    return path.join(fallbackDir, 'sponsors-store.json');
  }
};

const SPONSOR_STORE_FILE = resolveSponsorStorePath();

const loadSponsorStore = (): SponsorStoreData => {
  try {
    if (fs.existsSync(SPONSOR_STORE_FILE)) {
      const raw = fs.readFileSync(SPONSOR_STORE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        sponsors: Array.isArray(parsed.sponsors)
          ? parsed.sponsors
              .filter(
                (s: SponsorRecord) =>
                  s &&
                  typeof s.id === 'string' &&
                  !(
                    s.id === 'sponsor_agendei_pro' &&
                    /agendei\s*pro|assinar/i.test(`${s.title || ''} ${s.cta || ''}`)
                  )
              )
              .map((s: SponsorRecord) => ({
                ...s,
                imageUrl: typeof s.imageUrl === 'string' ? s.imageUrl : '',
                active: s.active === undefined ? true : Boolean(s.active),
              }))
          : [],
        adminPasswordHash: typeof parsed.adminPasswordHash === 'string' && parsed.adminPasswordHash ? parsed.adminPasswordHash : null,
      };
    }
  } catch (err) {
    console.warn("Não foi possível carregar sponsors-store.json, usando padrão:", err);
  }
  return { sponsors: [...DEFAULT_SPONSORS], adminPasswordHash: null };
};

const sponsorStore: SponsorStoreData = loadSponsorStore();

const saveSponsorStore = () => {
  const dir = path.dirname(SPONSOR_STORE_FILE);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${SPONSOR_STORE_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(sponsorStore, null, 2), 'utf8');
  fs.renameSync(tmpFile, SPONSOR_STORE_FILE);
};

const hashPassword = (password: string): string => {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
};

const verifyScryptHash = (password: string, storedHash: string): boolean => {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(keyHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
};

const verifyEnvPassword = (password: string, envPass: string): boolean => {
  const a = crypto.createHash('sha256').update(password).digest();
  const b = crypto.createHash('sha256').update(envPass).digest();
  return crypto.timingSafeEqual(a, b);
};

const getEnvAdminPassword = (): string => (process.env.SPONSORS_ADMIN_PASSWORD || '').trim();

const getAdminAuthSource = (): 'env' | 'local' | 'none' => {
  if (getEnvAdminPassword()) return 'env';
  if (sponsorStore.adminPasswordHash) return 'local';
  return 'none';
};

const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const adminSessions = new Map<string, number>();

const createAdminSession = (): string => {
  const now = Date.now();
  for (const [tok, exp] of adminSessions.entries()) {
    if (exp <= now) adminSessions.delete(tok);
  }
  const token = crypto.randomBytes(32).toString('hex');
  adminSessions.set(token, now + ADMIN_SESSION_TTL_MS);
  return token;
};

const extractBearerToken = (req: express.Request): string | null => {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  return token || null;
};

const isAdminAuthenticated = (req: express.Request): boolean => {
  const token = extractBearerToken(req);
  if (!token) return false;
  const expiresAt = adminSessions.get(token);
  if (!expiresAt) return false;
  if (expiresAt <= Date.now()) {
    adminSessions.delete(token);
    return false;
  }
  return true;
};

const requireSponsorAdmin = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (!isAdminAuthenticated(req)) {
    res.status(401).json({ error: 'Acesso restrito ao administrador.' });
    return;
  }
  next();
};

const authAttempts = new Map<string, { count: number; resetAt: number }>();
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const MAX_AUTH_ATTEMPTS = 10;

const checkAuthRateLimit = (req: express.Request, res: express.Response): boolean => {
  const key = req.ip || 'unknown';
  const now = Date.now();
  const entry = authAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    authAttempts.set(key, { count: 1, resetAt: now + AUTH_WINDOW_MS });
    return true;
  }
  if (entry.count >= MAX_AUTH_ATTEMPTS) {
    res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' });
    return false;
  }
  entry.count += 1;
  return true;
};

const isValidHttpUrl = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
};

const sanitizeImageUrl = (raw: unknown): { ok: true; value: string } | { ok: false; error: string } => {
  if (raw === undefined || raw === null) return { ok: true, value: '' };
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Formato de imagem inválido.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: '' };
  if (trimmed.startsWith('data:')) {
    if (trimmed.length > 500_000) {
      return { ok: false, error: 'A imagem enviada é muito grande. Use uma imagem menor.' };
    }
    if (!SAFE_DATA_IMAGE_REGEX.test(trimmed)) {
      return { ok: false, error: 'Formato de imagem não suportado. Use JPG, PNG, WebP ou GIF.' };
    }
    return { ok: true, value: trimmed };
  }
  if (trimmed.length > 1000 || !isValidHttpUrl(trimmed)) {
    return { ok: false, error: 'A URL da imagem deve começar com https:// ou http://.' };
  }
  return { ok: true, value: trimmed };
};

const toPublicSponsor = (s: SponsorRecord) => ({
  id: s.id,
  title: s.title,
  description: s.description,
  cta: s.cta,
  link: s.link,
  imageUrl: s.imageUrl || '',
  active: s.active !== false,
  color: s.color,
  textColor: s.textColor,
  createdAt: s.createdAt,
  updatedAt: s.updatedAt,
});

const handleGetSponsors = (_req: express.Request, res: express.Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ sponsors: sponsorStore.sponsors.filter((s) => s.active !== false).map(toPublicSponsor) });
};

const handleGetAdminSponsors = (_req: express.Request, res: express.Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ sponsors: sponsorStore.sponsors.map(toPublicSponsor) });
};

const handleGetSponsorAdminStatus = (req: express.Request, res: express.Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const source = getAdminAuthSource();
  res.json({
    configured: source !== 'none',
    source,
    authenticated: isAdminAuthenticated(req),
  });
};

const handleSponsorAdminSetup = (req: express.Request, res: express.Response) => {
  if (!checkAuthRateLimit(req, res)) return;
  if (getAdminAuthSource() !== 'none') {
    res.status(409).json({ error: 'A senha de administrador já está configurada.' });
    return;
  }
  const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
  if (password.length < 6 || password.length > 128) {
    res.status(400).json({ error: 'A senha deve ter entre 6 e 128 caracteres.' });
    return;
  }
  try {
    sponsorStore.adminPasswordHash = hashPassword(password);
    saveSponsorStore();
    const token = createAdminSession();
    res.status(201).json({ success: true, token });
  } catch (err) {
    console.error('Erro ao salvar senha de administrador:', err);
    res.status(500).json({ error: 'Não foi possível salvar a senha de administrador.' });
  }
};

const handleSponsorAdminLogin = (req: express.Request, res: express.Response) => {
  if (!checkAuthRateLimit(req, res)) return;
  const source = getAdminAuthSource();
  if (source === 'none') {
    res.status(409).json({ error: 'Configure a senha de administrador primeiro.' });
    return;
  }
  const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
  if (!password) {
    res.status(400).json({ error: 'Informe a senha de administrador.' });
    return;
  }
  const valid =
    source === 'env'
      ? verifyEnvPassword(password, getEnvAdminPassword())
      : !!sponsorStore.adminPasswordHash && verifyScryptHash(password, sponsorStore.adminPasswordHash);

  if (!valid) {
    res.status(401).json({ error: 'Senha incorreta.' });
    return;
  }

  const key = req.ip || 'unknown';
  authAttempts.delete(key);
  const token = createAdminSession();
  res.json({ success: true, token });
};

const handleSponsorAdminLogout = (req: express.Request, res: express.Response) => {
  const token = extractBearerToken(req);
  if (token) {
    adminSessions.delete(token);
  }
  res.json({ success: true });
};

const handleCreateSponsor = (req: express.Request, res: express.Response) => {
  const title =
    typeof req.body?.title === 'string'
      ? req.body.title.trim()
      : typeof req.body?.name === 'string'
        ? req.body.name.trim()
        : '';
  const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
  const cta = typeof req.body?.cta === 'string' ? req.body.cta.trim() : '';
  const link = typeof req.body?.link === 'string' ? req.body.link.trim() : '';
  const styleKey = typeof req.body?.styleKey === 'string' ? req.body.styleKey.trim() : 'brasil';
  const active = req.body?.active === undefined ? true : Boolean(req.body.active);
  const imageCheck = sanitizeImageUrl(req.body?.imageUrl);

  if (!title || title.length > 80) {
    res.status(400).json({ error: 'Informe o nome do patrocinador (até 80 caracteres).' });
    return;
  }
  if (!description || description.length > 180) {
    res.status(400).json({ error: 'Informe o texto do banner (até 180 caracteres).' });
    return;
  }
  if (!cta || cta.length > 40) {
    res.status(400).json({ error: 'Informe o texto do botão (até 40 caracteres).' });
    return;
  }
  if (!link || link.length > 500 || !isValidHttpUrl(link)) {
    res.status(400).json({ error: 'Informe um link válido começando com https:// ou http://.' });
    return;
  }
  if ('error' in imageCheck) {
    res.status(400).json({ error: imageCheck.error });
    return;
  }

  const preset = SPONSOR_STYLE_PRESETS[styleKey] || SPONSOR_STYLE_PRESETS.brasil;
  const now = Date.now();
  const newSponsor: SponsorRecord = {
    id: `sponsor_${now.toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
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
  };

  try {
    sponsorStore.sponsors.push(newSponsor);
    saveSponsorStore();
    res.status(201).json({ success: true, sponsor: toPublicSponsor(newSponsor) });
  } catch (err) {
    console.error('Erro ao salvar patrocinador:', err);
    res.status(500).json({ error: 'Erro ao salvar patrocinador.' });
  }
};

const handleUpdateSponsor = (req: express.Request, res: express.Response) => {
  const id = typeof req.params?.id === 'string' ? req.params.id.trim() : '';
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
    res.status(400).json({ error: 'Identificador de patrocinador inválido.' });
    return;
  }
  const existing = sponsorStore.sponsors.find((s) => s.id === id);
  if (!existing) {
    res.status(404).json({ error: 'Patrocinador não encontrado.' });
    return;
  }

  const nextTitle =
    req.body?.title !== undefined
      ? (typeof req.body.title === 'string' ? req.body.title.trim() : '')
      : req.body?.name !== undefined
        ? (typeof req.body.name === 'string' ? req.body.name.trim() : '')
        : existing.title;
  const nextDescription =
    req.body?.description !== undefined
      ? (typeof req.body.description === 'string' ? req.body.description.trim() : '')
      : existing.description;
  const nextCta =
    req.body?.cta !== undefined
      ? (typeof req.body.cta === 'string' ? req.body.cta.trim() : '')
      : existing.cta;
  const nextLink =
    req.body?.link !== undefined
      ? (typeof req.body.link === 'string' ? req.body.link.trim() : '')
      : existing.link;
  const nextActive = req.body?.active !== undefined ? Boolean(req.body.active) : existing.active !== false;
  const imageCheck =
    req.body?.imageUrl !== undefined
      ? sanitizeImageUrl(req.body.imageUrl)
      : ({ ok: true, value: existing.imageUrl || '' } as const);

  if (!nextTitle || nextTitle.length > 80) {
    res.status(400).json({ error: 'Informe o nome do patrocinador (até 80 caracteres).' });
    return;
  }
  if (!nextDescription || nextDescription.length > 180) {
    res.status(400).json({ error: 'Informe o texto do banner (até 180 caracteres).' });
    return;
  }
  if (!nextCta || nextCta.length > 40) {
    res.status(400).json({ error: 'Informe o texto do botão (até 40 caracteres).' });
    return;
  }
  if (!nextLink || nextLink.length > 500 || !isValidHttpUrl(nextLink)) {
    res.status(400).json({ error: 'Informe um link válido começando com https:// ou http://.' });
    return;
  }
  if ('error' in imageCheck) {
    res.status(400).json({ error: imageCheck.error });
    return;
  }

  const styleKey = typeof req.body?.styleKey === 'string' ? req.body.styleKey.trim() : '';
  const preset = styleKey && SPONSOR_STYLE_PRESETS[styleKey] ? SPONSOR_STYLE_PRESETS[styleKey] : null;

  existing.title = nextTitle;
  existing.description = nextDescription;
  existing.cta = nextCta;
  existing.link = nextLink;
  existing.imageUrl = imageCheck.value;
  existing.active = nextActive;
  if (preset) {
    existing.color = preset.color;
    existing.textColor = preset.textColor;
  }
  existing.updatedAt = Date.now();

  try {
    saveSponsorStore();
    res.json({ success: true, sponsor: toPublicSponsor(existing) });
  } catch (err) {
    console.error('Erro ao atualizar patrocinador:', err);
    res.status(500).json({ error: 'Erro ao atualizar patrocinador.' });
  }
};

const handleDeleteSponsor = (req: express.Request, res: express.Response) => {
  const id = typeof req.params?.id === 'string' ? req.params.id.trim() : '';
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
    res.status(400).json({ error: 'Identificador de patrocinador inválido.' });
    return;
  }
  const index = sponsorStore.sponsors.findIndex((s) => s.id === id);
  if (index === -1) {
    res.status(404).json({ error: 'Patrocinador não encontrado.' });
    return;
  }

  try {
    sponsorStore.sponsors.splice(index, 1);
    saveSponsorStore();
    res.json({ success: true });
  } catch (err) {
    console.error('Erro ao excluir patrocinador:', err);
    res.status(500).json({ error: 'Erro ao excluir patrocinador.' });
  }
};

app.get("/api/sponsors", handleGetSponsors);
app.get("/sponsors", handleGetSponsors);

app.get("/api/sponsors/admin/status", handleGetSponsorAdminStatus);
app.get("/sponsors/admin/status", handleGetSponsorAdminStatus);

app.post("/api/sponsors/admin/setup", handleSponsorAdminSetup);
app.post("/sponsors/admin/setup", handleSponsorAdminSetup);

app.post("/api/sponsors/admin/login", handleSponsorAdminLogin);
app.post("/sponsors/admin/login", handleSponsorAdminLogin);

app.post("/api/sponsors/admin/logout", handleSponsorAdminLogout);
app.post("/sponsors/admin/logout", handleSponsorAdminLogout);

app.get("/api/sponsors/admin/list", requireSponsorAdmin, handleGetAdminSponsors);
app.get("/sponsors/admin/list", requireSponsorAdmin, handleGetAdminSponsors);

app.post("/api/sponsors", requireSponsorAdmin, handleCreateSponsor);
app.post("/sponsors", requireSponsorAdmin, handleCreateSponsor);

app.put("/api/sponsors/:id", requireSponsorAdmin, handleUpdateSponsor);
app.put("/sponsors/:id", requireSponsorAdmin, handleUpdateSponsor);

app.patch("/api/sponsors/:id", requireSponsorAdmin, handleUpdateSponsor);
app.patch("/sponsors/:id", requireSponsorAdmin, handleUpdateSponsor);

app.delete("/api/sponsors/:id", requireSponsorAdmin, handleDeleteSponsor);
app.delete("/sponsors/:id", requireSponsorAdmin, handleDeleteSponsor);



