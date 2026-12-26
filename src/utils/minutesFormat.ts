const MONTH_NAMES_PT = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

const parseMeetingDate = (dateStr?: string, timestamp?: string): Date => {
  if (typeof dateStr === 'string') {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
    if (match) {
      const y = parseInt(match[1], 10);
      const m = parseInt(match[2], 10) - 1;
      const d = parseInt(match[3], 10);
      const parsed = new Date(y, m, d, 12, 0, 0, 0);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
  }
  if (typeof timestamp === 'string' && timestamp.trim()) {
    const parsedTs = new Date(timestamp);
    if (!Number.isNaN(parsedTs.getTime())) return parsedTs;
  }
  return new Date();
};

export const formatClosingTime = (closingTime?: string, timestamp?: string): string => {
  if (typeof closingTime === 'string') {
    const match = /^(\d{1,2}):(\d{2})/.exec(closingTime.trim());
    if (match) {
      const hh = match[1].padStart(2, '0');
      const mm = match[2];
      return `${hh}:${mm}`;
    }
  }
  if (typeof timestamp === 'string' && timestamp.trim()) {
    const parsedTs = new Date(timestamp);
    if (!Number.isNaN(parsedTs.getTime())) {
      return parsedTs.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    }
  }
  return new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
};

export const buildFormalOpening = (dateStr?: string, timestamp?: string): string => {
  const date = parseMeetingDate(dateStr, timestamp);
  const day = date.getDate();
  const monthName = MONTH_NAMES_PT[date.getMonth()] || 'janeiro';
  const year = date.getFullYear();
  return `Aos ${day} dias do mês de ${monthName} de ${year}, deu-se início à reunião.`;
};

export const buildFormalClosing = (closingTime?: string, timestamp?: string): string => {
  const time = formatClosingTime(closingTime, timestamp);
  return `Nada mais havendo a tratar, a reunião encerrou-se por volta das ${time}.`;
};

const OPENING_REGEX = /^aos\s+\d{1,2}\s+dias?\s+do\s+m[êe]s\s+de\s+[a-zçãéíóú]+\s+de\s+\d{4}\s*,?\s*deu-se\s+in[íi]cio\s+[àa]\s+reuni[ãa]o\.?$/i;
const CLOSING_CAPTURE_REGEX = /nada\s+mais\s+havendo\s+a\s+tratar\s*,?\s*a\s+reuni[ãa]o\s+encerrou-se\s+por\s+volta\s+das\s+([\d]{1,2}[:h][\d]{2})\.?/i;
const LOCAL_DATA_REGEX = /^\*{0,2}\s*LOCAL\s+E\s+DATA\s*:?\s*\*{0,2}/i;

export interface FormatMinutesOptions {
  date?: string;
  closingTime?: string;
  timestamp?: string;
}

/**
 * Garante de forma determinística o formato oficial da ata do AGENDEI:
 * 1. Abertura formal com a data da reunião.
 * 2. Corpo com o resumo executivo sucinto e os principais encaminhamentos.
 * 3. Encerramento formal com a hora do encerramento.
 */
export const formatMeetingMinutes = (
  rawMarkdown: string,
  options: FormatMinutesOptions = {}
): string => {
  const text = (typeof rawMarkdown === 'string' ? rawMarkdown : '').replace(/\r\n/g, '\n').trim();
  const opening = buildFormalOpening(options.date, options.timestamp);

  // Preserva a hora de encerramento já registrada na ata, se existir e nenhuma nova foi passada
  let existingClosingTime: string | undefined;
  const closingMatch = CLOSING_CAPTURE_REGEX.exec(text);
  if (closingMatch && closingMatch[1]) {
    existingClosingTime = closingMatch[1].replace('h', ':');
  }
  const closing = buildFormalClosing(options.closingTime || existingClosingTime, options.timestamp);

  const rawLines = text.split('\n');
  const bodyLines: string[] = [];
  let skippingTrailingLocationDate = false;
  let skippedTitleOnce = false;
  let skippedSubtitleOnce = false;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();

    if (!trimmed) {
      if (skippingTrailingLocationDate) continue;
      if (bodyLines.length > 0 && bodyLines[bodyLines.length - 1] !== '') {
        bodyLines.push('');
      }
      continue;
    }

    const plain = trimmed.replace(/\*\*/g, '').replace(/^[-*•]\s*/, '').trim();

    // Remove cabeçalhos antigos de título / subtítulo / metadados
    if (!skippedTitleOnce && (trimmed.startsWith('# ') || /^MEM[ÓO]RIA\s+DO\s+REGISTRO\s+EXECUTIVO/i.test(plain))) {
      skippedTitleOnce = true;
      continue;
    }
    if (!skippedSubtitleOnce && bodyLines.length === 0 && trimmed.startsWith('## ')) {
      skippedSubtitleOnce = true;
      continue;
    }
    if (bodyLines.length === 0 && /^(DATA\s+E\s+HOR[ÁA]RIO|PRESENTES)\s*:/i.test(plain)) {
      continue;
    }

    // Remove linhas de abertura/encerramento duplicadas (serão inseridas no formato oficial)
    if (OPENING_REGEX.test(plain) || CLOSING_CAPTURE_REGEX.test(plain)) {
      continue;
    }

    // Remove bloco legado "LOCAL E DATA:" ao final
    if (LOCAL_DATA_REGEX.test(plain)) {
      skippingTrailingLocationDate = true;
      continue;
    }
    if (skippingTrailingLocationDate) {
      if (trimmed === '---' || trimmed === '***' || trimmed === '___') {
        skippingTrailingLocationDate = false;
      }
      continue;
    }

    // Remove divisores soltos no início/fim do corpo
    if (trimmed === '---' || trimmed === '***' || trimmed === '___') {
      continue;
    }

    bodyLines.push(trimmed);
  }

  // Remove linhas vazias extras no início e no final do corpo
  while (bodyLines.length > 0 && bodyLines[0] === '') bodyLines.shift();
  while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1] === '') bodyLines.pop();

  const body = bodyLines.join('\n').trim();

  if (!body) {
    return `${opening}\n\n${closing}`;
  }

  return `${opening}\n\n${body}\n\n${closing}`;
};
