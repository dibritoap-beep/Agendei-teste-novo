import React, { useMemo } from 'react';
import {
  format,
  startOfWeek,
  endOfWeek,
  eachDayOfInterval,
  isSameDay,
  isToday
} from 'date-fns';
import {
  ChevronLeft,
  Clock,
  Bell,
  Info,
  Plus,
  MapPin,
  Tag,
  Share2,
  Edit2,
  Trash2
} from 'lucide-react';
import { Appointment } from '../types';
import { NationalHoliday } from '../utils/holidays';
import { getAppointmentStatusInfo } from '../utils/appointmentStatus';

interface DayCardsFullscreenModalProps {
  selectedDate: Date;
  appointments: Appointment[];
  allAppointments: Appointment[];
  selectedDayHoliday: NationalHoliday | null;
  selectedLanguage: { id: string; label: string; name: string; locale: any };
  recordingTimer: { id: string; time: number; isRecording: boolean } | null;
  now?: Date;
  onClose: () => void;
  onSelectDate: (date: Date) => void;
  onOpenAppointment: (app: Appointment) => void;
  onShareAppointment: (e: React.MouseEvent, app: Appointment) => void;
  onEditAppointment: (e: React.MouseEvent, app: Appointment) => void;
  onDeleteAppointment: (e: React.MouseEvent, id: string) => void;
  onCreateNew: () => void;
}

