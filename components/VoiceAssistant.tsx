
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { VoiceState, Appointment } from '../src/types';
import { Mic, MicOff, Loader2, CheckCircle2 } from 'lucide-react';
import { format } from 'date-fns';
import {
  parseVoiceAppointment,
  ParsedVoiceAppointment,
} from '../src/utils/voiceAppointmentParser';

interface VoiceAssistantProps {
  onAddAppointment: (app: Omit<Appointment, 'id'>) => void;
  onFillForm?: (app: Partial<Omit<Appointment, 'id'>>) => void;
  onLiveUpdate?: (app: Partial<Omit<Appointment, 'id'>>) => void;
  appointments: Appointment[];
  currentSelectedDate: Date;
  selectedLanguage: { id: string; label: string; name: string; locale: any };
  isInsideModal?: boolean;
  isDesktopStandalone?: boolean;
}

const VoiceAssistant: React.FC<VoiceAssistantProps> = ({
  onAddAppointment,
  onFillForm,
  onLiveUpdate,
  currentSelectedDate,
  selectedLanguage,
  isInsideModal,
  isDesktopStandalone,
}) => {
  const [voiceState, setVoiceState] = useState<VoiceState>(VoiceState.IDLE);
  const [transcription, setTranscription] = useState<string>('');
  const [livePreview, setLivePreview] = useState<ParsedVoiceAppointment | null>(null);
  const [lastActionStatus, setLastActionStatus] = useState<'success' | 'error' | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [history, setHistory] = useState<any[]>([]);

  const recognitionRef = useRef<any>(null);
  const restartTimerRef = useRef<any>(null);
  const finalizeTimerRef = useRef<any>(null);

  const voiceStateRef = useRef<VoiceState>(VoiceState.IDLE);
  const isManualStopRef = useRef<boolean>(false);
  const isUnmountedRef = useRef<boolean>(false);
  const hasSubmittedRef = useRef<boolean>(false);
  const fatalErrorRef = useRef<boolean>(false);

  const committedTranscriptRef = useRef<string>('');
  const sessionTranscriptRef = useRef<string>('');
  const fullTranscriptRef = useRef<string>('');
  const onLiveUpdateRef = useRef(onLiveUpdate);

  useEffect(() => {
    onLiveUpdateRef.current = onLiveUpdate;
  }, [onLiveUpdate]);

  const updateVoiceState = useCallback((next: VoiceState) => {
    voiceStateRef.current = next;
    setVoiceState(next);
  }, []);

  const clearTimers = useCallback(() => {
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    if (finalizeTimerRef.current) {
      clearTimeout(finalizeTimerRef.current);
      finalizeTimerRef.current = null;
    }
  }, []);

  const resetAssistant = useCallback(() => {
    clearTimers();
    isManualStopRef.current = true;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore stop errors
      }
      recognitionRef.current = null;
    }
    committedTranscriptRef.current = '';
    sessionTranscriptRef.current = '';
    fullTranscriptRef.current = '';
    setLivePreview(null);
    updateVoiceState(VoiceState.IDLE);
    setIsProcessing(false);
  }, [clearTimers, updateVoiceState]);

  useEffect(() => {
    isUnmountedRef.current = false;
    return () => {
      isUnmountedRef.current = true;
      clearTimers();
      isManualStopRef.current = true;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort?.();
          recognitionRef.current.stop?.();
        } catch {
          // ignore cleanup errors
        }
        recognitionRef.current = null;
      }
    };
  }, [clearTimers]);

  const buildLocalPayload = (text: string): Omit<Appointment, 'id'> => {
    const parsed = parseVoiceAppointment(text, currentSelectedDate);
    return {
      title: parsed.title,
      date: parsed.date,
      time: parsed.time,
      duration: parsed.duration,
      description: parsed.description,
      location: parsed.location,
      category: parsed.category,
      potentialConflict: false,
      reminders: [1440, 120, 60],
      callAlert: false,
    };
  };

  const applyFinalAppointment = (payload: Omit<Appointment, 'id'>, successText: string) => {
    if (onFillForm) {
      onFillForm(payload);
    } else {
      onAddAppointment(payload);
    }
    setTranscription(successText);
    setLastActionStatus('success');
    setTimeout(() => {
      if (isUnmountedRef.current) return;
      setLastActionStatus(null);
      resetAssistant();
    }, 2200);
  };

  const processCommand = async (text: string) => {
    setIsProcessing(true);
    updateVoiceState(VoiceState.PROCESSING);

    const localFallbackPayload = buildLocalPayload(text);

    if (!navigator.onLine) {
      console.log("Offline. Usando fallback de inteligência local.");
      applyFinalAppointment(
        localFallbackPayload,
        onFillForm ? "Offline. Preenchido via inteligência local!" : "Offline. Agendado via inteligência local!"
      );
      return;
    }

    try {
      const response = await fetch('/api/voice-assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          history,
          selectedDate: currentSelectedDate ? currentSelectedDate.toISOString() : undefined,
        }),
      });

      if (!response.ok) throw new Error("Erro ao processar comando de voz");

      const data = await response.json();

      if (data.fallback) {
        throw new Error("Local fallback triggered by server");
      }

      setHistory((prev) => [
        ...prev,
        { role: 'user', parts: [{ text }] },
        { role: 'model', parts: [{ text: data.text || "Comando recebido." }] },
      ]);

      if (data.toolCalls && data.toolCalls.length > 0) {
        for (const call of data.toolCalls) {
          if (call.name === 'create_appointment') {
            const args = call.args || {};

            let dateStr = localFallbackPayload.date;
            let timeStr = localFallbackPayload.time;

            if (args.data_inicio) {
              let startDate = new Date();
              if (String(args.data_inicio).match(/^\d{2}\/\d{2}\/\d{4}/)) {
                const parts = String(args.data_inicio).split(/[\/\sT:]+/);
                if (parts.length >= 3) {
                  const d = parseInt(parts[0], 10);
                  const m = parseInt(parts[1], 10) - 1;
                  const y = parseInt(parts[2], 10);
                  const h = parts.length > 3 ? parseInt(parts[3], 10) : 9;
                  const min = parts.length > 4 ? parseInt(parts[4], 10) : 0;
                  startDate = new Date(y, m, d, h, min);
                }
              } else if (String(args.data_inicio).match(/^\d{4}-\d{2}-\d{2}$/)) {
                startDate = new Date(args.data_inicio + 'T12:00:00');
              } else {
                startDate = new Date(args.data_inicio);
              }
              if (!isNaN(startDate.getTime())) {
                dateStr = format(startDate, 'yyyy-MM-dd');
                timeStr = format(startDate, 'HH:mm');
              }
            }

            const rawLoc = String(args.local || '').trim();
            const cleanAiLocation = /^(não informado|nao informado|não definido|nao definido|n\/a)$/i.test(rawLoc)
              ? ''
              : rawLoc;

            const aiCategoryRaw = String(args.categoria || '').trim();
            const normalizedAiCategory = /reuni/i.test(aiCategoryRaw)
              ? 'Reunião'
              : /visit/i.test(aiCategoryRaw)
                ? 'Visita'
                : /agend/i.test(aiCategoryRaw)
                  ? 'Agenda'
                  : localFallbackPayload.category;

            const mergedPayload: Omit<Appointment, 'id'> = {
              title: String(args.titulo || '').trim() || localFallbackPayload.title,
              date: dateStr,
              time: timeStr,
              duration: Number(args.duration) > 0 ? Number(args.duration) : localFallbackPayload.duration,
              description: String(args.descricao || '').trim() || localFallbackPayload.description,
              location: cleanAiLocation || localFallbackPayload.location,
              category: normalizedAiCategory,
              potentialConflict: false,
              reminders: [1440, 120, 60],
              callAlert: !!args.me_ligar_antes,
            };

            onLiveUpdateRef.current?.(mergedPayload);
            applyFinalAppointment(
              mergedPayload,
              onFillForm ? 'Preenchido com Sucesso!' : 'Agendado com Sucesso!'
            );
            return;
          }
        }
      }

      // Mesmo sem toolCalls, aplica a interpretação estruturada do compromisso falado
      onLiveUpdateRef.current?.(localFallbackPayload);
      applyFinalAppointment(
        localFallbackPayload,
        onFillForm ? 'Preenchido via assistente local!' : 'Agendado via assistente local!'
      );
    } catch (error) {
      console.warn("Erro no Assistente (usando fallback de inteligência local):", error);
      onLiveUpdateRef.current?.(localFallbackPayload);
      applyFinalAppointment(
        localFallbackPayload,
        onFillForm ? 'Preenchido via inteligência local!' : 'Agendado via inteligência local!'
      );
    }
  };

  const finalizeManualStop = useCallback(() => {
    clearTimers();
    if (isUnmountedRef.current || hasSubmittedRef.current) return;
    hasSubmittedRef.current = true;
    recognitionRef.current = null;

    const finalText = fullTranscriptRef.current.trim();
    if (finalText) {
      processCommand(finalText);
    } else {
      committedTranscriptRef.current = '';
      sessionTranscriptRef.current = '';
      fullTranscriptRef.current = '';
      setLivePreview(null);
      setTranscription('');
      setIsProcessing(false);
      updateVoiceState(VoiceState.IDLE);
    }
  }, [clearTimers, updateVoiceState]);

  const stopAssistant = useCallback(() => {
    if (voiceStateRef.current !== VoiceState.LISTENING) {
      resetAssistant();
      return;
    }

    clearTimers();
    isManualStopRef.current = true;
    hasSubmittedRef.current = false;

    const activeRec = recognitionRef.current;
    if (activeRec) {
      try {
        activeRec.stop();
      } catch {
        finalizeManualStop();
        return;
      }
      finalizeTimerRef.current = setTimeout(() => {
        finalizeManualStop();
      }, 250);
    } else {
      finalizeManualStop();
    }
  }, [clearTimers, finalizeManualStop, resetAssistant]);

  const createAndStartRecognition = useCallback(() => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition || isUnmountedRef.current || isManualStopRef.current || fatalErrorRef.current) {
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = selectedLanguage.locale?.code || 'pt-BR';
    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onresult = (event: any) => {
      if (isUnmountedRef.current) return;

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

      fullTranscriptRef.current = fullText;
      setTranscription(fullText);

      if (fullText) {
        const liveParsed = parseVoiceAppointment(fullText, currentSelectedDate);
        setLivePreview(liveParsed);
        onLiveUpdateRef.current?.({
          title: liveParsed.title,
          category: liveParsed.category,
          date: liveParsed.date,
          time: liveParsed.hasExplicitTime ? liveParsed.time : undefined,
          duration: liveParsed.duration,
          location: liveParsed.location,
          description: liveParsed.description,
        });
      }
    };

    recognition.onerror = (event: any) => {
      if (isUnmountedRef.current) return;
      const err = event?.error;

      if (err === 'no-speech' || err === 'aborted') {
        return;
      }

      console.error("Erro Recognition:", err);
      if (err === 'not-allowed' || err === 'service-not-allowed' || err === 'audio-capture' || err === 'network') {
        fatalErrorRef.current = true;
        isManualStopRef.current = true;
        clearTimers();
        recognitionRef.current = null;
        setTranscription(
          err === 'network'
            ? 'Sem conexão para reconhecimento de voz.'
            : 'Permissão de microfone negada ou indisponível.'
        );
        updateVoiceState(VoiceState.ERROR);
      }
    };

    recognition.onend = () => {
      if (isUnmountedRef.current) return;

      if (sessionTranscriptRef.current) {
        committedTranscriptRef.current = [committedTranscriptRef.current, sessionTranscriptRef.current]
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        sessionTranscriptRef.current = '';
        fullTranscriptRef.current = committedTranscriptRef.current;
      }

      if (isManualStopRef.current) {
        if (!fatalErrorRef.current) {
          finalizeManualStop();
        }
        return;
      }

      if (voiceStateRef.current === VoiceState.LISTENING && !fatalErrorRef.current) {
        restartTimerRef.current = setTimeout(() => {
          if (!isUnmountedRef.current && !isManualStopRef.current && voiceStateRef.current === VoiceState.LISTENING) {
            createAndStartRecognition();
          }
        }, 120);
      }
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch (err) {
      console.error("Erro ao iniciar SpeechRecognition:", err);
    }
  }, [clearTimers, currentSelectedDate, finalizeManualStop, selectedLanguage.locale?.code, updateVoiceState]);

  const startAssistant = () => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

    if (!SpeechRecognition) {
      alert("Seu navegador não suporta reconhecimento de voz.");
      return;
    }

    clearTimers();
    isManualStopRef.current = false;
    hasSubmittedRef.current = false;
    fatalErrorRef.current = false;
    committedTranscriptRef.current = '';
    sessionTranscriptRef.current = '';
    fullTranscriptRef.current = '';

    setLivePreview(null);
    setLastActionStatus(null);
    setIsProcessing(false);
    updateVoiceState(VoiceState.LISTENING);
    setTranscription('');

    createAndStartRecognition();
  };

  const isListening = voiceState === VoiceState.LISTENING;

  return (
    <div className={`${isInsideModal ? 'relative mt-4 mb-8' : isDesktopStandalone ? 'relative mx-auto mt-4 mb-2 z-[40]' : 'fixed bottom-6 sm:bottom-10 left-1/2 -translate-x-1/2 z-[400]'} flex flex-col items-center gap-3 sm:gap-5 w-full max-w-xs px-4 sm:px-6`}>
      
      {lastActionStatus === 'success' && (
        <div className="px-4 sm:px-6 py-2 sm:py-3 rounded-full bg-[#0F52BA] text-[var(--text-main)] shadow-2xl flex items-center gap-2 sm:gap-3 animate-in slide-in-from-bottom-3">
          <CheckCircle2 size={16} className="sm:w-[18px] sm:h-[18px]" />
          <span className="text-[9px] sm:text-[10px] font-semibold uppercase tracking-wide">
            {onFillForm ? 'Preenchido com Sucesso!' : 'Agendado com Sucesso!'}
          </span>
        </div>
      )}

      {voiceState !== VoiceState.IDLE && (
        <div className="glass-panel p-4 sm:p-5 rounded-[2rem] w-full animate-in zoom-in duration-300 shadow-2xl border-2 border-[#FFD700] space-y-2.5">
          <div className="flex items-center gap-2 sm:gap-3">
            <div className={`w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-full animate-pulse ${voiceState === VoiceState.PROCESSING ? 'bg-blue-400' : voiceState === VoiceState.ERROR ? 'bg-red-500' : 'bg-[#D4AF37]'}`}></div>
            <span className="text-[8px] sm:text-[9px] font-semibold text-[var(--text-main)] uppercase tracking-wide sm:tracking-[0.2em]">
              {voiceState === VoiceState.PROCESSING
                ? 'IA Processando...'
                : voiceState === VoiceState.ERROR
                  ? 'Erro no microfone'
                  : 'Ouvindo — toque abaixo para encerrar'}
            </span>
          </div>
          <p className="text-[var(--text-main)] text-[11px] sm:text-[12px] font-semibold italic opacity-100 leading-snug max-h-20 overflow-y-auto break-words">
            {isProcessing
              ? "Finalizando agendamento..."
              : (transcription || "Diga o compromisso (reunião, visita ou agenda), horário, local e assuntos.")}
          </p>

          {livePreview && voiceState !== VoiceState.ERROR && (
            <div
              data-testid="voice-live-card-preview"
              className="pt-2 border-t border-white/15 grid grid-cols-1 gap-1.5 text-[10px]"
            >
              <div className="flex items-start gap-1.5">
                <span className="font-black uppercase text-[#FDD835] whitespace-nowrap">Compromisso:</span>
                <span className="font-bold text-white break-words">
                  {livePreview.category} — {livePreview.title}
                </span>
              </div>
              <div className="flex items-start gap-1.5">
                <span className="font-black uppercase text-[#FDD835] whitespace-nowrap">Horário:</span>
                <span className="font-bold text-white">
                  {livePreview.hasExplicitTime ? livePreview.time : 'Aguardando horário...'}
                </span>
              </div>
              <div className="flex items-start gap-1.5">
                <span className="font-black uppercase text-[#FDD835] whitespace-nowrap">Local:</span>
                <span className="font-bold text-white break-words">
                  {livePreview.location || 'Aguardando local...'}
                </span>
              </div>
              <div className="flex items-start gap-1.5">
                <span className="font-black uppercase text-[#FDD835] whitespace-nowrap">Assuntos:</span>
                <span className="font-bold text-white break-words">
                  {livePreview.description || 'Aguardando assuntos...'}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      <button 
        type="button"
        onClick={isListening ? stopAssistant : startAssistant} 
        disabled={isProcessing}
        aria-label={isListening ? 'Encerrar gravação' : 'Iniciar gravação por fala'}
        title={isListening ? 'Encerrar gravação e agendar' : 'Iniciar gravação por fala'}
        className={`w-16 h-16 sm:w-20 sm:h-20 rounded-[1.8rem] sm:rounded-[2.2rem] flex items-center justify-center transition-all duration-500 shadow-2xl border-4 border-[#FFD700] btn-press voice-pulse
        ${!isListening && !isProcessing ? 'bg-[#FFD700] text-black' : (isProcessing ? 'bg-blue-600 text-[var(--text-main)]' : 'bg-red-500 text-[var(--text-main)]')} ${isProcessing ? 'animate-pulse' : ''}`}>
        {voiceState === VoiceState.CONNECTING || isProcessing ? <Loader2 size={28} className="animate-spin sm:w-8 sm:h-8" /> : 
         !isListening ? <Mic size={28} strokeWidth={2.5} className="sm:w-8 sm:h-8" /> : <MicOff size={28} strokeWidth={2.5} className="sm:w-8 sm:h-8" />}
      </button>
      {isListening && !isProcessing && (
        <span className="text-[10px] font-black uppercase tracking-wider text-[#EF5350]">
          Toque para encerrar
        </span>
      )}
    </div>
  );
};

export default VoiceAssistant;
