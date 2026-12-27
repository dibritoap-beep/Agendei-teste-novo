import { GoogleGenAI } from "@google/genai";
import {
  buildFormalClosing,
  buildFormalOpening,
  formatClosingTime,
  formatMeetingMinutes,
} from "../../src/utils/minutesFormat";

interface CloudflareEnv {
  GEMINI_API_KEY?: string;
}

interface PagesContext {
  request: Request;
  env: CloudflareEnv;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
};

const jsonResponse = (body: Record<string, unknown>, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
    },
  });

const formatDateBR = (dateStr?: string): string => {
  if (!dateStr) return new Date().toLocaleDateString("pt-BR");
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return dateStr.split("-").reverse().join("/");
  }
  return dateStr;
};

const extractInteractionText = (interaction: any): string => {
  const direct =
    typeof interaction?.output_text === "string" ? interaction.output_text.trim() : "";
  if (direct) return direct;
  if (Array.isArray(interaction?.steps)) {
    const parts: string[] = [];
    for (const step of interaction.steps) {
      if (step?.type === "model_output" && Array.isArray(step.content)) {
        for (const block of step.content) {
          if (block?.type === "text" && typeof block.text === "string") {
            parts.push(block.text);
          }
        }
      }
    }
    return parts.join("").trim();
  }
  return "";
};

