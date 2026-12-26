import { addDays, format } from 'date-fns';

export type CommitmentType = 'Reunião' | 'Visita' | 'Agenda';

export interface ParsedVoiceAppointment {
  title: string;
  category: CommitmentType;
  date: string;
  time: string;
  duration: number;
  location: string;
  description: string;
  hasExplicitTime: boolean;
  hasExplicitLocation: boolean;
  hasExplicitDescription: boolean;
}

const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  três: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  meia: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  treze: 13,
  catorze: 14,
  quatorze: 14,
  quinze: 15,
  dezesseis: 16,
  dezessete: 17,
  dezoito: 18,
  dezenove: 19,
  vinte: 20,
  'vinte e um': 21,
  'vinte e uma': 21,
  'vinte e dois': 22,
  'vinte e duas': 22,
  'vinte e tres': 23,
  'vinte e três': 23,
  trinta: 30,
  quarenta: 40,
  'quarenta e cinco': 45,
  cinquenta: 50,
};

const MONTHS_PT: Record<string, number> = {
  janeiro: 0,
  fevereiro: 1,
  marco: 2,
  março: 2,
  abril: 3,
  maio: 4,
  junho: 5,
  julho: 6,
  agosto: 7,
  setembro: 8,
  outubro: 9,
  novembro: 10,
  dezembro: 11,
};

const WEEKDAYS_PT: Record<string, number> = {
  domingo: 0,
  segunda: 1,
  terca: 2,
  terça: 2,
  quarta: 3,
  quinta: 4,
  sexta: 5,
  sabado: 6,
  sábado: 6,
};

