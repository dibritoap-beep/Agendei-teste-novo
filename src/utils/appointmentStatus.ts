import { Appointment } from '../types';

export type AppointmentStatusKey =
  | 'recording'
  | 'past_documented'
  | 'past_closed'
  | 'future_documented'
  | 'future_scheduled';

export interface AppointmentStatusInfo {
  key: AppointmentStatusKey;
  label: string;
  isPast: boolean;
  isReport: boolean;
  isRecording: boolean;
}

export function getAppointmentEndMs(
  app: Pick<Appointment, 'date' | 'time' | 'duration'> | null | undefined
): number | null {
  if (!app || typeof app.date !== 'string') return null;
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(app.date.trim());
  if (!dateMatch) return null;

  const year = parseInt(dateMatch[1], 10);
  const month = parseInt(dateMatch[2], 10) - 1;
  const day = parseInt(dateMatch[3], 10);

  let hour = 0;
  let minute = 0;
  if (typeof app.time === 'string') {
    const timeMatch = /^(\d{1,2}):(\d{2})/.exec(app.time.trim());
    if (timeMatch) {
      hour = parseInt(timeMatch[1], 10);
      minute = parseInt(timeMatch[2], 10);
    }
  }

  const startMs = new Date(year, month, day, hour, minute, 0, 0).getTime();
  if (Number.isNaN(startMs)) return null;

  const durationMin = Math.max(0, Number(app.duration) || 0);
  return startMs + durationMin * 60000;
}

export function isAppointmentPast(
  app: Pick<Appointment, 'date' | 'time' | 'duration'>,
  now: Date = new Date()
): boolean {
  const endMs = getAppointmentEndMs(app);
  if (endMs === null) return false;
  const nowMs = now instanceof Date && !Number.isNaN(now.getTime()) ? now.getTime() : Date.now();
  return nowMs >= endMs;
}

export function getAppointmentStatusInfo(
  app: Pick<Appointment, 'id' | 'date' | 'time' | 'duration' | 'hasReport' | 'isEnded'>,
  recordingTimer?: { id: string; time: number; isRecording: boolean } | null,
  now: Date = new Date()
): AppointmentStatusInfo {
  const isReport = !!app?.hasReport;
  const isRecording = !!(app?.id && recordingTimer?.id === app.id && recordingTimer.isRecording);
  const isPast = Boolean(app?.isEnded) || isAppointmentPast(app, now);

  if (isRecording) {
    return {
      key: 'recording',
      label: 'GRAVANDO',
      isPast,
      isReport,
      isRecording: true,
    };
  }

  if (isPast) {
    if (isReport) {
      return {
        key: 'past_documented',
        label: 'ENCERRADO E DOCUMENTADO',
        isPast: true,
        isReport: true,
        isRecording: false,
      };
    }
    return {
      key: 'past_closed',
      label: 'ENCERRADO',
      isPast: true,
      isReport: false,
      isRecording: false,
    };
  }

  if (isReport) {
    return {
      key: 'future_documented',
      label: 'DOCUMENTADO',
      isPast: false,
      isReport: true,
      isRecording: false,
    };
  }

  return {
    key: 'future_scheduled',
    label: 'AGENDADO',
    isPast: false,
    isReport: false,
    isRecording: false,
  };
}