const normalizeModelMarkdown = (raw: string): string => {
  let out = (raw || "").trim();
  if (out.startsWith("```")) {
    out = out
      .replace(/^```(?:json|markdown|md)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
  }
  if (out.startsWith("{")) {
    try {
      const parsed = JSON.parse(out);
      if (parsed && typeof parsed.markdownReport === "string" && parsed.markdownReport.trim()) {
        out = parsed.markdownReport.trim();
      }
    } catch {
      // mantém texto bruto caso não seja JSON válido
    }
  }
  return out;
};

export const handleAnalyzeMeetingOptions = async (): Promise<Response> => {
  return new Response(null, {
    status: 204,
    headers: CORS_HEADERS,
  });
};

export const onRequestOptions = handleAnalyzeMeetingOptions;

export const handleAnalyzeMeetingRequest = async (
  request: Request,
  env: CloudflareEnv = {}
): Promise<Response> => {

  let body: Record<string, any> = {};
  try {
    body = (await request.json()) || {};
  } catch {
    return jsonResponse({ error: "Corpo da requisição JSON inválido." }, 400);
  }

  const {
    transcript = "",
    audioBase64 = "",
    audioMimeType = "",
    language = "Português",
    activeAppointmentTitle = "",
    activeAppointmentDate = "",
    activeAppointmentTime = "",
    activeAppointmentLocation = "",
    closingTime = "",
    stream: requestStream = false,
  } = body;

  const normalizedTranscript =
    typeof transcript === "string" ? transcript.replace(/\s+/g, " ").trim() : "";
  const cleanAudioBase64 =
    typeof audioBase64 === "string"
      ? audioBase64.replace(/^data:[^;]+;base64,/, "").trim()
      : "";
  const safeAudioMimeType =
    typeof audioMimeType === "string" && /^audio\/[\w.+-]+/i.test(audioMimeType.trim())
      ? audioMimeType.trim().split(";")[0]
      : "audio/webm";

  if (!normalizedTranscript && !cleanAudioBase64 && !String(activeAppointmentTitle || "").trim()) {
    return jsonResponse(
      { error: "Nenhum comentário ou nota foi informado para gerar a ata." },
      400
    );
  }

  const cleanTranscript =
    normalizedTranscript.length > 24000
      ? `${normalizedTranscript.slice(0, 12000)} [...] ${normalizedTranscript.slice(-11500)}`
      : normalizedTranscript;

  const apiKey = (
    env?.GEMINI_API_KEY ||
    (typeof process !== "undefined" ? process.env?.GEMINI_API_KEY : "") ||
    ""
  ).trim();

  if (!apiKey) {
    return jsonResponse(
      { error: "Chave GEMINI_API_KEY não configurada nas variáveis de ambiente do Cloudflare." },
      500
    );
  }

  const wantsStream =
    Boolean(requestStream) ||
    String(request.headers.get("accept") || "").toLowerCase().includes("text/event-stream");

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
      timeout: 25000,
    },
  });

  const formattedDate = formatDateBR(activeAppointmentDate);
  const formattedTime =
    activeAppointmentTime ||
    new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const formattedLocation = activeAppointmentLocation?.trim() || "Local não informado";
  const resolvedClosingTime = formatClosingTime(closingTime);
  const formalOpening = buildFormalOpening(activeAppointmentDate);
  const formalClosing = buildFormalClosing(resolvedClosingTime);

  const contextInfo = `Compromisso: ${activeAppointmentTitle || "Reunião Executiva"} | Data: ${formattedDate} | Início: ${formattedTime} | Encerramento: ${resolvedClosingTime} | Local: ${formattedLocation}`;

  const systemInstruction = `Você é a inteligência executiva do sistema "AGENDEI". Gere uma ata executiva RÁPIDA e SUCINTA em ${language || "Português"} (PT-BR).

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

  const textOnlyInput = `Contexto: ${contextInfo}\n\nNotas da reunião:\n"${
    cleanTranscript ||
    `Reunião do compromisso "${activeAppointmentTitle || "Reunião Executiva"}" encerrada após gravação.`
  }"`;

  const buildInput = (includeAudio: boolean): any =>
    includeAudio && cleanAudioBase64
      ? [
          {
            type: "audio",
            mime_type: safeAudioMimeType,
            data: cleanAudioBase64,
          },
          {
            type: "text",
            text: `Contexto: ${contextInfo}\n${
              cleanTranscript ? `Notas complementares:\n"${cleanTranscript}"\n` : ""
            }Ouça o áudio desta reunião e gere a ata executiva sucinta no formato oficial.`,
          },
        ]
      : textOnlyInput;

  const runSingleTurn = async (includeAudio: boolean): Promise<string> => {
    const interaction = await Promise.race([
      ai.interactions.create({
        model: "gemini-3.5-flash-lite",
        input: buildInput(includeAudio),
        system_instruction: systemInstruction,
        store: false,
        generation_config: {
          thinking_level: "minimal",
        },
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Tempo limite excedido ao gerar a ata.")), 25000)
      ),
    ]);
    return normalizeModelMarkdown(extractInteractionText(interaction));
  };

  if (wantsStream) {
    const encoder = new TextEncoder();
    const readable = new ReadableStream({
      async start(controller) {
        const pushSse = (payload: Record<string, unknown>) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        };

        try {
          pushSse({ type: "progress", percent: 20, stage: "Analisando pontos da reunião..." });

          let cleanOutput = "";
          let lastSentAt = 0;
          let currentPercent = 25;

          try {
            const streamIter = await Promise.race([
              ai.interactions.create({
                model: "gemini-3.5-flash-lite",
                input: buildInput(true),
                system_instruction: systemInstruction,
                store: false,
                stream: true,
                generation_config: {
                  thinking_level: "minimal",
                },
              }),
              new Promise<never>((_, reject) =>
                setTimeout(
                  () => reject(new Error("Tempo limite excedido ao iniciar geração da ata.")),
                  25000
                )
              ),
            ]);

            let rawText = "";
            for await (const event of streamIter) {
              if (
                event.event_type === "step.delta" &&
                event.delta?.type === "text" &&
                event.delta.text
              ) {
                rawText += event.delta.text;
                const now = Date.now();
                if (now - lastSentAt >= 120) {
                  lastSentAt = now;
                  currentPercent = Math.min(
                    92,
                    Math.max(
                      currentPercent + 4,
                      Math.round(25 + Math.min(rawText.length, 600) / 9)
                    )
                  );
                  const stage = rawText.includes("PRINCIPAIS ENCAMINHAMENTOS")
                    ? "Organizando principais encaminhamentos..."
                    : "Redigindo resumo executivo...";
                  pushSse({ type: "progress", percent: currentPercent, stage });
                }
              }
            }
            cleanOutput = normalizeModelMarkdown(rawText);
          } catch {
            // Fallback automático para chamada única abaixo
          }

          if (!cleanOutput) {
            pushSse({ type: "progress", percent: 65, stage: "Finalizando redação executiva..." });
            cleanOutput = await runSingleTurn(false);
          }

          if (!cleanOutput) {
            pushSse({
              type: "error",
              error: "Não foi possível gerar o resumo executivo da ata. Tente novamente.",
            });
            controller.close();
            return;
          }

          pushSse({ type: "progress", percent: 96, stage: "Aplicando formato formal da ata..." });
          const formattedReport = formatMeetingMinutes(cleanOutput, {
            date: activeAppointmentDate,
            closingTime: resolvedClosingTime,
          });

          pushSse({
            type: "done",
            percent: 100,
            stage: "Memória concluída!",
            markdownReport: formattedReport,
          });
          controller.close();
        } catch (err: any) {
          pushSse({
            type: "error",
            error: err?.message || "Erro ao processar a ata executiva no Cloudflare.",
          });
          controller.close();
        }
      },
    });

    return new Response(readable, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        ...CORS_HEADERS,
      },
    });
  }

  try {
    let text = "";
    try {
      text = await runSingleTurn(true);
    } catch (audioErr) {
      if (cleanAudioBase64) {
        text = await runSingleTurn(false);
      } else {
        throw audioErr;
      }
    }

    if (!text && cleanAudioBase64) {
      text = await runSingleTurn(false);
    }

    if (text) {
      return jsonResponse({
        markdownReport: formatMeetingMinutes(text, {
          date: activeAppointmentDate,
          closingTime: resolvedClosingTime,
        }),
      });
    }

    return jsonResponse(
      { error: "Não foi possível gerar o resumo executivo da ata. Tente novamente." },
      502
    );
  } catch (error: any) {
    return jsonResponse(
      { error: error?.message || "Erro ao processar a ata executiva no Cloudflare." },
      502
    );
  }
};

export const onRequestPost = async (context: PagesContext): Promise<Response> =>
  handleAnalyzeMeetingRequest(context.request, context.env);