function stripAccents(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function cleanSegment(text: string): string {
  return text
    .replace(/\|\|/g, ' ')
    .replace(/^[\s,;:\-–—.]+/, '')
    .replace(/[\s,;:\-–—.]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function capitalizeFirst(text: string): string {
  const cleaned = cleanSegment(text);
  if (!cleaned) return '';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function normalizeSpokenTimeWords(input: string): string {
  let out = input;

  const hourWordPattern =
    '(vinte e tr[eê]s|vinte e duas|vinte e dois|vinte e uma|vinte e um|dezenove|dezoito|dezessete|dezesseis|quinze|quatorze|catorze|treze|doze|onze|dez|nove|oito|sete|seis|cinco|quatro|tr[eê]s|duas|dois|uma|um|vinte)';
  const minWordPattern =
    '(quarenta e cinco|trinta|vinte|quinze|dez|cinco|meia)';

  // "às oito e quinze da manhã" / "às três e meia da tarde"
  out = out.replace(
    new RegExp(
      `(?<![\\p{L}\\p{N}])(às|as|à|a)\\s+${hourWordPattern}(?:\\s+horas?)?(?:\\s+e\\s+${minWordPattern})?(\\s+(?:da\\s+manh[ãa]|da\\s+tarde|da\\s+noite|da\\s+madrugada))?(?![\\p{L}\\p{N}])`,
      'giu'
    ),
    (_m, prep, hWord, mWord, period) => {
      const h = NUMBER_WORDS[hWord.toLowerCase()];
      if (typeof h !== 'number') return _m;
      const m = mWord
        ? mWord.toLowerCase() === 'meia'
          ? 30
          : NUMBER_WORDS[mWord.toLowerCase()] ?? 0
        : 0;
      return `${prep} ${h}:${String(m).padStart(2, '0')}${period || ''}`;
    }
  );

  // "oito horas da manhã" / "duas horas e meia"
  out = out.replace(
    new RegExp(
      `(?<![\\p{L}\\p{N}])${hourWordPattern}\\s+horas?(?:\\s+e\\s+${minWordPattern})?(\\s+(?:da\\s+manh[ãa]|da\\s+tarde|da\\s+noite|da\\s+madrugada))?(?![\\p{L}\\p{N}])`,
      'giu'
    ),
    (_m, hWord, mWord, period) => {
      const h = NUMBER_WORDS[hWord.toLowerCase()];
      if (typeof h !== 'number') return _m;
      const m = mWord
        ? mWord.toLowerCase() === 'meia'
          ? 30
          : NUMBER_WORDS[mWord.toLowerCase()] ?? 0
        : 0;
      return `${h}:${String(m).padStart(2, '0')}${period || ''}`;
    }
  );

  return out;
}

export function detectCommitmentType(text: string): CommitmentType {
  const plain = stripAccents(text).toLowerCase();
  if (/\breuniao\b|\breunioes\b/.test(plain)) return 'Reunião';
  if (/\bvisita\b|\bvisitas\b|\bvisitar\b|\bvistoria\b/.test(plain)) return 'Visita';
  if (/\bagenda\b|\bagendar\b|\bagendamento\b/.test(plain)) return 'Agenda';
  return 'Agenda';
}

export function parseVoiceAppointment(
  rawText: string,
  defaultDate: Date = new Date()
): ParsedVoiceAppointment {
  const original = (rawText || '').replace(/\s+/g, ' ').trim();
  const baseDate = Number.isNaN(defaultDate.getTime()) ? new Date() : defaultDate;
  const today = new Date();

  let targetDateStr = format(baseDate, 'yyyy-MM-dd');
  let working = normalizeSpokenTimeWords(original);

  // 1. Extrair data falada (com fronteiras Unicode para funcionar com acentos como "amanhã")
  if (/(?<![\p{L}\p{N}])depois\s+de\s+amanh[ãa](?![\p{L}\p{N}])/iu.test(working)) {
    targetDateStr = format(addDays(today, 2), 'yyyy-MM-dd');
    working = working.replace(/(?<![\p{L}\p{N}])(?:para\s+)?depois\s+de\s+amanh[ãa](?![\p{L}\p{N}])/giu, ' || ');
  } else if (/(?<![\p{L}\p{N}])amanh[ãa](?![\p{L}\p{N}])/iu.test(working)) {
    targetDateStr = format(addDays(today, 1), 'yyyy-MM-dd');
    working = working.replace(/(?<![\p{L}\p{N}])(?:para\s+)?amanh[ãa](?![\p{L}\p{N}])/giu, ' || ');
  } else if (/(?<![\p{L}\p{N}])hoje(?![\p{L}\p{N}])/iu.test(working)) {
    targetDateStr = format(today, 'yyyy-MM-dd');
    working = working.replace(/(?<![\p{L}\p{N}])(?:para\s+)?hoje(?![\p{L}\p{N}])/giu, ' || ');
  } else {
    const fullDateMatch = working.match(
      /(?<![\p{L}\p{N}])(?:(?:para|no|na)\s+(?:o\s+)?dia\s+|dia\s+)?(\d{1,2})\s+de\s+(janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)(?:\s+de\s+(\d{4}))?(?![\p{L}\p{N}])/iu
    );
    if (fullDateMatch) {
      const d = parseInt(fullDateMatch[1], 10);
      const m = MONTHS_PT[fullDateMatch[2].toLowerCase()];
      const y = fullDateMatch[3] ? parseInt(fullDateMatch[3], 10) : baseDate.getFullYear();
      if (d >= 1 && d <= 31 && typeof m === 'number') {
        const parsed = new Date(y, m, d, 12, 0, 0);
        if (!Number.isNaN(parsed.getTime())) {
          targetDateStr = format(parsed, 'yyyy-MM-dd');
          working = working.replace(fullDateMatch[0], ' || ');
        }
      }
    } else {
      const slashDateMatch = working.match(/(?<![\p{L}\p{N}])(?:(?:para|no)\s+(?:o\s+)?dia\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?![\p{L}\p{N}])/iu);
      if (slashDateMatch) {
        const d = parseInt(slashDateMatch[1], 10);
        const m = parseInt(slashDateMatch[2], 10) - 1;
        const rawY = slashDateMatch[3];
        const y = rawY
          ? rawY.length === 2
            ? 2000 + parseInt(rawY, 10)
            : parseInt(rawY, 10)
          : baseDate.getFullYear();
        if (d >= 1 && d <= 31 && m >= 0 && m <= 11) {
          const parsed = new Date(y, m, d, 12, 0, 0);
          if (!Number.isNaN(parsed.getTime())) {
            targetDateStr = format(parsed, 'yyyy-MM-dd');
            working = working.replace(slashDateMatch[0], ' || ');
          }
        }
      } else {
        const dayOnlyMatch = working.match(/(?<![\p{L}\p{N}])(?:para\s+(?:o\s+)?|no\s+)?dia\s+(\d{1,2})(?![\p{L}\p{N}])/iu);
        if (dayOnlyMatch) {
          const d = parseInt(dayOnlyMatch[1], 10);
          if (d >= 1 && d <= 31) {
            const parsed = new Date(baseDate.getFullYear(), baseDate.getMonth(), d, 12, 0, 0);
            if (!Number.isNaN(parsed.getTime())) {
              targetDateStr = format(parsed, 'yyyy-MM-dd');
              working = working.replace(dayOnlyMatch[0], ' || ');
            }
          }
        } else {
          const weekdayMatch = working.match(
            /(?<![\p{L}\p{N}])(?:na\s+(?:pr[óo]xima\s+)?|nesta\s+|para\s+)?(segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)(?:-feira)?(?![\p{L}\p{N}])/iu
          );
          if (weekdayMatch) {
            const targetDow = WEEKDAYS_PT[weekdayMatch[1].toLowerCase()];
            if (typeof targetDow === 'number') {
              const currentDow = today.getDay();
              let diff = (targetDow - currentDow + 7) % 7;
              if (diff === 0 && /pr[óo]xima/i.test(weekdayMatch[0])) diff = 7;
              targetDateStr = format(addDays(today, diff), 'yyyy-MM-dd');
              working = working.replace(weekdayMatch[0], ' || ');
            }
          }
        }
      }
    }
  }

  // 2. Extrair horário falado
  let timeStr = '09:00';
  let hasExplicitTime = false;

  const noonMatch = working.match(
    /(?:(?<![\p{L}\p{N}])(?:para\s+)?(?:às|as|à|a|ao)\s+)?(?<![\p{L}\p{N}])(meio[-\s]?dia|meia[-\s]?noite)(?:\s+e\s+(meia|\d{1,2}))?(?![\p{L}\p{N}])/iu
  );
  if (noonMatch) {
    const isNoon = /meio/i.test(noonMatch[1]);
    const hour = isNoon ? 12 : 0;
    const min = noonMatch[2]
      ? noonMatch[2].toLowerCase() === 'meia'
        ? 30
        : Math.min(59, parseInt(noonMatch[2], 10) || 0)
      : 0;
    timeStr = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    hasExplicitTime = true;
    working = working.replace(noonMatch[0], ' || ');
  } else {
    // Ex: "às 14h30", "14:30", "às 10 horas", "às 10 horas e meia", "às 9h15 da manhã"
    const timeMatch = working.match(
      /(?:(?<![\p{L}\p{N}])(?:para\s+)?(?:às|as|à|a)\s+)?(?<![\p{L}\p{N}])(\d{1,2})\s*(?:h|:|horas?)\s*(?:e\s*)?(\d{1,2}|meia|quinze|trinta|quarenta\s+e\s+cinco)?(?:\s*(?:min|minutos?))?(?:\s+(da\s+manh[ãa]|da\s+tarde|da\s+noite|da\s+madrugada))?(?![\p{L}\p{N}])/iu
    );
    // Ex: "às 9 e meia", "às 3 da tarde", "às 15"
    const barePrepTimeMatch = !timeMatch
      ? working.match(
          /(?<![\p{L}\p{N}])(?:para\s+(?:às|as)|às|as)\s+(\d{1,2})(?:\s+e\s+(meia|quinze|trinta|quarenta\s+e\s+cinco|\d{1,2}))?(?:\s+(da\s+manh[ãa]|da\s+tarde|da\s+noite|da\s+madrugada))?(?![\p{L}\p{N}])/iu
        )
      : null;

    const chosen = timeMatch || barePrepTimeMatch;
    if (chosen) {
      let hour = parseInt(chosen[1], 10);
      let min = 0;
      let period = '';

      const rawMinToken = (chosen[2] || '').toLowerCase().trim();
      if (rawMinToken) {
        min = rawMinToken === 'meia'
          ? 30
          : NUMBER_WORDS[rawMinToken] ?? (parseInt(rawMinToken, 10) || 0);
      }
      period = (chosen[3] || '').toLowerCase();

      if ((period.includes('tarde') || period.includes('noite')) && hour >= 1 && hour <= 11) {
        hour += 12;
      } else if ((period.includes('manh') || period.includes('madrugada')) && hour === 12) {
        hour = 0;
      }

      if (hour >= 0 && hour <= 23 && min >= 0 && min <= 59) {
        timeStr = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
        hasExplicitTime = true;
        working = working.replace(chosen[0], ' || ');
      }
    }
  }

  // 3. Extrair duração falada (opcional)
  let duration = 30;
  const durMatch = working.match(
    /(?<![\p{L}\p{N}])(?:com\s+)?(?:dura[çc][ãa]o\s+(?:de\s+)?|por\s+|durante\s+)(\d+)\s*(horas?|h|minutos?|min)(?:\s+e\s+meia)?(?![\p{L}\p{N}])/iu
  );
  if (durMatch) {
    const val = parseInt(durMatch[1], 10) || 30;
    const isHours = /^h/i.test(durMatch[2]);
    const hasHalf = /e\s+meia/i.test(durMatch[0]);
    duration = isHours ? val * 60 + (hasHalf ? 30 : 0) : val;
    working = working.replace(durMatch[0], ' || ');
  }

  // 4. Detectar tipo do compromisso (Reunião, Visita ou Agenda)
  const category = detectCommitmentType(original);

  // 5. Remover verbos introdutórios de comando ("agendar", "marcar", etc.) mantendo o tipo/assunto
  working = working
    .replace(
      /^(?:\|\|\s*)*(?:quero\s+|preciso\s+|vou\s+|vamos\s+|pode\s+|por\s+favor\s+)?(?:agendar|marcar|criar|anotar|registrar)\s+(?:uma?\s+)?(?:novo\s+|nova\s+)?/iu,
      ''
    )
    .trim();

  // 6. Identificar cláusulas de Local e Assuntos em qualquer ordem
  interface ClauseMarker {
    kind: 'location' | 'description' | 'break';
    start: number;
    contentStart: number;
    explicit?: boolean;
  }

  const markers: ClauseMarker[] = [];

  const breakRegex = /\|\|/g;
  let m: RegExpExecArray | null;
  while ((m = breakRegex.exec(working)) !== null) {
    markers.push({
      kind: 'break',
      start: m.index,
      contentStart: m.index + m[0].length,
    });
  }

  const descRegex =
    /(?:^|[\s|;,])(?:(?:assuntos?|pautas?|temas?|objetivos?)\s*(?::|ser[ãa]o|s[ãa]o|é|e)?\s+|sobre\s+|para\s+(?:tratar|falar|discutir|definir|alinhar|resolver|analisar|revisar|apresentar|aprovar|verificar|acompanhar|fechar|negociar|ver|avaliar)(?:\s+(?:de|da|do|sobre))?\s+|para\s+(?=(?:retirar|assinar|entregar|buscar|pegar|enviar|pagar|renovar|emitir|solicitar|conferir|fazer|visitar|inspecionar|vistoriar)(?![\p{L}\p{N}])))/giu;
  while ((m = descRegex.exec(working)) !== null) {
    const leadingSep = m[0].match(/^[\s|;,]+/);
    const offset = leadingSep ? leadingSep[0].length : 0;
    markers.push({
      kind: 'description',
      start: m.index + offset,
      contentStart: m.index + m[0].length,
      explicit: true,
    });
  }

  const explicitLocRegex =
    /(?:^|[\s|;,])(?:local(?:\s*(?::|ser[áa]|vai\s+ser|é|e|fica|no|na|em))?\s+|(?:pelo|pela|via|no|na|em)\s+(?=(?:google\s+meet|meet|zoom|teams|microsoft\s+teams|whatsapp|skype|online|on-line|remoto|presencial)(?![\p{L}\p{N}]))|(?:no|na|em)\s+(?=(?:sala|escrit[óo]rio|audit[óo]rio|sede|qg|prefeitura|secretaria|minist[ée]rio|c[âa]mara|cl[íi]nica|hospital|consult[óo]rio|obra|loja|galp[ãa]o|empresa|f[áa]brica|escola|faculdade|restaurante|hotel|banco|cart[óo]rio|f[óo]rum|tribunal|ag[êe]ncia|shopping|aeroporto|condom[íi]nio|centro|pr[ée]dio|edif[íi]cio|bloco|avenida|av\.?|rua|r\.?|pra[çc]a|casa|resid[êe]ncia)(?![\p{L}\p{N}])))/giu;
  while ((m = explicitLocRegex.exec(working)) !== null) {
    const leadingSep = m[0].match(/^[\s|;,]+/);
    const offset = leadingSep ? leadingSep[0].length : 0;
    markers.push({
      kind: 'location',
      start: m.index + offset,
      contentStart: m.index + m[0].length,
      explicit: true,
    });
  }

  const genericLocRegex =
    /(?:^|[\s|;,])(?:no|na|nos|nas|em)\s+(?!(?:dia|hor[áa]rio|parte|manh[ãa]|tarde|noite|seguida|geral|total|breve|caso|ano|m[êe]s)(?![\p{L}\p{N}]))/giu;
  while ((m = genericLocRegex.exec(working)) !== null) {
    const leadingSep = m[0].match(/^[\s|;,]+/);
    const offset = leadingSep ? leadingSep[0].length : 0;
    const startPos = m.index + offset;
    const alreadyCovered = markers.some(
      (existing) => Math.abs(existing.start - startPos) < 3
    );
    if (!alreadyCovered) {
      markers.push({
        kind: 'location',
        start: startPos,
        contentStart: m.index + m[0].length,
        explicit: false,
      });
    }
  }

  markers.sort((a, b) => a.start - b.start);

  // Filtrar marcadores genéricos ("no/na/em") que aparecem DENTRO de uma cláusula de assuntos já iniciada
  // (ex: "sobre vendas no varejo"), preservando marcadores explícitos de local ou após quebra ||.
  const filteredMarkers: ClauseMarker[] = [];
  let activeClause: 'title' | 'location' | 'description' = 'title';
  let hasLocationYet = false;

  for (const mk of markers) {
    if (mk.kind === 'break') {
      filteredMarkers.push(mk);
      activeClause = 'title';
      continue;
    }
    if (mk.kind === 'location' && activeClause === 'description' && !mk.explicit && hasLocationYet) {
      continue;
    }
    if (mk.kind === 'location' && activeClause === 'description' && !mk.explicit) {
      // Se ainda não tínhamos local e o trecho parece ser parte do assunto ("sobre vendas no varejo"),
      // só separamos se for marcador explícito ou se vier após pausa/||.
      continue;
    }
    filteredMarkers.push(mk);
    if (mk.kind === 'location') {
      activeClause = 'location';
      hasLocationYet = true;
    } else if (mk.kind === 'description') {
      activeClause = 'description';
    }
  }

  const titleParts: string[] = [];
  const locationParts: string[] = [];
  const descriptionParts: string[] = [];

  if (filteredMarkers.length === 0) {
    titleParts.push(working);
  } else {
    const firstPrefix = working.slice(0, filteredMarkers[0].start);
    if (cleanSegment(firstPrefix)) {
      titleParts.push(firstPrefix);
    }

    for (let i = 0; i < filteredMarkers.length; i++) {
      const curr = filteredMarkers[i];
      const next = filteredMarkers[i + 1];
      const sliceEnd = next ? next.start : working.length;
      const chunk = cleanSegment(working.slice(curr.contentStart, sliceEnd));
      if (!chunk) continue;

      if (curr.kind === 'location') {
        locationParts.push(chunk);
      } else if (curr.kind === 'description') {
        descriptionParts.push(chunk);
      } else if (curr.kind === 'break' && titleParts.length === 0) {
        // Caso o horário tenha vindo no início ("Às 15h visita ..."), o texto após || antes do próximo marcador é o título!
        titleParts.push(chunk);
      }
    }
  }

  let titleStr = capitalizeFirst(titleParts.join(' '));
  const locationStr = capitalizeFirst(locationParts.join(', '));
  const descriptionStr = capitalizeFirst(descriptionParts.join(', '));

  if (!titleStr) {
    titleStr = category;
  } else {
    const plainTitle = stripAccents(titleStr).toLowerCase();
    const hasTypeWord = /\b(reuniao|visita|agenda|consulta|compromisso|encontro)\b/.test(plainTitle);
    if (!hasTypeWord) {
      titleStr = `${category}: ${titleStr}`;
    }
  }

  return {
    title: titleStr,
    category,
    date: targetDateStr,
    time: timeStr,
    duration,
    location: locationStr,
    description: descriptionStr,
    hasExplicitTime,
    hasExplicitLocation: locationStr.length > 0,
    hasExplicitDescription: descriptionStr.length > 0,
  };
}
