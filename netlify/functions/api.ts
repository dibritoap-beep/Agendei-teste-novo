import express from "express";
import { GoogleGenAI, Type } from "@google/genai";
import serverless from "serverless-http";

const app = express();
app.use(express.json({ limit: '10mb' }));

app.post("/api/analyze-meeting", async (req, res) => {
  try {
    const {
      transcript = '',
      language = 'Português',
      activeAppointmentTitle = '',
      activeAppointmentDate = '',
      activeAppointmentTime = '',
      activeAppointmentLocation = '',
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
    const fullDateExtenso = (activeAppointmentDate && /^\d{4}-\d{2}-\d{2}$/.test(activeAppointmentDate)
      ? new Date(`${activeAppointmentDate}T12:00:00`)
      : new Date()
    ).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' });

    const interaction = await ai.interactions.create({
      model: "gemini-helium",
      input: `Contexto do Compromisso:\nCompromisso: ${activeAppointmentTitle || 'Reunião Executiva'}\nData: ${formattedDate}\nHorário: ${formattedTime}\nLocal: ${formattedLocation}\n\nComentário completo capturado na reunião (leia na íntegra para compreender tudo, mas NÃO transcreva nem repita o texto integral na ata):\n"${cleanTranscript}"`,
      system_instruction: `Você é a inteligência executiva do sistema "AGENDEI", especializada em elaborar Atas Executivas sucintas em ${language || 'Português'}.

PRINCÍPIO FUNDAMENTAL (OBRIGATÓRIO):
Você ouve e analisa o comentário inteiro para não perder nenhuma decisão relevante, mas deve construir APENAS um resumo executivo sucinto.
- PROIBIDO fazer leitura na íntegra, transcrição literal, relato passo a passo ou reprodução de trechos longos da fala.
- Elimine saudações, rodeios, repetições e detalhes acessórios.
- Sintetize exclusivamente: (1) o que foi discutido e (2) os principais encaminhamentos.

ESTRUTURA OFICIAL OBRIGATÓRIA:

# MEMÓRIA DO REGISTRO EXECUTIVO DA REUNIÃO
## ${(activeAppointmentTitle || 'REUNIÃO EXECUTIVA').toUpperCase()}

* **DATA E HORÁRIO:** ${formattedDate} às ${formattedTime}
* **PRESENTES:** [Nomes citados; se nenhum, informe "Participantes do compromisso"]

---

### 1. RESUMO EXECUTIVO
[Redija em NO MÁXIMO 1 parágrafo curto (2 a 4 frases diretas) o que foi discutido e o alinhamento central.]

### 2. PRINCIPAIS ENCAMINHAMENTOS
* [Encaminhamento principal 1 — objetivo e curto]
* [Encaminhamento principal 2 — objetivo e curto]

---

**LOCAL E DATA:**  
${formattedLocation}, ${fullDateExtenso}.

Sem emojis, sem citações literais e sem invenção de dados.`,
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
        return res.json({ markdownReport: jsonResponse.markdownReport.trim() });
      }
    } catch {
      if (text && !text.startsWith('{') && text.includes('#')) {
        return res.json({ markdownReport: text });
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
