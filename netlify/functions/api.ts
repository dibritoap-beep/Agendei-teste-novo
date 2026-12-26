import express from "express";
import { GoogleGenAI, Type } from "@google/genai";
import serverless from "serverless-http";

const app = express();
app.use(express.json({ limit: '10mb' }));

const MONTH_NAMES_PT = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const OPENING_RE = /^aos\s+\d{1,2}\s+dias?\s+do\s+m[êe]s\s+de\s+[a-zçãéíóú]+\s+de\s+\d{4}\s*,?\s*deu-se\s+in[íi]cio\s+[àa]\s+reuni[ãa]o\.?$/i;
const CLOSING_RE = /nada\s+mais\s+havendo\s+a\s+tratar\s*,?\s*a\s+reuni[ãa]o\s+encerrou-se\s+por\s+volta\s+das\s+([\d]{1,2}[:h][\d]{2})\.?/i;
const LOCAL_DATA_RE = /^\*{0,2}\s*LOCAL\s+E\s+DATA\s*:?\s*\*{0,2}/i;

const formatFormalMinutes = (raw: string, dateStr?: string, closingTime?: string): string => {
  const baseDate = dateStr && /^\d{4}-\d{2}-\d{2}/.test(dateStr.trim())
    ? new Date(`${dateStr.trim().slice(0, 10)}T12:00:00`)
    : new Date();
  const safeDate = Number.isNaN(baseDate.getTime()) ? new Date() : baseDate;
  const opening = `Aos ${safeDate.getDate()} dias do mês de ${MONTH_NAMES_PT[safeDate.getMonth()]} de ${safeDate.getFullYear()}, deu-se início à reunião.`;

  const text = (raw || '').replace(/\r\n/g, '\n').trim();
  const matchClosing = CLOSING_RE.exec(text);
  const rawHour = closingTime && /^\d{1,2}:\d{2}/.test(closingTime.trim())
    ? closingTime.trim().slice(0, 5).replace(/^(\d):/, '0$1:')
    : (matchClosing?.[1]?.replace('h', ':') || new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }));
  const closing = `Nada mais havendo a tratar, a reunião encerrou-se por volta das ${rawHour}.`;

  const bodyLines: string[] = [];
  let skipLoc = false;
  let skippedTitle = false;
  let skippedSub = false;
  for (const rawLine of text.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (!skipLoc && bodyLines.length > 0 && bodyLines[bodyLines.length - 1] !== '') bodyLines.push('');
      continue;
    }
    const plain = trimmed.replace(/\*\*/g, '').replace(/^[-*•]\s*/, '').trim();
    if (!skippedTitle && (trimmed.startsWith('# ') || /^MEM[ÓO]RIA\s+DO\s+REGISTRO\s+EXECUTIVO/i.test(plain))) { skippedTitle = true; continue; }
    if (!skippedSub && bodyLines.length === 0 && trimmed.startsWith('## ')) { skippedSub = true; continue; }
    if (bodyLines.length === 0 && /^(DATA\s+E\s+HOR[ÁA]RIO|PRESENTES)\s*:/i.test(plain)) continue;
    if (OPENING_RE.test(plain) || CLOSING_RE.test(plain)) continue;
    if (LOCAL_DATA_RE.test(plain)) { skipLoc = true; continue; }
    if (skipLoc) { if (trimmed === '---' || trimmed === '***' || trimmed === '___') skipLoc = false; continue; }
    if (trimmed === '---' || trimmed === '***' || trimmed === '___') continue;
    bodyLines.push(trimmed);
  }
  while (bodyLines.length > 0 && bodyLines[0] === '') bodyLines.shift();
  while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1] === '') bodyLines.pop();
  const body = bodyLines.join('\n').trim();
  return body ? `${opening}\n\n${body}\n\n${closing}` : `${opening}\n\n${closing}`;
};

