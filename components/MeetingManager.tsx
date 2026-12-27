
import React, { useState, useRef, useEffect } from 'react';
import { VoiceState, MeetingReport, Appointment } from '../src/types';
import { Mic, Square, CheckCircle, Loader2, Sparkles, RefreshCcw, XCircle, Pause, Play } from 'lucide-react';

interface MeetingManagerProps {
  activeAppointment: Appointment | null;
  onReportGenerated: (report: MeetingReport) => void;
  selectedLanguage: { id: string; label: string; name: string; locale: any };
  onTimerUpdate?: (time: number) => void;
  onRecordingStateChange?: (isRecording: boolean) => void;
}

const TRANSLATIONS: Record<string, any> = {
  pt: { sessao: 'CAPTURA ATIVA', caption: 'GRAVE OU COMENTE OS PRINCIPAIS PONTOS', finalizar: 'ENCERRAR E GERAR MEMÓRIA', ouvindo: 'TRANSCREVENDO...', redigindo: 'REDIGINDO MEMÓRIA...', sintetizando: 'PROCESSANDO...', erro: 'ERRO DE CONEXÃO', tentar: 'REINICIAR', sintese: 'ANÁLISE DE AUTENTICIDADE', fidelidade: 'PRECISÃO', silenciando: 'CANAL DE ÁUDIO ATIVO', regravar: 'DESCARTAR' },
};