export const DayCardsFullscreenModal: React.FC<DayCardsFullscreenModalProps> = ({
  selectedDate,
  appointments,
  allAppointments,
  selectedDayHoliday,
  selectedLanguage,
  recordingTimer,
  now,
  onClose,
  onSelectDate,
  onOpenAppointment,
  onShareAppointment,
  onEditAppointment,
  onDeleteAppointment,
  onCreateNew
}) => {
  const locale = selectedLanguage.locale;

  const weekDays = useMemo(() => {
    const start = startOfWeek(selectedDate, { locale });
    const end = endOfWeek(selectedDate, { locale });
    return eachDayOfInterval({ start, end });
  }, [selectedDate, locale]);

  const weekDayLabels = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB'];

  const timeRangeLabel = useMemo(() => {
    if (appointments.length === 0) return null;
    const sorted = [...appointments].sort((a, b) => a.time.localeCompare(b.time));
    const first = sorted[0].time;
    const last = sorted[sorted.length - 1].time;
    return first === last ? first : `${first} - ${last}`;
  }, [appointments]);

  const uniqueLocationsLabel = useMemo(() => {
    const locs = Array.from(
      new Set(
        appointments
          .map((a) => (a.location || '').trim())
          .filter((l) => l.length > 0)
      )
    );
    if (locs.length === 0) return null;
    if (locs.length === 1) return locs[0];
    return `${locs[0]} +${locs.length - 1}`;
  }, [appointments]);

  return (
    <div
      className="fixed inset-0 z-[410] bg-[#0A1931] flex flex-col w-full h-[100dvh] overflow-hidden animate-in fade-in duration-200"
      data-testid="day-fullscreen-view"
    >
      {/* Cabeçalho compacto do dia selecionado */}
      <header className="px-3 sm:px-5 pt-3 pb-2 border-b border-[#233559] bg-[#0A1931] flex-shrink-0">
        <div className="max-w-2xl mx-auto w-full flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onClose}
              aria-label="Voltar ao calendário"
              title="Voltar ao calendário"
              className="h-9 px-2.5 bg-[#1A2B4C] border border-[#233559] hover:border-[#FDD835] rounded-full flex items-center justify-center gap-1 text-white transition-all flex-shrink-0 active:scale-95 shadow-sm"
            >
              <ChevronLeft size={16} className="text-[#FDD835]" />
              <span className="text-[10px] font-black uppercase tracking-wider">Voltar</span>
            </button>

            <div className="min-w-0">
              <p className="text-[9.5px] font-black uppercase tracking-widest text-[#FDD835] leading-none">
                {format(selectedDate, 'EEEE', { locale })}
              </p>
              <h2 className="text-[16px] sm:text-xl font-black text-white leading-tight mt-0.5 break-words">
                {format(selectedDate, "dd 'de' MMMM", { locale })}
              </h2>
              <p className="text-[10px] font-bold text-slate-300 leading-none mt-0.5">
                {format(selectedDate, 'yyyy')} • {appointments.length}{' '}
                {appointments.length === 1 ? 'compromisso' : 'compromissos'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCreateNew}
            className="px-3 py-1.5 bg-[#FDD835] text-black rounded-full text-[10px] font-black uppercase tracking-wider flex items-center gap-1 shadow-md hover:brightness-110 active:scale-95 transition-all flex-shrink-0"
          >
            <Plus size={13} strokeWidth={3} />
            <span>Novo</span>
          </button>
        </div>

        {/* Faixa semanal compacta */}
        <div className="max-w-2xl mx-auto w-full grid grid-cols-7 gap-1 mt-2 bg-[#112240] p-1 rounded-xl border border-[#233559]">
          {weekDays.map((day, idx) => {
            const isSelected = isSameDay(day, selectedDate);
            const isDayToday = isToday(day);
            const dayStr = format(day, 'yyyy-MM-dd');
            const hasApps = allAppointments.some(
              (a) => a.date === dayStr && !a.id.startsWith('feriado_') && a.category !== 'Feriado'
            );
            return (
              <button
                key={dayStr}
                type="button"
                onClick={() => onSelectDate(day)}
                className={`py-1 rounded-lg flex flex-col items-center justify-center transition-all relative ${
                  isSelected
                    ? 'bg-[#FDD835] text-black shadow-md'
                    : isDayToday
                      ? 'bg-[#1A2B4C] text-white border border-[#FDD835]/50'
                      : 'text-white hover:bg-[#1A2B4C]'
                }`}
              >
                <span
                  className={`text-[8.5px] font-black uppercase leading-none ${
                    isSelected ? 'text-black' : 'text-slate-300'
                  }`}
                >
                  {weekDayLabels[idx]}
                </span>
                <span
                  className={`text-[12px] font-black leading-tight mt-0.5 ${
                    isSelected ? 'text-black' : 'text-white'
                  }`}
                >
                  {format(day, 'd')}
                </span>
                {hasApps && !isSelected && (
                  <span className="w-1 h-1 rounded-full bg-[#FDD835] mt-0.5" />
                )}
              </button>
            );
          })}
        </div>

        {/* Resumo compacto do período e feriado */}
        {(timeRangeLabel || uniqueLocationsLabel || selectedDayHoliday) && (
          <div className="max-w-2xl mx-auto w-full flex items-center flex-wrap gap-1.5 mt-2">
            {timeRangeLabel && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#112240] border border-[#233559] text-[10px] font-bold text-white">
                <Clock size={11} className="text-[#FDD835]" />
                {timeRangeLabel}
              </span>
            )}
            {uniqueLocationsLabel && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#112240] border border-[#233559] text-[10px] font-bold text-slate-200">
                <MapPin size={11} className="text-[#FDD835]" />
                {uniqueLocationsLabel}
              </span>
            )}
            {selectedDayHoliday && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-[9.5px] font-bold text-emerald-300 uppercase">
                🇧🇷 {selectedDayHoliday.name}
              </span>
            )}
          </div>
        )}
      </header>

      {/* Área rolável com cartões colantes (amarelo clarinho) em grade 2x2 — 6 visíveis na tela e restante rola */}
      <main className="flex-1 overflow-y-auto px-3 sm:px-5 pt-2.5 pb-6 custom-scrollbar">
        <div className="max-w-2xl mx-auto w-full">
          {appointments.length === 0 ? (
            <div className="py-12 px-4 bg-[#FEF9C3] rounded-2xl border border-yellow-300 text-center space-y-3 mt-3 shadow-lg">
              <p className="text-xs font-black text-black uppercase tracking-wider">
                Nenhum compromisso marcado para este dia.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="px-5 py-2 bg-[#FDD835] text-black rounded-xl text-xs font-black uppercase tracking-wider shadow-md"
              >
                Voltar ao Calendário
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3 items-stretch" data-testid="day-cards-grid">
              {appointments.map((app) => {
                const statusInfo = getAppointmentStatusInfo(app, recordingTimer, now);

                return (
                  <div
                    key={app.id}
                    role="button"
                    tabIndex={0}
                    data-testid={`day-card-${app.id}`}
                    onClick={() => onOpenAppointment(app)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onOpenAppointment(app);
                      }
                    }}
                    className="group rounded-2xl p-2.5 sm:p-3 transition-all cursor-pointer border border-yellow-300 border-l-4 border-l-[#FDD835] shadow-md flex flex-col justify-between gap-1.5 text-left active:scale-[0.98] bg-[#FEF9C3] hover:bg-[#FEF08A]"
                  >
                    <div className="space-y-1">
                      {/* Status + alertas */}
                      <div className="flex items-start justify-between gap-1">
                        {statusInfo.key === 'recording' ? (
                          <span className="text-[8px] font-black text-red-700 uppercase bg-red-600/15 border border-red-600/35 px-1.5 py-0.5 rounded tracking-wide leading-tight animate-pulse">
                            {statusInfo.label}
                          </span>
                        ) : statusInfo.key === 'past_documented' || statusInfo.key === 'future_documented' ? (
                          <span className="text-[8px] font-black text-black uppercase bg-[#FACC15] border border-amber-600/60 px-1.5 py-0.5 rounded tracking-wide leading-tight">
                            {statusInfo.label}
                          </span>
                        ) : statusInfo.key === 'past_closed' ? (
                          <span className="text-[8px] font-black text-white uppercase bg-red-600 border border-red-700 px-1.5 py-0.5 rounded tracking-wide leading-tight">
                            {statusInfo.label}
                          </span>
                        ) : (
                          <span className="text-[8px] font-black text-white uppercase bg-emerald-600 border border-emerald-700 px-1.5 py-0.5 rounded tracking-wide leading-tight">
                            {statusInfo.label}
                          </span>
                        )}

                        <div className="flex items-center gap-1 flex-shrink-0">
                          {app.potentialConflict && (
                            <span title="Conflito de horário" className="text-[#EF5350]">
                              <Info size={11} />
                            </span>
                          )}
                          {app.reminders && app.reminders.length > 0 && (
                            <span title="Lembretes ativados" className="text-[#B8860B]">
                              <Bell size={11} />
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Título real */}
                      <h3 className="text-[12.5px] sm:text-[13px] font-black text-black uppercase tracking-tight leading-tight break-words whitespace-normal">
                        {app.title}
                      </h3>

                      {/* Assunto real */}
                      <p className="text-[10.5px] font-semibold text-slate-800 leading-snug break-words whitespace-normal">
                        {typeof app.description === 'string' && app.description.trim()
                          ? app.description
                          : app.description != null && String(app.description).trim()
                            ? String(app.description)
                            : 'Sem assunto informado'}
                      </p>

                      {/* Horário e Local */}
                      <div className="space-y-0.5 pt-0.5">
                        <div className="flex items-center gap-1">
                          <Clock size={10.5} className="text-black flex-shrink-0" />
                          <span className="text-[10.5px] font-black text-black leading-tight break-words whitespace-normal">
                            {app.time} ({app.duration} min)
                          </span>
                        </div>
                        <div className="flex items-start gap-1">
                          <MapPin size={10.5} className="text-slate-700 flex-shrink-0 mt-0.5" />
                          <span className="text-[10px] font-bold text-slate-800 uppercase leading-tight break-words whitespace-normal">
                            {app.location || 'Não definido'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Categoria + ações (compartilhar, editar e excluir com confirmação) */}
                    <div className="pt-1.5 mt-0.5 border-t border-yellow-300/80 flex items-center justify-between gap-1 flex-wrap">
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-black/10 text-[#B8860B] text-[9px] font-black uppercase leading-tight break-words whitespace-normal min-w-0">
                        <Tag size={9} className="flex-shrink-0" />
                        <span>{app.category || 'Geral'}</span>
                      </span>
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <button
                          type="button"
                          onClick={(e) => onShareAppointment(e, app)}
                          title="Compartilhar"
                          aria-label="Compartilhar compromisso"
                          data-testid={`day-card-share-${app.id}`}
                          className="p-1.5 rounded-md bg-black/10 hover:bg-black/20 text-black transition-all active:scale-95"
                        >
                          <Share2 size={11.5} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => onEditAppointment(e, app)}
                          title="Editar"
                          aria-label="Editar compromisso"
                          data-testid={`day-card-edit-${app.id}`}
                          className="p-1.5 rounded-md bg-black/10 hover:bg-black/20 text-black transition-all active:scale-95"
                        >
                          <Edit2 size={11.5} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => onDeleteAppointment(e, app.id)}
                          title="Excluir"
                          aria-label="Excluir compromisso"
                          data-testid={`day-card-delete-${app.id}`}
                          className="p-1.5 rounded-md bg-red-600/15 hover:bg-red-600/25 text-[#EF5350] transition-all active:scale-95"
                        >
                          <Trash2 size={11.5} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