app.post("/api/analyze-meeting", async (req, res) => {
  try {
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
      return res.status(400).json({ error: "Nenhum comentário ou nota foi informado para gerar a ata." });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: "GEMINI_API_KEY is not configured on the server." });
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });

    const formattedDate = activeAppointmentDate && /^\d{4}-\d{2}-\d{2}$/.test(activeAppointmentDate)
      ? activeAppointmentDate.split('-').reverse().join('/')
      : (activeAppointmentDate || new Date().toLocaleDateString('pt-BR'));
    const formattedTime = activeAppointmentTime || new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const formattedLocation = activeAppointmentLocation?.trim() || 'Local não informado';
    const baseOpeningDate = activeAppointmentDate && /^\d{4}-\d{2}-\d{2}/.test(activeAppointmentDate.trim())
      ? new Date(`${activeAppointmentDate.trim().slice(0, 10)}T12:00:00`)
      : new Date();
    const safeOpeningDate = Number.isNaN(baseOpeningDate.getTime()) ? new Date() : baseOpeningDate;
    const formalOpening = `Aos ${safeOpeningDate.getDate()} dias do mês de ${MONTH_NAMES_PT[safeOpeningDate.getMonth()]} de ${safeOpeningDate.getFullYear()}, deu-se início à reunião.`;
    const resolvedClosingTime = closingTime && /^\d{1,2}:\d{2}/.test(closingTime.trim())
      ? closingTime.trim().slice(0, 5).replace(/^(\d):/, '0$1:')
      : new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const formalClosing = `Nada mais havendo a tratar, a reunião encerrou-se por volta das ${resolvedClosingTime}.`;

    const interaction = await ai.interactions.create({
      model: "gemini-helium",
      input: `Contexto do Compromisso:\nCompromisso: ${activeAppointmentTitle || 'Reunião Executiva'}\nData: ${formattedDate}\nHorário de início: ${formattedTime}\nHorário de encerramento: ${resolvedClosingTime}\nLocal: ${formattedLocation}\n\nComentário completo capturado na reunião (leia na íntegra para compreender tudo, mas NÃO transcreva nem repita o texto integral na ata):\n"${cleanTranscript}"`,
      system_instruction: `Você é a inteligência executiva do sistema "AGENDEI", especializada em elaborar Atas Executivas sucintas em ${language || 'Português'}.

PRINCÍPIO FUNDAMENTAL (OBRIGATÓRIO):
Você ouve e analisa o comentário inteiro para não perder nenhuma decisão relevante, mas deve construir APENAS um resumo executivo sucinto.
- PROIBIDO fazer leitura na íntegra, transcrição literal, relato passo a passo ou reprodução de trechos longos da fala.
- Elimine saudações, rodeios, repetições e detalhes acessórios.
- Sintetize exclusivamente: (1) o que foi discutido e (2) os principais encaminhamentos.

FORMATO OFICIAL OBRIGATÓRIO:

${formalOpening}

### RESUMO EXECUTIVO
[Redija em NO MÁXIMO 1 parágrafo curto (2 a 4 frases diretas) o que foi discutido e o alinhamento central.]

### PRINCIPAIS ENCAMINHAMENTOS
* [Encaminhamento principal 1 — objetivo e curto]
* [Encaminhamento principal 2 — objetivo e curto]

${formalClosing}

A primeira linha deve ser exatamente "${formalOpening}" e a última linha exatamente "${formalClosing}". Sem títulos extras, sem DATA E HORÁRIO, sem PRESENTES, sem LOCAL E DATA, sem emojis, sem citações literais e sem invenção de dados.`,
      store: false,
      generation_config: { thinking_level: "low" },
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: {
          type: "object",
          properties: {
            markdownReport: { type: "string" },
          },
          required: ["markdownReport"]
        }
      }
    });

    let text = (interaction.output_text || '').trim();
    if (text.startsWith('```')) {
      text = text.replace(/^```(?:json|markdown|md)?\s*/i, '').replace(/\s*```$/, '').trim();
    }

    try {
      const jsonResponse = JSON.parse(text);
      if (jsonResponse && typeof jsonResponse.markdownReport === 'string' && jsonResponse.markdownReport.trim()) {
        return res.json({
          markdownReport: formatFormalMinutes(jsonResponse.markdownReport.trim(), activeAppointmentDate, resolvedClosingTime)
        });
      }
    } catch {
      if (text && !text.startsWith('{') && (text.includes('#') || text.length > 40)) {
        return res.json({
          markdownReport: formatFormalMinutes(text, activeAppointmentDate, resolvedClosingTime)
        });
      }
    }

    return res.status(502).json({ error: "Não foi possível gerar o resumo executivo da ata." });
  } catch (error: any) {
    console.error("Gemini Error:", error);
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/voice-assistant", async (req, res) => {
  try {
    const { message, history, selectedDate } = req.body;
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      return res.status(500).json({ error: "GEMINI_API_KEY is not configured on the server." });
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
    const now = new Date().toLocaleTimeString();
    const userSelectedDate = selectedDate ? new Date(selectedDate).toISOString().split('T')[0] : today;

    const createAppointmentTool = {
      name: 'create_appointment',
      description: 'Cria um novo compromisso na agenda do usuário.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          titulo: { type: Type.STRING, description: 'Título do compromisso (ex: Reunião de Vendas)' },
          data_inicio: { type: Type.STRING, description: 'Data e hora de início no formato ISO 8601 (ex: 2023-10-27T10:00:00)' },
          data_fim: { type: Type.STRING, description: 'Data e hora de término no formato ISO 8601' },
          descricao: { type: Type.STRING, description: 'Breve descrição do compromisso' },
          local: { type: Type.STRING, description: 'Local da reunião ou link' },
          categoria: { type: Type.STRING, description: 'Categoria (Trabalho, Pessoal, Urgente, Saúde)' },
          me_ligar_antes: { type: Type.BOOLEAN, description: 'Se o usuário deseja um alerta de ligação simulada antes do evento' }
        },
        required: ['titulo', 'data_inicio']
      }
    };

    // Convert history
    const formattedHistory = history ? history.map((msg: any) => {
      return `${msg.role === 'user' ? 'Usuário' : 'Assistente'}: ${msg.parts[0].text}`;
    }).join('\n') : '';

    const promptContext = `
    Histórico da conversa:
    ${formattedHistory}
    
    Mensagem atual do Usuário: ${message}
    `;

    const response = await ai.models.generateContent({
      model: "gemini-2.0-flash",
      contents: promptContext,
      config: {
        systemInstruction: `Você é a "Vicky", uma assistente de voz elegante e supereficiente para uma agenda inteligente. 
        Sua voz deve ser prestativa, curta e focada em produtividade.
        
        DATA REAL ATUAL: ${today} (ANO: 2026)
        HORA ATUAL: ${now}
        DATA SELECIONADA PELO USUÁRIO NA INTERFACE: ${userSelectedDate}
        
        REGRAS:
        1. Se o usuário pedir para agendar "hoje", "amanhã" ou datas relativas, considere a DATA REAL ATUAL.
        2. Se o usuário disser "agende para este dia", "marque para o dia selecionado" ou não especificar a data, assuma que ele quer agendar na DATA SELECIONADA PELO USUÁRIO NA INTERFACE (${userSelectedDate}).
        3. OBRIGATÓRIO: Sempre que o usuário solicitar um agendamento ou compromisso, você DEVE EXECUTAR A FERRAMENTA "create_appointment". Não apenas responda no texto, execute a ferramenta!
        4. Seja concisa. Não dê respostas longas.
        5. Se o usuário apenas conversar, responda de forma amigável e profissional.
        6. Idioma: Português do Brasil.`,
        tools: [{ functionDeclarations: [createAppointmentTool] }]
      }
    });

    let responseText = response.text || '';
    let toolCalls: any[] = [];
    
    if (response.functionCalls && response.functionCalls.length > 0) {
      for (const call of response.functionCalls) {
        toolCalls.push({
          name: call.name,
          args: call.args
        });
      }
    }

    res.json({ 
      text: responseText, 
      toolCalls: toolCalls
    });

  } catch (error: any) {
    console.error("Voice Assistant Error:", error);
    res.status(500).json({ error: error.message });
  }
});

export const handler = serverless(app);