const MeetingManager: React.FC<MeetingManagerProps> = ({ activeAppointment, onReportGenerated, selectedLanguage, onTimerUpdate, onRecordingStateChange }) => {
  const [status, setStatus] = useState<VoiceState>(VoiceState.IDLE);
  const [timer, setTimer] = useState(0);
  const [transcriptBuffer, setTranscriptBuffer] = useState('');
  const [isPaused, setIsPaused] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [generationPercent, setGenerationPercent] = useState(0);
  const [generationStage, setGenerationStage] = useState('Preparando registro...');
  
  const intervalRef = useRef<any>(null);
  const recognitionRef = useRef<any>(null);
  const restartTimerRef = useRef<any>(null);
  const finalizeTimerRef = useRef<any>(null);
  const progressTickerRef = useRef<any>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const userCancelledRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordedAudioRef = useRef<{ base64: string; mimeType: string } | null>(null);
  const wasRecordingSessionRef = useRef(false);
  const transcriptRef = useRef('');
  const committedTranscriptRef = useRef('');
  const sessionTranscriptRef = useRef('');
  const isStoppingRef = useRef(false);
  const isPausedRef = useRef(false);
  const isRecordingActiveRef = useRef(false);
  const isProcessingRef = useRef(false);
  const timerRef = useRef(0);

  const t = TRANSLATIONS[selectedLanguage.id] || TRANSLATIONS.pt;

  const clearProgressTicker = () => {
    if (progressTickerRef.current) {
      clearInterval(progressTickerRef.current);
      progressTickerRef.current = null;
    }
  };

  const stopMediaTracksOnly = () => {
    if (mediaStreamRef.current) {
      try {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      } catch {
        // ignore track stop error
      }
      mediaStreamRef.current = null;
    }
  };

  const clearTimers = () => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    if (finalizeTimerRef.current) {
      clearTimeout(finalizeTimerRef.current);
      finalizeTimerRef.current = null;
    }
    clearProgressTicker();
  };

  useEffect(() => {
    isStoppingRef.current = false;
    isProcessingRef.current = false;
    isRecordingActiveRef.current = false;
    return () => {
      isRecordingActiveRef.current = false;
      isStoppingRef.current = true;
      clearTimers();
      if (abortControllerRef.current) {
        try {
          abortControllerRef.current.abort();
        } catch {
          // ignore abort errors on unmount
        }
        abortControllerRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore stop error
        }
      }
      mediaRecorderRef.current = null;
      stopMediaTracksOnly();
      if (recognitionRef.current) {
        try {
          recognitionRef.current.onresult = null;
          recognitionRef.current.onerror = null;
          recognitionRef.current.onend = null;
          recognitionRef.current.abort?.();
          recognitionRef.current.stop?.();
        } catch {
          // ignore cleanup errors
        }
        recognitionRef.current = null;
      }
    };
  }, []);

  const startMediaRecorderFallback = async () => {
    if (!isRecordingActiveRef.current || mediaRecorderRef.current) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!isRecordingActiveRef.current) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];
      recordedAudioRef.current = null;

      let mimeTypeOption: string | undefined;
      for (const candidate of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']) {
        if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(candidate)) {
          mimeTypeOption = candidate;
          break;
        }
      }

      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, {
          ...(mimeTypeOption ? { mimeType: mimeTypeOption } : {}),
          audioBitsPerSecond: 24000,
        });
      } catch {
        recorder = mimeTypeOption ? new MediaRecorder(stream, { mimeType: mimeTypeOption }) : new MediaRecorder(stream);
      }
      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };
      recorder.start(1000);
      mediaRecorderRef.current = recorder;
      setMicError(null);
    } catch {
      // Silencioso: usuário ainda pode digitar ou finalizar pela pauta da reunião
    }
  };

  const stopMediaCapture = (): Promise<{ base64: string; mimeType: string } | null> => {
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;

    if (!recorder || recorder.state === 'inactive') {
      stopMediaTracksOnly();
      return Promise.resolve(recordedAudioRef.current);
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        stopMediaTracksOnly();
        const chunks = audioChunksRef.current;
        audioChunksRef.current = [];
        if (!chunks.length) {
          resolve(recordedAudioRef.current);
          return;
        }
        const mimeType = recorder.mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: mimeType });
        // Mantém abaixo do limite de payload de funções serverless (Vercel 4.5MB / Netlify 6MB)
        if (blob.size < 256 || blob.size > 2.5 * 1024 * 1024) {
          resolve(recordedAudioRef.current);
          return;
        }
        const reader = new FileReader();
        reader.onloadend = () => {
          const dataUrl = typeof reader.result === 'string' ? reader.result : '';
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          if (base64) {
            const audio = { base64, mimeType: mimeType.split(';')[0] || 'audio/webm' };
            recordedAudioRef.current = audio;
            resolve(audio);
          } else {
            resolve(recordedAudioRef.current);
          }
        };
        reader.onerror = () => resolve(recordedAudioRef.current);
        reader.readAsDataURL(blob);
      };

      const guardTimer = setTimeout(finish, 350);
      recorder.onstop = () => {
        clearTimeout(guardTimer);
        finish();
      };
      try {
        recorder.stop();
      } catch {
        clearTimeout(guardTimer);
        finish();
      }
    });
  };

  const createAndStartRecognition = () => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition || isStoppingRef.current || isPausedRef.current || !isRecordingActiveRef.current) {
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = selectedLanguage.locale?.code || 'pt-BR';
    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onresult = (event: any) => {
      if (isPausedRef.current) return;

      let sessionFinal = '';
      let sessionInterim = '';

      for (let i = 0; i < event.results.length; ++i) {
        const piece = (event.results[i][0]?.transcript || '').trim();
        if (!piece) continue;
        if (event.results[i].isFinal) {
          sessionFinal = sessionFinal ? `${sessionFinal} ${piece}` : piece;
        } else {
          sessionInterim = sessionInterim ? `${sessionInterim} ${piece}` : piece;
        }
      }

      const sessionCombined = [sessionFinal, sessionInterim].filter(Boolean).join(' ').trim();
      sessionTranscriptRef.current = sessionCombined;

      const fullText = [committedTranscriptRef.current, sessionCombined]
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      transcriptRef.current = fullText;
      setTranscriptBuffer(fullText);
    };

    recognition.onerror = (event: any) => {
      const err = event?.error;
      if (err === 'no-speech' || err === 'aborted') {
        return;
      }
      console.error("Erro Recognition:", err);
      if (err === 'not-allowed' || err === 'service-not-allowed' || err === 'audio-capture' || err === 'network') {
        void startMediaRecorderFallback();
      }
    };

    recognition.onend = () => {
      if (sessionTranscriptRef.current) {
        committedTranscriptRef.current = [committedTranscriptRef.current, sessionTranscriptRef.current]
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        sessionTranscriptRef.current = '';
        transcriptRef.current = committedTranscriptRef.current;
        setTranscriptBuffer(committedTranscriptRef.current);
      }

      if (isStoppingRef.current) {
        if (finalizeTimerRef.current) {
          clearTimeout(finalizeTimerRef.current);
          finalizeTimerRef.current = null;
        }
        void submitCapturedMeeting();
        return;
      }

      if (isPausedRef.current || !isRecordingActiveRef.current) {
        return;
      }

      restartTimerRef.current = setTimeout(() => {
        if (!isStoppingRef.current && !isPausedRef.current && isRecordingActiveRef.current) {
          createAndStartRecognition();
        }
      }, 120);
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch (e) {
      console.error("Erro ao iniciar SpeechRecognition:", e);
      void startMediaRecorderFallback();
    }
  };

  const startRecording = async () => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    try {
      clearTimers();
      isStoppingRef.current = false;
      isPausedRef.current = false;
      isProcessingRef.current = false;
      isRecordingActiveRef.current = true;
      wasRecordingSessionRef.current = true;
      recordedAudioRef.current = null;
      audioChunksRef.current = [];
      setIsPaused(false);
      setStatus(VoiceState.RECORDING);
      const existingNotes = transcriptBuffer.trim();
      committedTranscriptRef.current = existingNotes;
      sessionTranscriptRef.current = '';
      transcriptRef.current = existingNotes;
      setTimer(0);
      timerRef.current = 0;
      setMicError(null);

      if (SpeechRecognition) {
        createAndStartRecognition();
      } else {
        void startMediaRecorderFallback();
      }

      intervalRef.current = setInterval(() => {
        if (isPausedRef.current) return;
        timerRef.current += 1;
        const newTime = timerRef.current;
        setTimer(newTime);
        if (onTimerUpdate) onTimerUpdate(newTime);
      }, 1000);

      if (onRecordingStateChange) onRecordingStateChange(true);
    } catch (err) {
      console.error("Erro ao iniciar gravação:", err);
      isRecordingActiveRef.current = false;
      setMicError("Não foi possível inicializar o microfone. Use a caixa abaixo para digitar!");
    }
  };

  const togglePause = () => {
    const newPausedState = !isPaused;
    setIsPaused(newPausedState);
    isPausedRef.current = newPausedState;

    if (newPausedState) {
      if (restartTimerRef.current) {
        clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore stop error
        }
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
        try {
          mediaRecorderRef.current.pause?.();
        } catch {
          // ignore pause error
        }
      }
    } else {
      createAndStartRecognition();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'paused') {
        try {
          mediaRecorderRef.current.resume?.();
        } catch {
          // ignore resume error
        }
      }
    }
  };

  const cancelGeneration = () => {
    userCancelledRef.current = true;
    clearProgressTicker();
    if (abortControllerRef.current) {
      try {
        abortControllerRef.current.abort(new Error('USER_CANCELLED'));
      } catch {
        // ignore abort error
      }
      abortControllerRef.current = null;
    }
    isStoppingRef.current = false;
    isProcessingRef.current = false;
    setStatus(VoiceState.IDLE);
    setGenerationPercent(0);
    setMicError('Geração cancelada. Suas anotações foram mantidas abaixo.');
  };

  const submitCapturedMeeting = async () => {
    if (isProcessingRef.current) return;
    isProcessingRef.current = true;
    isRecordingActiveRef.current = false;
    clearTimers();
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onresult = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.onend = null;
      } catch {
        // ignore cleanup
      }
      recognitionRef.current = null;
    }

    if (onRecordingStateChange) onRecordingStateChange(false);

    setStatus(VoiceState.PROCESSING);
    setGenerationPercent(10);
    setGenerationStage('Preparando conteúdo...');
    setMicError(null);

    const capturedAudio = await stopMediaCapture();

    let finalTranscript = (
      transcriptRef.current ||
      [committedTranscriptRef.current, sessionTranscriptRef.current].filter(Boolean).join(' ') ||
      transcriptBuffer
    ).trim();

    if (!finalTranscript && !capturedAudio) {
      if (wasRecordingSessionRef.current) {
        finalTranscript = `Reunião realizada e encerrada após gravação de ${Math.max(1, timerRef.current)} segundos. Compromisso: ${activeAppointment?.title || 'Reunião Executiva'}.${activeAppointment?.description ? ` Pautas previstas: ${activeAppointment.description}.` : ''}${activeAppointment?.location ? ` Local: ${activeAppointment.location}.` : ''}`;
      } else {
        setMicError("Nenhum texto ou áudio capturado. Digite os pontos da reunião no campo de texto ou grave com o microfone.");
        setStatus(VoiceState.IDLE);
        isStoppingRef.current = false;
        isProcessingRef.current = false;
        return;
      }
    }

    setGenerationPercent(16);
    setGenerationStage('Enviando anotações...');
    userCancelledRef.current = false;

    progressTickerRef.current = setInterval(() => {
      setGenerationPercent((prev) => (prev < 84 ? prev + 3 : prev));
    }, 320);

    const parseSsePayload = (rawText: string): string => {
      let parsedReport = '';
      const blocks = rawText.replace(/\r\n/g, '\n').split('\n\n');
      for (const rawBlock of blocks) {
        const trimmed = rawBlock.trim();
        if (!trimmed) continue;
        const dataLine = trimmed.split('\n').find((line) => line.startsWith('data:'));
        if (!dataLine) continue;
        const payloadStr = dataLine.slice(5).trim();
        if (!payloadStr) continue;
        const evt = JSON.parse(payloadStr);
        if (evt.type === 'progress') {
          if (typeof evt.percent === 'number') {
            setGenerationPercent((prev) => Math.max(prev, Math.min(99, evt.percent)));
          }
          if (typeof evt.stage === 'string' && evt.stage) {
            setGenerationStage(evt.stage);
          }
        } else if (evt.type === 'done') {
          setGenerationPercent(100);
          setGenerationStage(evt.stage || 'Memória concluída!');
          parsedReport = (evt.markdownReport || evt.report || '').trim();
        } else if (evt.type === 'error') {
          throw new Error(evt.error || 'Erro ao gerar a ata executiva.');
        }
      }
      return parsedReport;
    };

    try {
      const closingTime = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      const baseRequestBody = {
        transcript: finalTranscript,
        audioBase64: capturedAudio?.base64 || '',
        audioMimeType: capturedAudio?.mimeType || '',
        language: selectedLanguage.name || 'Português',
        termsAccepted: true,
        activeAppointmentTitle: activeAppointment?.title || 'Reunião Executiva',
        activeAppointmentDate: activeAppointment?.date || '',
        activeAppointmentTime: activeAppointment?.time || '',
        activeAppointmentLocation: activeAppointment?.location || '',
        closingTime,
      };

      const fetchMinutes = async (useStream: boolean, omitAudio = false): Promise<string> => {
        if (userCancelledRef.current) {
          throw new Error('USER_CANCELLED');
        }
        const attemptController = new AbortController();
        abortControllerRef.current = attemptController;
        const timeoutMs = useStream ? 18000 : 25000;
        const timeoutId = setTimeout(() => {
          try {
            attemptController.abort(new Error('TIMEOUT'));
          } catch {
            // ignore abort error
          }
        }, timeoutMs);

        try {
          const payloadBody = omitAudio
            ? { ...baseRequestBody, audioBase64: '', audioMimeType: '', stream: useStream }
            : { ...baseRequestBody, stream: useStream };

          const response = await fetch('/api/analyze-meeting', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(useStream ? { Accept: 'text/event-stream' } : {}),
            },
            signal: attemptController.signal,
            body: JSON.stringify(payloadBody),
          });

          if (!response.ok) {
            let errMsg = "Não foi possível gerar o resumo executivo da ata.";
            try {
              const errData = await response.json();
              if (errData && errData.error) {
                errMsg = errData.error;
              }
            } catch (_) {}
            throw new Error(errMsg);
          }

          const contentType = (response.headers.get('content-type') || '').toLowerCase();
          if (contentType.includes('text/event-stream')) {
            if (response.body) {
              const reader = response.body.getReader();
              const decoder = new TextDecoder('utf-8');
              let buffer = '';
              let streamedReport = '';

              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

                const lastSep = buffer.lastIndexOf('\n\n');
                if (lastSep !== -1) {
                  const readyChunk = buffer.slice(0, lastSep + 2);
                  buffer = buffer.slice(lastSep + 2);
                  const partialDone = parseSsePayload(readyChunk);
                  if (partialDone) streamedReport = partialDone;
                }
              }
              if (buffer.trim()) {
                const tailDone = parseSsePayload(buffer);
                if (tailDone) streamedReport = tailDone;
              }
              return streamedReport;
            }
            const fullSseText = await response.text();
            return parseSsePayload(fullSseText);
          }

          const result = await response.json();
          setGenerationPercent(100);
          setGenerationStage('Memória concluída!');
          return (result.markdownReport || result.report || '').trim();
        } finally {
          clearTimeout(timeoutId);
          if (abortControllerRef.current === attemptController) {
            abortControllerRef.current = null;
          }
        }
      };

      let reportText = '';
      let lastError: any = null;

      // 1) Tenta SSE com progresso rápido; se oscilar/buffering em serverless ou proxy móvel, cai para JSON
      try {
        reportText = await fetchMinutes(true, false);
      } catch (err: any) {
        if (userCancelledRef.current) throw err;
        lastError = err;
      }

      // 2) Fallback automático em JSON (mantendo áudio se houver)
      if (!reportText && !userCancelledRef.current) {
        setGenerationStage('Concluindo registro...');
        try {
          reportText = await fetchMinutes(false, false);
        } catch (err: any) {
          if (userCancelledRef.current) throw err;
          lastError = err;
        }
      }

      // 3) Se o upload de áudio falhou (ex.: limite de payload serverless 413/codec móvel), garante geração via contexto/texto
      if (!reportText && baseRequestBody.audioBase64 && !userCancelledRef.current) {
        setGenerationStage('Finalizando memória executiva...');
        reportText = await fetchMinutes(false, true);
      }

      if (!reportText) {
        throw lastError || new Error("A IA não retornou o resumo executivo da ata. Tente novamente.");
      }

      wasRecordingSessionRef.current = false;
      onReportGenerated({
        id: Math.random().toString(36).substr(2, 9),
        appointmentId: activeAppointment?.id || '',
        timestamp: new Date().toISOString(),
        markdownReport: reportText,
      });
      setStatus(VoiceState.IDLE);
    } catch (error: any) {
      const reasonMsg = String(error?.message || '');
      if (userCancelledRef.current || reasonMsg === 'USER_CANCELLED') {
        return;
      }
      console.error("Erro no processamento IA:", error);
      if (reasonMsg === 'TIMEOUT' || error?.name === 'AbortError') {
        setMicError("A geração demorou mais que o esperado na conexão. Suas anotações foram preservadas abaixo para tentar novamente.");
      } else {
        setMicError(error?.message || "Erro ao gerar o resumo executivo da ata. Seus comentários foram mantidos abaixo para tentar novamente.");
      }
      setStatus(VoiceState.IDLE);
    } finally {
      clearProgressTicker();
      abortControllerRef.current = null;
      isStoppingRef.current = false;
      isProcessingRef.current = false;
    }
  };

  const stopRecordingAndProcess = async () => {
    if (isStoppingRef.current || isProcessingRef.current) return;
    isStoppingRef.current = true;
    isRecordingActiveRef.current = false;

    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }

    setStatus(VoiceState.PROCESSING);
    setGenerationPercent(8);
    setGenerationStage('Encerrando captura...');

    const activeRec = recognitionRef.current;
    recognitionRef.current = null;

    if (activeRec && !isPausedRef.current) {
      try {
        activeRec.stop();
        finalizeTimerRef.current = setTimeout(() => {
          try {
            activeRec.onresult = null;
            activeRec.onerror = null;
            activeRec.onend = null;
          } catch {
            // ignore cleanup
          }
          void submitCapturedMeeting();
        }, 200);
        return;
      } catch {
        // fall through to direct submit
      }
    }

    void submitCapturedMeeting();
  };

  const formatTime = (s: number) => `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`;
  const isRecordingMode = status === VoiceState.RECORDING || status === VoiceState.LISTENING;

  if (!activeAppointment) return null;

  return (
    <div className="bg-[#FFF8D6] rounded-[2.5rem] p-2 text-[#0A1931] relative overflow-hidden shadow-xl border-2 border-[#FFD700]/30">
      <div className="flex items-start justify-between mb-8 px-6 pt-6">
        <div className="flex-1 pr-4">
          <span className="text-[14px] font-black text-[#B8860B] uppercase tracking-[0.3em] bg-[#B8860B]/10 border border-[#B8860B]/20 px-5 py-2.5 rounded-full mb-4 inline-block">{t.sessao}</span>
          <h3 className="text-3xl font-black tracking-tight text-[#0A1931] uppercase leading-none mb-3">{activeAppointment.title}</h3>
          {activeAppointment.description && (
            <div className="bg-black/5 p-4 rounded-xl border border-black/10">
              <p className="text-[12px] font-black text-[#0A1931]/60 uppercase tracking-widest mb-1">Pautas da Reunião</p>
              <p className="text-sm font-medium text-[#0A1931]/80 uppercase">{activeAppointment.description}</p>
            </div>
          )}
        </div>
        {isRecordingMode && (
          <div className="flex items-center gap-3 px-5 py-2.5 bg-red-50 text-red-600 rounded-2xl border-2 border-red-100 shadow-sm shrink-0">
            <div className="w-3 h-3 bg-red-600 rounded-full animate-pulse"></div>
            <span className="text-[16px] font-black font-mono">{formatTime(timer)}</span>
          </div>
        )}
      </div>

      <div className="flex flex-col items-center justify-center py-8 sm:py-12 border-2 border-black/5 rounded-[2rem] sm:rounded-[3rem] bg-white/50 mb-6 sm:mb-8 px-4 sm:px-8 relative shadow-inner mx-2 sm:mx-4">
        {status === VoiceState.IDLE && (
          <div className="flex flex-col items-center w-full">
            <div className="w-full mb-6 relative">
              <textarea
                value={transcriptBuffer}
                onChange={(e) => {
                  const val = e.target.value;
                  setTranscriptBuffer(val);
                  transcriptRef.current = val;
                  committedTranscriptRef.current = val;
                  sessionTranscriptRef.current = '';
                }}
                placeholder="Digite os principais pontos da reunião aqui, ou clique no microfone para gravar..."
                className="w-full h-32 sm:h-40 bg-black/5 text-[#0A1931] font-bold p-4 rounded-2xl border-2 border-black/10 focus:border-[#B8860B]/50 focus:ring-0 focus:outline-none text-[14px] sm:text-[16px] custom-scrollbar placeholder:text-[#0A1931]/40"
              />
            </div>

            {micError && (
              <div className="mb-4 w-full p-3.5 bg-orange-500/10 border border-orange-500/20 text-orange-700 rounded-xl text-xs font-semibold leading-relaxed text-center">
                {micError}
              </div>
            )}
            
            <div className="flex flex-wrap items-center justify-center gap-4 mb-6">
              <button 
                onClick={() => {
                  if (!acceptedTerms) { 
                     alert("Por favor, leia e aceite os termos de responsabilidade antes de gravar.");
                     return;
                  }
                  startRecording();
                }} 
                className={`w-16 h-16 sm:w-20 sm:h-20 rounded-[1.5rem] sm:rounded-[2rem] flex items-center justify-center text-[#0A1931] transition-all btn-press group bg-[#FFD700] shadow-[0_0_20px_rgba(255,215,0,0.4)] hover:bg-[#FFD700] hover:scale-105 active:scale-95`}
                aria-label={t.caption}
                title="Gravar Áudio"
              >
                <Mic size={32} strokeWidth={2.5} className="group-hover:rotate-12 transition-transform" />
              </button>
              
              {transcriptBuffer.trim().length > 0 && (
                <button 
                  onClick={() => stopRecordingAndProcess()}
                  className="px-6 py-4 bg-[#0A1931] text-white rounded-[1.5rem] text-[12px] font-black uppercase tracking-[0.2em] shadow-lg hover:scale-105 active:scale-95 transition-all"
                >
                  {t.finalizar}
                </button>
              )}
            </div>
            
            <p className={`text-[12px] sm:text-[14px] font-black uppercase text-center tracking-[0.3em] sm:tracking-[0.4em] mb-6 text-[#B8860B]`}>{t.caption}</p>
            
            <div className="bg-black/5 p-4 rounded-xl border border-black/10 max-w-md w-full">
              <label className="flex items-start gap-3 cursor-pointer">
                <input 
                  type="checkbox" 
                  checked={acceptedTerms}
                  onChange={(e) => setAcceptedTerms(e.target.checked)}
                  className="mt-1 w-5 h-5 rounded border-gray-300 text-[#B8860B] focus:ring-[#B8860B]"
                />
                <span className="text-xs text-[#0A1931]/80 leading-relaxed">
                  <strong>Declaração de Responsabilidade:</strong> Confirmo que possuo autorização expressa de todos os participantes para gravar e processar este áudio, assumindo total responsabilidade civil e criminal pelo uso do conteúdo.
                </span>
              </label>
            </div>
          </div>
        )}
        
        {isRecordingMode && (
          <div className="w-full animate-in fade-in zoom-in-95 duration-300">
            <div className="flex flex-col items-center mb-8 sm:mb-14">
              <div className="relative">
                <div className="absolute inset-0 bg-red-500/10 blur-3xl rounded-full scale-150"></div>
                <div className="text-7xl sm:text-9xl font-black font-mono text-red-600 tracking-tighter mb-2 sm:mb-4 relative">
                  {formatTime(timer)}
                </div>
              </div>
              <div className={`flex items-center gap-2 sm:gap-3 px-6 py-2 rounded-full text-white uppercase tracking-[0.3em] text-[12px] sm:text-[14px] font-black shadow-lg transition-all ${isPaused ? 'bg-orange-500 shadow-orange-500/20' : 'bg-red-600 shadow-red-600/20 active:scale-95'}`}>
                <div className={`w-2.5 h-2.5 sm:w-3 sm:h-3 bg-white rounded-full ${isPaused ? '' : 'animate-pulse'} shadow-[0_0_8px_rgba(255,255,255,0.8)]`}></div>
                {isPaused ? 'Pausado' : 'Gravando Reunião'}
              </div>
            </div>
            
            <div className="flex items-center justify-center gap-6 sm:gap-10 mb-10 sm:mb-16">
              <button 
                onClick={() => {
                  if (confirm("Deseja realmente descartar esta gravação e reiniciar o cronômetro?")) {
                    isRecordingActiveRef.current = false;
                    isStoppingRef.current = false;
                    isPausedRef.current = false;
                    wasRecordingSessionRef.current = false;
                    clearTimers();
                    committedTranscriptRef.current = '';
                    sessionTranscriptRef.current = '';
                    transcriptRef.current = '';
                    audioChunksRef.current = [];
                    recordedAudioRef.current = null;
                    setTranscriptBuffer('');
                    setMicError(null);
                    setStatus(VoiceState.IDLE);
                    if (onRecordingStateChange) onRecordingStateChange(false);
                    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
                      try { mediaRecorderRef.current.stop(); } catch {}
                    }
                    mediaRecorderRef.current = null;
                    stopMediaTracksOnly();
                    if (recognitionRef.current) {
                      try {
                        recognitionRef.current.onresult = null;
                        recognitionRef.current.onerror = null;
                        recognitionRef.current.onend = null;
                        recognitionRef.current.abort?.();
                        recognitionRef.current.stop?.();
                      } catch {}
                      recognitionRef.current = null;
                    }
                  }
                }} 
                className="flex flex-col items-center group"
              >
                <div className="w-14 h-14 sm:w-18 sm:h-18 bg-black/5 rounded-2xl sm:rounded-3xl flex items-center justify-center text-[#0A1931]/40 mb-2 sm:mb-3 border-2 border-black/5 group-hover:text-[#0A1931] group-hover:border-black/20 group-hover:bg-black/10 transition-all btn-press">
                  <RefreshCcw size={22} className="sm:w-7 sm:h-7" />
                </div>
                <p className="text-[10px] sm:text-[12px] text-[#0A1931]/40 font-black uppercase tracking-widest">{t.regravar}</p>
              </button>

              <button onClick={togglePause} className="flex flex-col items-center group relative">
                <div className={`w-20 h-20 sm:w-24 sm:h-24 ${isPaused ? 'bg-orange-500 hover:bg-orange-600' : 'bg-black/10 hover:bg-black/20'} rounded-[2rem] sm:rounded-[2.5rem] flex items-center justify-center ${isPaused ? 'text-white' : 'text-[#0A1931]'} mb-3 sm:mb-4 transition-all btn-press shadow-md`}>
                  {isPaused ? <Play size={32} fill="currentColor" className="sm:w-10 sm:h-10 ml-1" /> : <Pause size={32} fill="currentColor" className="sm:w-10 sm:h-10" />}
                </div>
                <p className={`text-[12px] sm:text-[14px] ${isPaused ? 'text-orange-500' : 'text-[#0A1931]/60'} font-black uppercase tracking-[0.2em] relative`}>{isPaused ? 'Continuar' : 'Pausar'}</p>
              </button>

              <button onClick={stopRecordingAndProcess} className="flex flex-col items-center group relative">
                <div className="absolute -inset-4 bg-red-600/20 blur-xl rounded-full animate-pulse"></div>
                <div className="w-24 h-24 sm:w-32 sm:h-32 bg-red-600 rounded-[2.5rem] sm:rounded-[3.5rem] flex items-center justify-center text-white mb-4 sm:mb-5 shadow-[0_15px_35px_rgba(220,38,38,0.4)] group-hover:bg-red-700 group-hover:scale-105 active:scale-90 transition-all btn-press relative">
                  <Square size={36} fill="currentColor" className="sm:w-12 sm:h-12" />
                </div>
                <p className="text-[16px] sm:text-[18px] text-red-600 font-black uppercase tracking-[0.2em] relative">{t.finalizar}</p>
              </button>
            </div>

            <div className="w-full bg-[#0A1931] p-5 sm:p-8 rounded-[2rem] sm:rounded-[2.5rem] border-4 border-[#FFD700]/10 shadow-2xl">
               <div className="flex items-center justify-between gap-3 mb-4 sm:mb-6 border-b border-white/5 pb-4">
                 <div className="flex items-center gap-3">
                   <div className={`w-3 h-3 sm:w-4 sm:h-4 ${micError ? 'bg-orange-500 shadow-[0_0_10px_#f97316]' : 'bg-[#FFD700] shadow-[0_0_10px_#FFD700]'} rounded-full animate-pulse`}></div>
                   <span className="text-[12px] sm:text-[14px] font-black uppercase text-white/40 tracking-[0.2em]">
                     {micError ? "MICROFONE OFFLINE" : t.silenciando}
                   </span>
                 </div>
               </div>
               
               {micError && (
                 <div className="mb-4 p-3.5 bg-orange-500/10 border border-orange-500/20 text-orange-400 rounded-xl text-xs font-semibold leading-relaxed text-center">
                   ⚠️ {micError}
                 </div>
               )}

               <div className="w-full">
                 <textarea
                   value={transcriptBuffer}
                   onChange={(e) => {
                     const val = e.target.value;
                     setTranscriptBuffer(val);
                     transcriptRef.current = val;
                     committedTranscriptRef.current = val;
                     sessionTranscriptRef.current = '';
                   }}
                   placeholder={micError ? "Digite, cole ou edite as notas da reunião aqui diretamente..." : "Escutando conversa... (Você também pode digitar, colar ou editar os pontos capturados aqui diretamente)"}
                   className="w-full h-32 sm:h-40 bg-transparent text-white font-bold italic leading-relaxed text-center opacity-100 tracking-tight resize-none border-none focus:ring-0 focus:outline-none text-[16px] sm:text-[18px] custom-scrollbar focus:placeholder-white/70"
                 />
               </div>
            </div>
          </div>
        )}

        {status === VoiceState.PROCESSING && (
          <div className="flex flex-col items-center py-8 w-full max-w-sm mx-auto" data-testid="minutes-progress-panel">
            <div className="relative mb-5">
               <Loader2 size={52} className="text-[#B8860B] animate-spin" />
               <Sparkles size={18} className="text-[#B8860B] absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2" />
            </div>
            <p className="text-[14px] font-black uppercase text-[#0A1931] tracking-[0.35em] animate-pulse text-center mb-2">{t.redigindo}</p>
            <p className="text-[11px] font-bold text-[#0A1931]/70 text-center mb-4" data-testid="minutes-progress-stage">
              {generationStage} ({Math.min(100, Math.round(generationPercent))}%)
            </p>
            <div className="w-full h-2.5 bg-black/10 rounded-full overflow-hidden mb-5">
              <div
                className="h-full bg-[#B8860B] rounded-full transition-all duration-300 ease-out"
                style={{ width: `${Math.max(8, Math.min(100, generationPercent))}%` }}
              />
            </div>
            <button
              type="button"
              onClick={cancelGeneration}
              className="px-4 py-2 bg-black/5 hover:bg-black/10 text-[#0A1931]/70 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all"
            >
              Cancelar
            </button>
          </div>
        )}

        {status === VoiceState.ERROR && (
          <div className="flex flex-col items-center py-6">
            <XCircle size={48} className="text-red-500 mb-4" />
            <p className="text-[11px] font-black uppercase text-red-600 tracking-widest mb-6">{t.erro}</p>
            <button onClick={startRecording} className="px-8 py-3 bg-[#FFD700] text-black rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-[#FFD700] transition-all">
              {t.tentar}
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 px-2 sm:px-4 pb-4">
        <div className="p-4 sm:p-5 bg-black/5 border-2 border-black/10 rounded-xl sm:rounded-2xl flex items-center gap-3 sm:gap-4">
          <Sparkles size={18} className="text-[#B8860B] sm:w-5 sm:h-5" />
          <div>
            <h4 className="text-[12px] sm:text-[14px] font-black uppercase text-[#0A1931] tracking-widest mb-0.5">{t.sintese}</h4>
          </div>
        </div>
        <div className="p-4 sm:p-5 bg-[#B8860B]/10 border-2 border-[#B8860B]/20 rounded-xl sm:rounded-2xl flex items-center gap-3 sm:gap-4">
          <CheckCircle size={18} className="text-[#B8860B] sm:w-5 sm:h-5" />
          <div>
            <h4 className="text-[12px] sm:text-[14px] font-black uppercase text-[#0A1931] tracking-widest mb-0.5">{t.fidelidade}</h4>
            <p className="text-[10px] sm:text-[11px] font-bold text-[#0A1931]/40 uppercase">High-Res</p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default MeetingManager;
