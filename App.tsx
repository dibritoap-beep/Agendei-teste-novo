import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Appointment, MeetingReport } from './src/types';
import CalendarView from './components/CalendarView';
import VoiceAssistant from './components/VoiceAssistant';
import MeetingManager from './components/MeetingManager';
import AdBanner from './components/AdBanner';
import { format, isToday } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { jsPDF } from 'jspdf';
import Markdown from 'react-markdown';
import { db } from './src/lib/firebase';
import { updateDoc, deleteDoc, doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { 
  NotebookPen, Sparkles, Clock, X, Plus, ChevronRight, ChevronLeft, Check, Edit2, Trash2, LayoutGrid, Share2, Download, Bell, Home, Calendar as CalendarIcon, Settings, PhoneCall, Monitor, Info, RefreshCw, Palette, FileText, LifeBuoy, KeyRound, MessageCircle
} from 'lucide-react';
import { getHolidayForDate, syncHolidaysWithAppointments } from './src/utils/holidays';
import { 
  registerPushNotifications, 
  syncPushSchedule,
  sendTestPushNotification,
  parseAppointmentTimestamp,
  formatNormalizedTime,
  ensureServerPushSubscription,
  getNotificationPermissionState,
  requestNotificationsOnFirstOpen,
  requestNotificationsOnInstall,
  type NotificationPermissionState
} from './src/utils/pushNotifications';
import { ThemeId, getSavedTheme, applyTheme } from './src/utils/theme';
import { ThemeSelector } from './src/components/ThemeSelector';
import { RarbCodingLogo } from './src/components/RarbCodingLogo';
import {
  getOrCreateDeviceId,
  getLicenseCache,
  hasPendingPresentation,
  presentAppToBase,
  openSupportWhatsApp,
} from './src/utils/rarbConnect';
import { DayCardsFullscreenModal } from './src/components/DayCardsFullscreenModal';
import { getAppointmentEndMs, getAppointmentStatusInfo } from './src/utils/appointmentStatus';
import { formatMeetingMinutes } from './src/utils/minutesFormat';
import { requestMicrophoneOnFirstOpen, requestMicrophoneOnInstall } from './src/utils/microphonePermission';

const DEFAULT_REMINDERS: number[] = [1440, 120, 60];

const LANGUAGES = [
  { id: 'pt', label: 'BR', flag: '🇧🇷', name: 'Português', locale: ptBR },
];

const App: React.FC = () => {
  const [appointments, setAppointments] = useState<Appointment[]>(() => {
    try {
      const saved = localStorage.getItem('agendavoz_appointments');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const loaded = parsed
            .filter((app: any) => app && typeof app === 'object')
            .map((app: Appointment, idx: number) => ({
              ...app,
              id: typeof app.id === 'string' && app.id ? app.id : `legacy_${idx}`,
              title: typeof app.title === 'string' ? app.title : String(app.title ?? ''),
              date: typeof app.date === 'string' ? app.date : String(app.date ?? ''),
              time: typeof app.time === 'string' ? app.time : String(app.time ?? '00:00'),
              duration: Number.isFinite(Number(app.duration)) ? Number(app.duration) : 30,
              description: typeof app.description === 'string' ? app.description : (app.description != null ? String(app.description) : ''),
              location: typeof app.location === 'string' ? app.location : (app.location != null ? String(app.location) : ''),
              category: typeof app.category === 'string' ? app.category : 'Geral',
              reminders: Array.isArray(app.reminders)
                ? app.reminders.filter(r => [1440, 120, 60].includes(r))
                : [...DEFAULT_REMINDERS]
            }));
          return syncHolidaysWithAppointments(loaded);
        }
      }
    } catch (e) {
      console.error('Error parsing appointments from localStorage:', e);
    }
    return syncHolidaysWithAppointments([]);
  });

  const [activeReminder, setActiveReminder] = useState<{title: string, timeStr: string} | null>(null);

  const [reports, setReports] = useState<MeetingReport[]>(() => {
    try {
        const saved = localStorage.getItem('agendavoz_reports');
        if (saved) {
             const parsed = JSON.parse(saved);
             if (Array.isArray(parsed)) return parsed;
        }
    } catch (e) {
        console.error('Error parsing reports from localStorage', e);
    }
    return [];
  });

  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [selectedReport, setSelectedReport] = useState<MeetingReport | null>(null);
  const [activeAppointmentId, setActiveAppointmentId] = useState<string | null>(null);
  const selectedLang = LANGUAGES[0];
  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [isSubscriptionModalOpen, setIsSubscriptionModalOpen] = useState(false);
  const [editingAppointment, setEditingAppointment] = useState<Appointment | null>(null);
  const [manualForm, setManualForm] = useState<{title: string, date: string, time: string, duration: number, description: string, reminders: number[], callAlert: boolean, location: string, category: string}>({ title: '', date: format(selectedDate, 'yyyy-MM-dd'), time: '09:00', duration: 30, description: '', reminders: [...DEFAULT_REMINDERS], callAlert: false, location: '', category: 'Geral' });
  const [deleteConfirmation, setDeleteConfirmation] = useState<{type: 'appointment' | 'report' | 'all_data' | 'mirror', id: string} | null>(null);
  const [isPro, setIsPro] = useState(false); // Simulando estado de usuário free/pro
  const [recordingTimer, setRecordingTimer] = useState<{id: string, time: number, isRecording: boolean} | null>(null);
  const [activeTab, setActiveTab] = useState('home');
  const [mirrorId, setMirrorId] = useState<string | null>(() => {
    try {
      return localStorage.getItem('agendavoz_mirror_id');
    } catch {
      return null;
    }
  });
  const [isMirrorModalOpen, setIsMirrorModalOpen] = useState(false);
  const [isCalendarDayOpen, setIsCalendarDayOpen] = useState(false);
  const [statusNow, setStatusNow] = useState<Date>(() => new Date());

  // Atualiza automaticamente o status e a cor do cartão assim que o horário chega
  useEffect(() => {
    const refreshNow = () => setStatusNow(new Date());

    let nextDelay = 30000;
    try {
      const nowMs = statusNow instanceof Date && !Number.isNaN(statusNow.getTime()) ? statusNow.getTime() : Date.now();
      for (const app of appointments) {
        if (!app || typeof app.id !== 'string' || app.id.startsWith('feriado_') || app.category === 'Feriado') continue;
        const endMs = getAppointmentEndMs(app);
        if (endMs === null) continue;
        const diff = endMs - nowMs;
        if (diff > 0 && diff < nextDelay) {
          nextDelay = diff;
        }
      }
    } catch (e) {
      console.error('Erro ao agendar atualização de status:', e);
    }

    const timerId = window.setTimeout(refreshNow, Math.max(1000, nextDelay + 50));
    window.addEventListener('focus', refreshNow);
    document.addEventListener('visibilitychange', refreshNow);
    return () => {
      window.clearTimeout(timerId);
      window.removeEventListener('focus', refreshNow);
      document.removeEventListener('visibilitychange', refreshNow);
    };
  }, [appointments, statusNow]);

  // Auto-sync appointments to Firestore if mirroring is active
  useEffect(() => {
    if (!mirrorId) return;
    
    const sync = async () => {
      for (const app of appointments) {
        try {
          const start = new Date(`${app.date}T${app.time}`);
          const report = reports.find(r => r.appointmentId === app.id);
          await setDoc(doc(db, 'appointments', app.id), {
            titulo: app.title.toUpperCase(),
            data_inicio: start,
            data_fim: new Date(start.getTime() + app.duration * 60000),
            descricao: app.description || '',
            local: app.location || '',
            categoria: app.category || 'Geral',
            status: getAppointmentStatusInfo(app).label,
            mirrorId: mirrorId,
            duration: app.duration,
            hasReport: app.hasReport,
            callAlert: app.callAlert || false,
            potentialConflict: app.potentialConflict || false,
            markdownReport: report ? report.markdownReport : null,
            updatedAt: serverTimestamp()
          });
        } catch (e) {
          console.error("Auto-sync error for", app.title, e);
        }
      }
    };

    // Debounce sync slightly to avoid excessive writes
    const timeout = setTimeout(sync, 2000);
    return () => clearTimeout(timeout);
  }, [appointments, mirrorId]);

  const enableMirroring = async () => {
    const newId = Math.random().toString(36).substring(2, 10);
    setMirrorId(newId);
    localStorage.setItem('agendavoz_mirror_id', newId);
    console.log("Habilitando espelhamento com ID:", newId);
    
    // Sync existing appointments to Firestore
    for (const app of appointments) {
      try {
        const start = new Date(`${app.date}T${app.time}`);
        const report = reports.find(r => r.appointmentId === app.id);
        await setDoc(doc(db, 'appointments', app.id), {
          titulo: app.title.toUpperCase(),
          data_inicio: start,
          data_fim: new Date(start.getTime() + app.duration * 60000),
          descricao: app.description || '',
          local: app.location || '',
          categoria: app.category || 'Geral',
          status: getAppointmentStatusInfo(app).label,
          mirrorId: newId,
          duration: app.duration,
          hasReport: app.hasReport,
          callAlert: app.callAlert || false,
          potentialConflict: app.potentialConflict || false,
          markdownReport: report ? report.markdownReport : null,
          createdAt: serverTimestamp()
        });
        console.log("Sincronizado:", app.title);
      } catch (e) {
        console.error("Erro na sincronização inicial:", e);
      }
    }
    alert("Espelhamento ativado e agenda sincronizada!");
  };

  const syncAllToFirestore = async () => {
    if (!mirrorId) {
      alert("Ative o espelhamento primeiro!");
      return;
    }
    console.log("Iniciando sincronização forçada com ID:", mirrorId);
    if (appointments.length === 0) {
      alert("Nenhum compromisso local para sincronizar.");
      return;
    }
    
    let successCount = 0;
    for (const app of appointments) {
      try {
        const start = new Date(`${app.date}T${app.time}`);
        const report = reports.find(r => r.appointmentId === app.id);
        await setDoc(doc(db, 'appointments', app.id), {
          titulo: app.title.toUpperCase(),
          data_inicio: start,
          data_fim: new Date(start.getTime() + app.duration * 60000),
          descricao: app.description || '',
          local: app.location || '',
          categoria: app.category || 'Geral',
          status: getAppointmentStatusInfo(app).label,
          mirrorId: mirrorId,
          duration: app.duration,
          hasReport: app.hasReport,
          callAlert: app.callAlert || false,
          potentialConflict: app.potentialConflict || false,
          markdownReport: report ? report.markdownReport : null,
          updatedAt: serverTimestamp()
        });
        successCount++;
      } catch (e) {
        console.error("Erro no SyncAll:", e);
      }
    }
    alert(`Sincronização concluída! ${successCount} compromissos enviados.`);
  };
  const [incomingCall, setIncomingCall] = useState<{app: Appointment, timeStr: string} | null>(null);
  const [installPromptEvent, setInstallPromptEvent] = useState<any>(() =>
    typeof window !== 'undefined' ? (window as any).__agendeiInstallPrompt || null : null
  );
  const [showInstallBanner, setShowInstallBanner] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    let isStandalone = false;
    try {
      isStandalone =
        window.matchMedia?.('(display-mode: standalone)')?.matches === true ||
        (window.navigator as any)?.standalone === true;
    } catch {
      isStandalone = false;
    }
    let hasDismissed: string | null = null;
    try {
      hasDismissed = localStorage.getItem('agendavoz_install_dismissed');
    } catch {
      // ignore storage errors
    }
    return !isStandalone && !hasDismissed;
  });
  const [isIOSModalOpen, setIsIOSModalOpen] = useState(false);
  const [isAndroidModalOpen, setIsAndroidModalOpen] = useState(false);
  const [currentTheme, setCurrentTheme] = useState<ThemeId>(() => getSavedTheme());
  const [isThemeModalOpen, setIsThemeModalOpen] = useState(false);

  const handleSelectTheme = (themeId: ThemeId) => {
    setCurrentTheme(themeId);
    applyTheme(themeId);
  };

  useEffect(() => {
    applyTheme(currentTheme);
  }, [currentTheme]);
  const agendaListRef = useRef<HTMLDivElement>(null);
  const [isPushSubscribed, setIsPushSubscribed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('agendei_push_subscribed') === 'true';
    } catch {
      return false;
    }
  });
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermissionState>(() =>
    getNotificationPermissionState()
  );

  // Painel RARB Coding — Identificação, Licença e Suporte
  const [rarbDeviceId] = useState<string>(() => getOrCreateDeviceId());
  const [rarbInstallationNumber, setRarbInstallationNumber] = useState<number | null>(() => {
    return getLicenseCache()?.installation_number ?? null;
  });
  const [isActivationLocked, setIsActivationLocked] = useState<boolean>(() => {
    return getLicenseCache()?.status === 'locked';
  });
  const [activationReason, setActivationReason] = useState<string | null>(() => {
    return getLicenseCache()?.reason ?? null;
  });
  const [activationCodeInput, setActivationCodeInput] = useState('');
  const [activationError, setActivationError] = useState<string | null>(null);
  const [isSubmittingActivation, setIsSubmittingActivation] = useState(false);
  const [isOpeningSupport, setIsOpeningSupport] = useState(false);
  const [supportNotice, setSupportNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    const syncWithBase = async () => {
      const result = await presentAppToBase('');
      if (!active) return;

      if (typeof result.installation_number === 'number') {
        setRarbInstallationNumber(result.installation_number);
      }

      if (result.allowed) {
        setIsActivationLocked(false);
        setActivationReason(null);
        setActivationError(null);
      } else {
        setIsActivationLocked(true);
        setActivationReason(result.reason || 'activation_required');
      }
    };

    syncWithBase();

    const handleOnline = () => {
      if (hasPendingPresentation()) {
        syncWithBase();
      }
    };

    window.addEventListener('online', handleOnline);
    return () => {
      active = false;
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  const handleSubmitActivationCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = activationCodeInput.trim();
    if (!code) {
      setActivationError('Digite o código de ativação para continuar.');
      return;
    }

    setIsSubmittingActivation(true);
    setActivationError(null);

    const result = await presentAppToBase(code);
    setIsSubmittingActivation(false);

    if (typeof result.installation_number === 'number') {
      setRarbInstallationNumber(result.installation_number);
    }

    if (result.allowed && !result.offline) {
      setIsActivationLocked(false);
      setActivationReason(null);
      setActivationCodeInput('');
      return;
    }

    if (result.offline) {
      setActivationError('Sem conexão com a internet para validar o código agora. Tente novamente quando estiver conectado.');
      return;
    }

    if (result.reason === 'blocked') {
      setActivationReason('blocked');
      setActivationError('Esta instalação está bloqueada no momento. Fale com o suporte para liberar o acesso.');
    } else {
      setActivationError(result.message || 'Código inválido ou já utilizado. Confira o código ou fale com o suporte.');
    }
  };

  const handleOpenSupport = async () => {
    if (isOpeningSupport) return;
    setIsOpeningSupport(true);
    setSupportNotice(null);

    const res = await openSupportWhatsApp();
    setIsOpeningSupport(false);

    if (!res.opened && res.error) {
      setSupportNotice(res.error);
      setTimeout(() => setSupportNotice(null), 5000);
    }
  };

  // Handle incoming call triggered from notification click (?call=true)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('call') === 'true') {
      const callTitle = params.get('title') || 'Compromisso Agendado';
      setIncomingCall({
        app: {
          id: 'push_call',
          title: callTitle,
          date: format(new Date(), 'yyyy-MM-dd'),
          time: format(new Date(), 'HH:mm'),
          duration: 30,
          callAlert: true
        },
        timeStr: 'Agora'
      });
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  const appointmentsRef = useRef(appointments);
  useEffect(() => {
    appointmentsRef.current = appointments;
  }, [appointments]);

  // Auto-register and keep Web Push subscription active when permission is granted
  useEffect(() => {
    let cancelled = false;

    const ensurePushReady = async () => {
      const currentPerm = getNotificationPermissionState();
      if (!cancelled) {
        setNotificationPermission(currentPerm);
      }
      if (currentPerm === 'granted') {
        const ok = await ensureServerPushSubscription(rarbDeviceId);
        if (!cancelled) {
          setIsPushSubscribed(ok);
          await syncPushSchedule(appointmentsRef.current, rarbDeviceId);
        }
      } else {
        try {
          localStorage.removeItem('agendei_push_subscribed');
        } catch {
          // ignore storage errors
        }
        if (!cancelled) {
          setIsPushSubscribed(false);
        }
      }
    };

    ensurePushReady().catch(() => {});

    let gestureListenerAttached = false;
    const onFirstGesture = (ev: Event) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest?.('[data-testid="top-install-button"]')) {
        return;
      }
      if (gestureListenerAttached) {
        window.removeEventListener('click', onFirstGesture, { capture: true });
        gestureListenerAttached = false;
      }
      if (cancelled) return;

      const currentPerm = getNotificationPermissionState();
      if (currentPerm === 'default') {
        registerPushNotifications(rarbDeviceId)
          .then((res) => {
            if (!cancelled) {
              setNotificationPermission(getNotificationPermissionState());
              if (res.success) {
                setIsPushSubscribed(true);
                syncPushSchedule(appointmentsRef.current, rarbDeviceId).catch(() => {});
              }
            }
          })
          .catch(() => {})
          .finally(() => {
            if (!cancelled) {
              requestMicrophoneOnFirstOpen().catch(() => {});
            }
          });
      } else {
        requestMicrophoneOnFirstOpen().catch(() => {});
      }
    };

    if (getNotificationPermissionState() === 'default') {
      window.addEventListener('click', onFirstGesture, { capture: true });
      gestureListenerAttached = true;
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        ensurePushReady().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (gestureListenerAttached) {
        window.removeEventListener('click', onFirstGesture, { capture: true });
      }
    };
  }, [rarbDeviceId]);

  // Sincroniza todos os compromissos futuros (no horário programado + lembretes antecipados) com o servidor Push
  useEffect(() => {
    syncPushSchedule(appointments, rarbDeviceId).catch(() => {});
  }, [appointments, isPushSubscribed, rarbDeviceId]);

  const handleEnablePushNotifications = async () => {
    const res = await registerPushNotifications(rarbDeviceId);
    const updatedPerm = getNotificationPermissionState();
    setNotificationPermission(updatedPerm);
    if (res.success) {
      setIsPushSubscribed(true);
      await syncPushSchedule(appointmentsRef.current, rarbDeviceId);
      alert('Notificações no topo do celular ativadas com sucesso!');
    } else if (updatedPerm === 'denied') {
      setIsPushSubscribed(false);
      alert('As notificações estão bloqueadas no navegador/celular. Toque no ícone de configurações ao lado do endereço do site (ou em Ajustes do celular > Notificações) e permita as notificações do Agendei.');
    } else {
      setIsPushSubscribed(false);
      alert(res.message || 'Não foi possível ativar as notificações.');
    }
  };

  const handleTestBackgroundPush = async (callAlert = false) => {
    const res = await sendTestPushNotification(5, callAlert, rarbDeviceId);
    if (res.success) {
      setIsPushSubscribed(true);
      alert(res.message);
    } else {
      alert(res.message || 'Erro ao enviar teste');
    }
  };

  const lastInstallPermRequestRef = useRef<number>(0);

  const detectDevicePlatform = (): 'ios' | 'android' | 'desktop' => {
    if (typeof navigator === 'undefined') return 'desktop';
    const ua = navigator.userAgent || '';
    const isTouchMac = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    if ((/iPad|iPhone|iPod/i.test(ua) || isTouchMac) && !(window as any).MSStream) {
      return 'ios';
    }
    if (/Android/i.test(ua)) {
      return 'android';
    }
    return 'desktop';
  };

  const detectIsIOS = () => detectDevicePlatform() === 'ios';

  const detectIsInAppBrowser = () => {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    return /FBAN|FBAV|Instagram|WhatsApp|Line\/|MicroMessenger|TikTok|Snapchat|wv\)/i.test(ua);
  };

  const requestInstallPermissions = () => {
    const now = Date.now();
    if (now - lastInstallPermRequestRef.current < 4000) return;
    lastInstallPermRequestRef.current = now;

    // Solicita notificações primeiro e microfone em seguida para evitar conflito de diálogos no celular
    requestNotificationsOnInstall(rarbDeviceId, ({ permission, subscribed }) => {
      setNotificationPermission(permission);
      if (subscribed) {
        setIsPushSubscribed(true);
        syncPushSchedule(appointmentsRef.current, rarbDeviceId).catch(() => {});
      }
      requestMicrophoneOnInstall();
    });
  };

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    try {
      const mql = window.matchMedia('(display-mode: standalone)');
      const onDisplayModeChange = (ev: MediaQueryListEvent) => {
        if (ev.matches) {
          setShowInstallBanner(false);
        }
      };
      mql.addEventListener?.('change', onDisplayModeChange);
      return () => {
        mql.removeEventListener?.('change', onDisplayModeChange);
      };
    } catch {
      return undefined;
    }
  }, []);

  const [isInstallingApp, setIsInstallingApp] = useState(false);
  const installPermissionTimerRef = useRef<number | null>(null);
  const installFallbackTimerRef = useRef<number | null>(null);

  const scheduleAndroidPostInstallPermissions = (delayMs: number) => {
    if (installPermissionTimerRef.current !== null) {
      window.clearTimeout(installPermissionTimerRef.current);
    }
    installPermissionTimerRef.current = window.setTimeout(() => {
      installPermissionTimerRef.current = null;
      requestInstallPermissions();
    }, delayMs);
  };

  useEffect(() => {
    if ((window as any).__agendeiInstallPrompt) {
      setInstallPromptEvent((window as any).__agendeiInstallPrompt);
    }

    const handler = (e: any) => {
      e.preventDefault();
      (window as any).__agendeiInstallPrompt = e;
      setInstallPromptEvent(e);
    };

    const handleInstalled = () => {
      if (installFallbackTimerRef.current !== null) {
        window.clearTimeout(installFallbackTimerRef.current);
        installFallbackTimerRef.current = null;
      }
      (window as any).__agendeiInstalling = false;
      (window as any).__agendeiInstallPrompt = null;
      setInstallPromptEvent(null);
      setIsInstallingApp(false);
      setShowInstallBanner(false);
      setIsAndroidModalOpen(false);
      setIsIOSModalOpen(false);
      try {
        localStorage.setItem('agendavoz_install_dismissed', 'true');
      } catch {
        // ignore storage errors
      }
      scheduleAndroidPostInstallPermissions(600);
    };

    window.addEventListener('beforeinstallprompt', handler);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handler);
      window.removeEventListener('appinstalled', handleInstalled);
      if (installFallbackTimerRef.current !== null) {
        window.clearTimeout(installFallbackTimerRef.current);
      }
      if (installPermissionTimerRef.current !== null) {
        window.clearTimeout(installPermissionTimerRef.current);
      }
    };
  }, [rarbDeviceId]);

  const handleInstallClick = async () => {
    if (isInstallingApp) return;

    const platform = detectDevicePlatform();
    const inAppBrowser = detectIsInAppBrowser();

    if (platform === 'ios') {
      setIsIOSModalOpen(true);
      if (!inAppBrowser && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          await navigator.share({
            title: 'Agendei',
            text: 'Toque em "Adicionar à Tela de Início" para instalar o Agendei.',
            url: window.location.origin,
          });
        } catch {
          // Usuário fechou a folha de compartilhamento ou o navegador bloqueou; instruções permanecem visíveis
        } finally {
          requestInstallPermissions();
        }
      } else {
        requestInstallPermissions();
      }
      return;
    }

    if (inAppBrowser) {
      requestInstallPermissions();
      setIsAndroidModalOpen(true);
      return;
    }

    let promptEvent = installPromptEvent || (window as any).__agendeiInstallPrompt;
    if (!promptEvent) {
      setIsInstallingApp(true);
      // Aguarda brevemente dentro da janela de ativação do usuário caso o Service Worker esteja concluindo o registro inicial
      await new Promise<void>((resolve) => {
        const start = Date.now();
        const check = () => {
          if ((window as any).__agendeiInstallPrompt || Date.now() - start >= 2500) {
            resolve();
            return;
          }
          window.setTimeout(check, 100);
        };
        check();
      });
      promptEvent = installPromptEvent || (window as any).__agendeiInstallPrompt;
    }

    if (promptEvent) {
      (window as any).__agendeiInstalling = true;
      setIsInstallingApp(true);
      try {
        await promptEvent.prompt();
        const { outcome } = await promptEvent.userChoice;
        (window as any).__agendeiInstallPrompt = null;
        setInstallPromptEvent(null);

        if (outcome === 'accepted') {
          if (installFallbackTimerRef.current !== null) {
            window.clearTimeout(installFallbackTimerRef.current);
          }
          // Não interrompe a instalação WebAPK com diálogos; aguarda appinstalled concluir (ou até 15s para abrir fallback manual de atalho)
          installFallbackTimerRef.current = window.setTimeout(() => {
            installFallbackTimerRef.current = null;
            (window as any).__agendeiInstalling = false;
            setIsInstallingApp(false);
            setIsAndroidModalOpen(true);
            requestInstallPermissions();
          }, 15000);
          return;
        }

        (window as any).__agendeiInstalling = false;
        setIsInstallingApp(false);
      } catch (e) {
        console.error("Erro ao instalar:", e);
        (window as any).__agendeiInstalling = false;
        (window as any).__agendeiInstallPrompt = null;
        setInstallPromptEvent(null);
        setIsInstallingApp(false);
        requestInstallPermissions();
        setIsAndroidModalOpen(true);
      }
    } else {
      setIsInstallingApp(false);
      requestInstallPermissions();
      setIsAndroidModalOpen(true);
    }
  };

  const handleOpenIOSShareForShortcut = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Agendei',
          text: 'Adicione o Agendei à Tela de Início para abrir como aplicativo.',
          url: window.location.origin,
        });
      } catch {
        // Usuário cancelou ou navegador bloqueou share
      }
    }
  };

  const dismissInstallBanner = () => {
    setShowInstallBanner(false);
    try {
      localStorage.setItem('agendavoz_install_dismissed', 'true');
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    let interval: any;
    let ctx: AudioContext | null = null;
    if (incomingCall) {
      if ('Notification' in window && Notification.permission === 'granted' && 'serviceWorker' in navigator) {
          navigator.serviceWorker.ready.then(registration => {
            registration.showNotification('ALERTA: ' + incomingCall.app.title, {
              body: `Começa em ${incomingCall.timeStr}`,
              icon: '/icon-192.png',
              badge: '/favicon.png',
              vibrate: [500, 200, 500, 200, 500],
            } as any);
          }).catch(e => console.error("Notification error:", e));
      }

      try {
        const AudioCtor = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtor) {
          ctx = new AudioCtor();
          const playRing = () => {
            if (!ctx) return;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);
            
            // Standard ringtone frequency
            osc.type = 'sine';
            osc.frequency.setValueAtTime(440, ctx!.currentTime);
            osc.frequency.setValueAtTime(480, ctx!.currentTime + 0.05); // slight trill
            
            gain.gain.setValueAtTime(0, ctx!.currentTime);
            gain.gain.linearRampToValueAtTime(0.1, ctx!.currentTime + 0.1);
            gain.gain.setValueAtTime(0.1, ctx!.currentTime + 1.5);
            gain.gain.linearRampToValueAtTime(0, ctx!.currentTime + 1.6);
            
            osc.start(ctx!.currentTime);
            osc.stop(ctx!.currentTime + 1.6);
          };
          
          playRing();
          interval = setInterval(playRing, 3000);
        }
      } catch (e) {
        console.error("Audio blocked:", e);
      }
    }
    
    return () => {
      if (interval) clearInterval(interval);
      if (ctx) ctx.close().catch(e => console.error(e));
    };
  }, [incomingCall]);

  useEffect(() => {
    try {
      localStorage.setItem('agendavoz_appointments', JSON.stringify(appointments));
    } catch {
      // ignore storage errors
    }
  }, [appointments]);

  useEffect(() => {
    try {
      localStorage.setItem('agendavoz_reports', JSON.stringify(reports));
    } catch {
      // ignore storage errors
    }
  }, [reports]);

  // Request notification and microphone permissions sequentially on first open / first install
  useEffect(() => {
    let active = true;
    const requestInitialPermissions = async () => {
      try {
        const { permission, subscribed } = await requestNotificationsOnFirstOpen(rarbDeviceId);
        if (active) {
          setNotificationPermission(permission);
          if (subscribed) {
            setIsPushSubscribed(true);
            syncPushSchedule(appointmentsRef.current, rarbDeviceId).catch(() => {});
          }
        }
      } catch {
        // ignore notification errors on unsupported browsers
      }
      if (active) {
        requestMicrophoneOnFirstOpen().catch(() => {});
      }
    };
    requestInitialPermissions();
    return () => {
      active = false;
    };
  }, [rarbDeviceId]);

  // Check for reminders in foreground
  useEffect(() => {

    const playNotificationSound = () => {
      try {
        const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
        if (!AudioContext) return;
        const ctx = new AudioContext();
        
        // First beep
        const osc1 = ctx.createOscillator();
        const gain1 = ctx.createGain();
        osc1.connect(gain1);
        gain1.connect(ctx.destination);
        osc1.type = 'sine';
        osc1.frequency.setValueAtTime(880, ctx.currentTime); // A5
        gain1.gain.setValueAtTime(0.1, ctx.currentTime);
        osc1.start();
        gain1.gain.exponentialRampToValueAtTime(0.00001, ctx.currentTime + 0.3);
        osc1.stop(ctx.currentTime + 0.3);
        
        // Second beep
        setTimeout(() => {
          const osc2 = ctx.createOscillator();
          const gain2 = ctx.createGain();
          osc2.connect(gain2);
          gain2.connect(ctx.destination);
          osc2.type = 'sine';
          osc2.frequency.setValueAtTime(1046.50, ctx.currentTime); // C6
          gain2.gain.setValueAtTime(0.1, ctx.currentTime);
          osc2.start();
          gain2.gain.exponentialRampToValueAtTime(0.00001, ctx.currentTime + 0.3);
          osc2.stop(ctx.currentTime + 0.3);
        }, 150);
      } catch (e) {
        console.error("Audio play blocked:", e);
      }
    };

    const checkReminders = () => {
      const now = new Date();
      const notifiedKey = 'agendavoz_notified_reminders';
      let notified: Record<string, boolean> = {};
      try {
        notified = JSON.parse(localStorage.getItem(notifiedKey) || '{}');
      } catch (e) {
        console.error('Error parsing notified from localStorage', e);
      }
      let updated = false;

      appointments.forEach(app => {
        if (app.id.startsWith('feriado_') || app.category === 'Feriado') return;
        const appTs = parseAppointmentTimestamp(app.date, app.time);
        if (!Number.isFinite(appTs)) return;

        const normalizedTime = formatNormalizedTime(app.time);
        const diffMinutes = Math.round((appTs - now.getTime()) / 60000);
        const reminderOffsets = Array.isArray(app.reminders)
          ? app.reminders.filter((m) => [1440, 120, 60].includes(m))
          : DEFAULT_REMINDERS;

        // Se o evento já passou (mais de 10 min atrás), garante que está marcado como notificado e não dispara
        if (diffMinutes < -10) {
          const atTimeKey = `${app.id}_${app.date}_${normalizedTime}_0`;
          if (!notified[atTimeKey]) {
            notified[atTimeKey] = true;
            updated = true;
          }
          reminderOffsets.forEach(reminderMinutes => {
            const reminderId = `${app.id}_${app.date}_${normalizedTime}_${reminderMinutes}`;
            if (!notified[reminderId]) {
              notified[reminderId] = true;
              updated = true;
            }
          });
          return;
        }

        // 1. Disparo no horário programado do compromisso (janela de 0 a -2 min)
        const atTimeId = `${app.id}_${app.date}_${normalizedTime}_0`;
        if (diffMinutes <= 0 && diffMinutes >= -2 && !notified[atTimeId]) {
          const message = `Compromisso agora às ${normalizedTime}${app.location ? ` • Local: ${app.location}` : ''}`;

          if ('Notification' in window && Notification.permission === 'granted' && 'serviceWorker' in navigator) {
            navigator.serviceWorker.ready.then(registration => {
              registration.showNotification(`AGENDEI - ${app.title}`, {
                body: message,
                icon: '/icon-192.png',
                badge: '/icon-192.png',
                vibrate: app.callAlert ? [600, 200, 600, 200, 600] : [300, 150, 300],
                tag: `agendei-${app.id}-at_time-${app.date}_${normalizedTime}`,
                renotify: true,
                requireInteraction: true,
                data: {
                  url: window.location.origin,
                  callAlert: app.callAlert
                }
              } as any);
            }).catch(e => console.error("Notification at-time error:", e));
          }

          if (app.callAlert) {
            setIncomingCall({ app, timeStr: 'Agora' });
          } else {
            setActiveReminder({ title: app.title, timeStr: 'Agora' });
            playNotificationSound();
          }

          notified[atTimeId] = true;
          updated = true;
        }

        // 2. Lembretes antecipados (24h, 2h, 1h)
        reminderOffsets.forEach(reminderMinutes => {
          const reminderId = `${app.id}_${app.date}_${normalizedTime}_${reminderMinutes}`;
          
          // Janela estrita de disparo: dentro dos 5 minutos do horário programado
          if (diffMinutes <= reminderMinutes && diffMinutes >= (reminderMinutes - 5) && !notified[reminderId]) {
            let timeStr = '';
            if (reminderMinutes === 1440) timeStr = '24 horas';
            else if (reminderMinutes === 120) timeStr = '2 horas';
            else if (reminderMinutes === 60) timeStr = '1 hora';
            
            const message = `Lembrete: ${app.title} começa em ${timeStr}!`;
            
            if ('Notification' in window && Notification.permission === 'granted' && 'serviceWorker' in navigator) {
              navigator.serviceWorker.ready.then(registration => {
                registration.showNotification('AGENDEI - Lembrete', {
                  body: message,
                  icon: '/icon-192.png',
                  badge: '/icon-192.png',
                  vibrate: app.callAlert ? [600, 200, 600, 200, 600] : [200, 100, 200],
                  tag: `agendei-${app.id}-rem_${reminderMinutes}-${app.date}_${normalizedTime}`,
                  renotify: true,
                  data: {
                    url: window.location.origin,
                    callAlert: app.callAlert
                  }
                } as any);
              }).catch(e => console.error("Notification reminder error:", e));
            }
            
            // Disparo na tela: se callAlert for verdadeiro, simula chamada; caso contrário apenas alerta normal
            if (app.callAlert) {
              setIncomingCall({ app, timeStr });
            } else {
              setActiveReminder({ title: app.title, timeStr });
              playNotificationSound();
            }
            
            notified[reminderId] = true;
            updated = true;
          }
        });
      });

      if (updated) {
        localStorage.setItem(notifiedKey, JSON.stringify(notified));
      }
    };

    checkReminders();
    const interval = setInterval(checkReminders, 30000); // Check every 30 seconds
    return () => clearInterval(interval);
  }, [appointments]);

  const handleAddAppointment = (appData: Omit<Appointment, 'id'>) => {
    const newApp: Appointment = {
      ...appData,
      id: Math.random().toString(36).substr(2, 9),
      hasReport: false,
      title: appData.title.toUpperCase(),
      description: appData.description?.toUpperCase() || '',
      reminders: Array.isArray(appData.reminders)
        ? appData.reminders.filter(r => [1440, 120, 60].includes(r))
        : [...DEFAULT_REMINDERS],
      callAlert: appData.callAlert || false
    };
    
    const nextAppointments = [...appointmentsRef.current, newApp];
    appointmentsRef.current = nextAppointments;
    setAppointments(nextAppointments);
    
    // Sync to Firestore if mirroring is active
    if (mirrorId) {
      const start = new Date(`${newApp.date}T${newApp.time}`);
      setDoc(doc(db, 'appointments', newApp.id), {
        titulo: newApp.title,
        data_inicio: start,
        data_fim: new Date(start.getTime() + newApp.duration * 60000),
        descricao: newApp.description || '',
        local: newApp.location || '',
        categoria: newApp.category || 'Geral',
        status: 'PENDENTE',
        mirrorId: mirrorId,
        duration: newApp.duration,
        hasReport: false,
        callAlert: newApp.callAlert || false,
        potentialConflict: newApp.potentialConflict || false,
        createdAt: serverTimestamp()
      }).catch(e => console.error("Firestore sync error:", e));
    }
    
    // Auto-select the date of the new appointment so the user sees it immediately
    if (appData.date) {
      setSelectedDate(new Date(appData.date + 'T12:00:00')); // Use T12:00:00 to avoid timezone shifts
    }

    // Garante assinatura Push ativa e sincroniza imediatamente o compromisso no servidor (gesto do usuário)
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission !== 'denied') {
      registerPushNotifications(rarbDeviceId).then((res) => {
        if (res.success) {
          setIsPushSubscribed(true);
          syncPushSchedule(appointmentsRef.current, rarbDeviceId).catch(() => {});
        }
      }).catch(() => {});
    }
  };

  const handleUpdateAppointment = (id: string, appData: Partial<Appointment>) => {
    const nextAppointments = appointmentsRef.current.map(app => 
      app.id === id ? { ...app, ...appData, title: appData.title?.toUpperCase() || app.title } : app
    );
    appointmentsRef.current = nextAppointments;
    setAppointments(nextAppointments);

    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission !== 'denied') {
      registerPushNotifications(rarbDeviceId).then((res) => {
        if (res.success) {
          setIsPushSubscribed(true);
          syncPushSchedule(appointmentsRef.current, rarbDeviceId).catch(() => {});
        }
      }).catch(() => {});
    }

    // Sync to Firestore if mirroring is active
    if (mirrorId) {
      const app = appointments.find(a => a.id === id);
      if (app) {
        const updatedApp = { ...app, ...appData };
        const start = new Date(`${updatedApp.date}T${updatedApp.time}`);
        updateDoc(doc(db, 'appointments', id), {
          titulo: updatedApp.title.toUpperCase(),
          data_inicio: start,
          data_fim: new Date(start.getTime() + updatedApp.duration * 60000),
          descricao: updatedApp.description?.toUpperCase() || '',
          local: updatedApp.location || '',
          categoria: updatedApp.category || 'Geral',
          duration: updatedApp.duration,
          hasReport: updatedApp.hasReport,
          callAlert: updatedApp.callAlert || false,
          potentialConflict: updatedApp.potentialConflict || false
        }).catch(e => console.error("Firestore update error:", e));
      }
    }
  };

  const handleDeleteAppointment = (e: React.MouseEvent | null, id: string) => {
    if (e) e.stopPropagation();
    setDeleteConfirmation({ type: 'appointment', id });
  };

  const handleDeleteReport = (e: React.MouseEvent | null, appointmentId: string) => {
    if (e) e.stopPropagation();
    setDeleteConfirmation({ type: 'report', id: appointmentId });
  };

  const confirmDeletion = () => {
    if (!deleteConfirmation) return;
    
    if (deleteConfirmation.type === 'appointment') {
      const idToDelete = deleteConfirmation.id;
      setAppointments(prev => prev.filter(app => app.id !== idToDelete));
      setReports(prev => prev.filter(rep => rep.appointmentId !== idToDelete));
      
      // Sync to Firestore if mirroring is active
      if (mirrorId) {
        deleteDoc(doc(db, 'appointments', idToDelete)).catch(e => console.error("Firestore delete error:", e));
      }
      
      setIsManualModalOpen(false);
      setEditingAppointment(null);
      setSelectedReport(null);
      setActiveAppointmentId(null);
    } else if (deleteConfirmation.type === 'report') {
      setReports(prev => prev.filter(rep => rep.appointmentId !== deleteConfirmation.id));
      setAppointments(prev => prev.map(app => 
        app.id === deleteConfirmation.id ? { ...app, hasReport: false } : app
      ));
      setSelectedReport(null);
    } else if (deleteConfirmation.type === 'mirror') {
      setMirrorId(null);
      localStorage.removeItem('agendavoz_mirror_id');
      setIsMirrorModalOpen(false);
    } else if (deleteConfirmation.type === 'all_data') {
      localStorage.clear();
      window.location.reload();
      return;
    }
    
    setDeleteConfirmation(null);
  };

  const openEditModal = (e: React.MouseEvent, app: Appointment) => {
    e.stopPropagation();
    setEditingAppointment(app);
    setManualForm({
      title: app.title,
      date: app.date,
      time: app.time,
      duration: app.duration,
      description: app.description || '',
      reminders: Array.isArray(app.reminders)
        ? app.reminders.filter(r => [1440, 120, 60].includes(r))
        : [...DEFAULT_REMINDERS],
      callAlert: app.callAlert || false,
      location: app.location || '',
      category: app.category || 'Geral'
    });
    setIsManualModalOpen(true);
  };

  const openCreateModal = () => {
    setEditingAppointment(null);
    setManualForm({ 
      title: '', 
      date: format(selectedDate, 'yyyy-MM-dd'), 
      time: '09:00', 
      duration: 30, 
      description: '', 
      reminders: [...DEFAULT_REMINDERS], 
      callAlert: false, 
      location: '', 
      category: 'Geral' 
    });
    setIsManualModalOpen(true);
  };

  const handleManualSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualForm.title.trim()) return;

    if (editingAppointment) {
      handleUpdateAppointment(editingAppointment.id, {
        title: manualForm.title.toUpperCase(),
        date: manualForm.date,
        time: manualForm.time,
        duration: manualForm.duration,
        description: manualForm.description.toUpperCase(),
        reminders: manualForm.reminders,
        callAlert: manualForm.callAlert,
        location: manualForm.location.toUpperCase(),
        category: manualForm.category
      });
    } else {
      handleAddAppointment({
        title: manualForm.title.toUpperCase(),
        date: manualForm.date,
        time: manualForm.time,
        duration: manualForm.duration,
        description: manualForm.description.toUpperCase(),
        reminders: manualForm.reminders,
        callAlert: manualForm.callAlert,
        location: manualForm.location.toUpperCase(),
        category: manualForm.category
      });
    }
    
    setIsManualModalOpen(false);
    setEditingAppointment(null);
  };

  const handleReportGenerated = (report: MeetingReport) => {
    setReports(prev => [...prev.filter(r => r.appointmentId !== report.appointmentId), report]);
    setAppointments(prev => prev.map(app => 
      app.id === report.appointmentId
        ? { ...app, hasReport: true, isEnded: true, endedAt: report.timestamp }
        : app
    ));
    setRecordingTimer(null);

    // Sync to Firestore if mirroring is active
    if (mirrorId) {
      updateDoc(doc(db, 'appointments', report.appointmentId), {
        hasReport: true,
        isEnded: true,
        endedAt: report.timestamp,
        status: 'ENCERRADO E DOCUMENTADO',
        markdownReport: report.markdownReport
      }).catch(e => console.error("Firestore report status update error:", e));
    }
    setSelectedReport(report);
    setActiveAppointmentId(null);
  };

  const getFormattedReportText = (report: MeetingReport) => {
    const app = appointments.find(a => a.id === report.appointmentId);
    return formatMeetingMinutes(report.markdownReport, {
      date: app?.date,
      timestamp: report.timestamp,
    });
  };

  const handleShareReport = async (report: MeetingReport) => {
    const appTitle = appointments.find(a => a.id === report.appointmentId)?.title || 'REUNIÃO';
    const formattedBody = getFormattedReportText(report);
    const text = `📌 *MEMÓRIA DO REGISTRO EXECUTIVO DA REUNIÃO*
📋 *${appTitle.toUpperCase()}*

${formattedBody}

_Enviado via AGENDEI_`.trim();

    if (navigator.share) {
      try {
        await navigator.share({
          title: `Memória: ${appTitle}`,
          text: text
        });
      } catch (err) {
        if (err instanceof Error && err.name !== 'AbortError') {
          console.error("Erro ao compartilhar", err);
        }
      }
    } else {
      navigator.clipboard.writeText(text).catch(e => console.error("Clipboard error:", e));
      alert('Memória do registro executivo copiada com sucesso!');
    }
  };

  const handleShareAppointment = (e: React.MouseEvent, app: Appointment) => {
    e.stopPropagation();
    const text = `Agenda: ${app.title}\nData: ${app.date.split('-').reverse().join('/')}\nHorário: ${app.time} (Duração: ${app.duration} min)\n${app.description ? `Pautas: ${app.description}` : ''}`;
    
    if (navigator.share) {
      navigator.share({
        title: app.title,
        text: text,
      }).catch(console.error);
    } else {
      navigator.clipboard.writeText(text).catch(e => console.error("Clipboard error:", e));
      alert('Informações copiadas!');
    }
  };

  const shareDayAgenda = () => {
    const holiday = getHolidayForDate(selectedDate);
    if (selectedDayRegularAppointments.length === 0 && !holiday) {
      alert("Não há compromissos neste dia.");
      return;
    }
    let header = `Agenda do Dia - ${format(selectedDate, 'dd/MM/yyyy')}\n`;
    if (holiday) {
      header += `🇧🇷 FERIADO NACIONAL: ${holiday.name} (${holiday.description})\n`;
    }
    const text = header + (selectedDayRegularAppointments.length > 0 ? `\n` + selectedDayRegularAppointments.map(a => {
      let desc = `• ${a.time} - ${a.title} (${a.duration} min)`;
      if (a.description) desc += `\n  PAUTAS: ${a.description}`;
      desc += `\n  STATUS: ${getAppointmentStatusInfo(a).label}`;
      if (a.category) desc += `\n  CATEGORIA: ${a.category}`;
      if (a.location) desc += `\n  LOCAL: ${a.location}`;
      return desc;
    }).join('\n\n') : '');
    
    if (navigator.share) {
      navigator.share({
        title: `Agenda do Dia - ${format(selectedDate, 'dd/MM/yyyy')}`,
        text: text,
      }).catch(console.error);
    } else {
      navigator.clipboard.writeText(text).catch(e => console.error("Clipboard error:", e));
      alert('Agenda do dia copiada!');
    }
  };

  const downloadDayAgendaJpeg = async () => {
    if (!agendaListRef.current) return;
    try {
      const { toJpeg } = await import('html-to-image');
      const filter = (node: HTMLElement) => {
        return node.dataset ? !node.dataset.excludeDownload : true;
      };
      const dataUrl = await toJpeg(agendaListRef.current, { quality: 0.95, backgroundColor: '#0A1931', filter });
      const link = document.createElement('a');
      link.download = `Agenda_${format(selectedDate, 'dd_MM_yyyy')}.jpeg`;
      link.href = dataUrl;
      link.click();
    } catch (err) {
      console.error('Erro ao gerar imagem:', err);
      alert('Não foi possível gerar a imagem.');
    }
  };

  const sanitizeTextForPdf = (str: string) => {
    return str
      .replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{FE00}-\u{FE0F}\u{1F900}-\u{1F9FF}\u{1F018}-\u{1F0F5}\u{1F200}-\u{1F270}\u{2300}-\u{23FF}\u{2B50}\u{200D}]/gu, '')
      .replace(/[^\x20-\x7E\xA0-\xFF\n\r\t•\-*]/g, '');
  };

  const handleDownloadPDF = (report: MeetingReport) => {
    const app = appointments.find(a => a.id === report.appointmentId);
    const appTitle = (app?.title || 'REUNIÃO').toUpperCase();
    const doc = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4'
    });
    
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 20;
    const contentWidth = pageWidth - (margin * 2);
    let yPos = margin;

    const checkPageBreak = (neededSpace: number) => {
      if (yPos + neededSpace > pageHeight - margin) {
        doc.addPage();
        yPos = margin;
        return true;
      }
      return false;
    };

    // 1. TÍTULO NO TOPO (Fidelidade com a tela do celular)
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.setTextColor(10, 25, 49); // #0A1931
    doc.text('MEMÓRIA DO REGISTRO EXECUTIVO DA REUNIÃO', margin, yPos);
    yPos += 7;

    // Subtítulo: Nome do compromisso em destaque dourado
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(184, 134, 11); // #B8860B
    const titleLines = doc.splitTextToSize(appTitle, contentWidth);
    doc.text(titleLines, margin, yPos);
    yPos += (titleLines.length * 6) + 3;

    // Linha divisória dourada
    doc.setDrawColor(218, 165, 32);
    doc.setLineWidth(0.6);
    doc.line(margin, yPos, pageWidth - margin, yPos);
    yPos += 8;

    // Processamento linha a linha do relatório Markdown no formato oficial
    const formattedReport = getFormattedReportText(report);
    const rawLines = formattedReport.split('\n');
    let skippedMainHeader = false;
    let skippedSubHeader = false;

    rawLines.forEach((rawLine) => {
      const line = rawLine.trim();

      if (!line) {
        yPos += 2.5;
        return;
      }

      // Evita duplicar o título principal se ele já estiver na primeira linha do markdown
      if (!skippedMainHeader && (line.includes('MEMÓRIA DO REGISTRO EXECUTIVO DA REUNIÃO') || line.startsWith('# '))) {
        skippedMainHeader = true;
        return;
      }

      // Evita duplicar o subtítulo se ele for a segunda linha
      if (!skippedSubHeader && line.startsWith('## ') && line.toUpperCase().includes(appTitle.substring(0, 10))) {
        skippedSubHeader = true;
        return;
      }

      // Linha separadora
      if (line === '---' || line === '***' || line === '___') {
        checkPageBreak(8);
        doc.setDrawColor(220, 220, 220);
        doc.setLineWidth(0.3);
        doc.line(margin, yPos, pageWidth - margin, yPos);
        yPos += 6;
        return;
      }

      // Títulos de seção (### 1. RESUMO EXECUTIVO, ### 2. ENCAMINHAMENTOS...)
      if (line.startsWith('### ') || line.startsWith('## ')) {
        const cleanHeading = sanitizeTextForPdf(line.replace(/^#{2,3}\s*/, '').replace(/\*\*/g, '').toUpperCase());
        checkPageBreak(12);
        yPos += 3;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(11.5);
        doc.setTextColor(10, 25, 49);
        doc.text(cleanHeading, margin, yPos);
        yPos += 6;
        return;
      }

      // Metadados principais: DATA, PRESENTES, LOCAL E DATA
      if (line.includes('DATA E HORÁRIO:') || line.includes('PRESENTES:') || line.includes('LOCAL E DATA:')) {
        const cleanMeta = sanitizeTextForPdf(line.replace(/^[-*•]\s*/, '').replace(/\*\*/g, ''));
        checkPageBreak(7);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.setTextColor(15, 23, 42);
        const wrapped = doc.splitTextToSize(`• ${cleanMeta}`, contentWidth);
        wrapped.forEach((wLine: string) => {
          checkPageBreak(5.5);
          doc.text(wLine, margin, yPos);
          yPos += 5.5;
        });
        return;
      }

      // Itens de lista / Encaminhamentos com marcador
      if (line.startsWith('* ') || line.startsWith('- ') || line.startsWith('• ')) {
        const bulletContent = sanitizeTextForPdf(line.replace(/^[-*•]\s*/, '').replace(/\*\*/g, ''));
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(10);
        doc.setTextColor(40, 50, 70);
        const wrapped = doc.splitTextToSize(`•  ${bulletContent}`, contentWidth - 4);
        wrapped.forEach((wLine: string, idx: number) => {
          checkPageBreak(5.5);
          doc.text(wLine, margin + (idx === 0 ? 2 : 5), yPos);
          yPos += 5.5;
        });
        return;
      }

      // Parágrafos comuns (Abertura, Resumo Executivo e Encerramento) com corpo justificado
      const cleanParagraph = sanitizeTextForPdf(line.replace(/\*\*/g, ''));
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      doc.setTextColor(50, 60, 80);
      const splitLines = doc.splitTextToSize(cleanParagraph, contentWidth);
      const blockHeight = splitLines.length * 5.5;
      if (blockHeight <= pageHeight - 40) {
        checkPageBreak(blockHeight);
        doc.text(cleanParagraph, margin, yPos, { align: 'justify', maxWidth: contentWidth });
        yPos += blockHeight;
      } else {
        splitLines.forEach((pLine: string) => {
          checkPageBreak(5.5);
          doc.text(pLine, margin, yPos);
          yPos += 5.5;
        });
      }
    });

    // Numeração de páginas no rodapé
    const pageCount = doc.getNumberOfPages();
    for (let i = 1; i <= pageCount; i++) {
      doc.setPage(i);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(140, 140, 140);
      doc.text(
        `AGENDEI — Memória do Registro Executivo | Página ${i} de ${pageCount}`,
        pageWidth / 2,
        pageHeight - 10,
        { align: 'center' }
      );
    }

    doc.save(`Memoria_Executiva_${appTitle.replace(/\s+/g, '_')}.pdf`);
  };

  const handleDownloadWord = (report: MeetingReport) => {
    const app = appointments.find(a => a.id === report.appointmentId);
    const appTitle = (app?.title || 'REUNIÃO').toUpperCase();

    // Converte Markdown no formato oficial para HTML limpo compatível com Microsoft Word
    let bodyHtml = '';
    const formattedReport = getFormattedReportText(report);
    const rawLines = formattedReport.split('\n');
    let insideList = false;
    let skippedMainHeader = false;
    let skippedSubHeader = false;

    rawLines.forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line) {
        if (insideList) {
          bodyHtml += '</ul>\n';
          insideList = false;
        }
        return;
      }

      // Evita duplicar cabeçalho
      if (!skippedMainHeader && (line.includes('MEMÓRIA DO REGISTRO EXECUTIVO DA REUNIÃO') || line.startsWith('# '))) {
        skippedMainHeader = true;
        return;
      }
      if (!skippedSubHeader && line.startsWith('## ') && line.toUpperCase().includes(appTitle.substring(0, 10))) {
        skippedSubHeader = true;
        return;
      }

      if (line === '---' || line === '***' || line === '___') {
        if (insideList) { bodyHtml += '</ul>\n'; insideList = false; }
        bodyHtml += '<hr style="border: 0; border-top: 1.5pt solid #cbd5e1; margin: 16pt 0;" />\n';
        return;
      }

      if (line.startsWith('### ') || line.startsWith('## ')) {
        if (insideList) { bodyHtml += '</ul>\n'; insideList = false; }
        const titleText = line.replace(/^#{2,3}\s*/, '').replace(/\*\*/g, '');
        bodyHtml += `<h3 style="font-size: 13pt; color: #0A1931; font-weight: bold; margin-top: 16pt; margin-bottom: 6pt; border-left: 3pt solid #B8860B; padding-left: 8pt; text-transform: uppercase;">${titleText}</h3>\n`;
        return;
      }

      if (line.startsWith('* ') || line.startsWith('- ') || line.startsWith('• ')) {
        if (!insideList) {
          bodyHtml += '<ul style="margin: 6pt 0 12pt 20pt; padding: 0;">\n';
          insideList = true;
        }
        const liContent = line.replace(/^[-*•]\s*/, '').replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
        bodyHtml += `<li style="font-size: 11pt; color: #1e293b; margin-bottom: 5pt; line-height: 1.5; text-align: justify;">${liContent}</li>\n`;
        return;
      }

      if (insideList) {
        bodyHtml += '</ul>\n';
        insideList = false;
      }

      const formattedParagraph = line.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
      bodyHtml += `<p style="font-size: 11pt; color: #334155; margin: 6pt 0; line-height: 1.6; text-align: justify;">${formattedParagraph}</p>\n`;
    });

    if (insideList) {
      bodyHtml += '</ul>\n';
    }

    const htmlContent = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" 
      xmlns:w="urn:schemas-microsoft-com:office:word" 
      xmlns="http://www.w3.org/TR/REC-html40">
<head>
  <meta charset="utf-8">
  <title>Memória Executiva - ${appTitle}</title>
  <!--[if gte mso 9]>
  <xml>
    <w:WordDocument>
      <w:View>Print</w:View>
      <w:Zoom>100</w:Zoom>
      <w:DoNotOptimizeForBrowser/>
    </w:WordDocument>
  </xml>
  <![endif]-->
  <style>
    @page {
      size: A4 portrait;
      margin: 2.5cm 2.5cm 2.5cm 2.5cm;
    }
    body {
      font-family: 'Calibri', 'Arial', sans-serif;
      font-size: 11pt;
      line-height: 1.6;
      color: #1e293b;
      margin: 0;
      padding: 0;
    }
    h1 {
      font-size: 16pt;
      font-weight: bold;
      color: #0A1931;
      text-transform: uppercase;
      margin: 0 0 4pt 0;
      letter-spacing: 0.5pt;
    }
    h2 {
      font-size: 13pt;
      font-weight: bold;
      color: #B8860B;
      text-transform: uppercase;
      margin: 0 0 12pt 0;
    }
    .header-border {
      border-bottom: 2pt solid #B8860B;
      margin-bottom: 14pt;
    }
    .footer-note {
      margin-top: 36pt;
      padding-top: 10pt;
      border-top: 1pt solid #cbd5e1;
      font-size: 9pt;
      color: #64748b;
      font-style: italic;
    }
  </style>
</head>
<body>
  <div>
    <h1>MEMÓRIA DO REGISTRO EXECUTIVO DA REUNIÃO</h1>
    <h2>${appTitle}</h2>
    <div class="header-border"></div>
  </div>
  ${bodyHtml}
  <div class="footer-note">
    Documento gerado eletronicamente pelo sistema AGENDEI em ${new Date().toLocaleDateString('pt-BR')} às ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.
  </div>
</body>
</html>`;

    const blob = new Blob(['\ufeff' + htmlContent], {
      type: 'application/msword;charset=utf-8'
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Memoria_Executiva_${appTitle.replace(/\s+/g, '_')}.doc`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const selectedDayAppointments = useMemo(() => {
    const dateStr = format(selectedDate, 'yyyy-MM-dd');
    return appointments
      .filter(app => app.date === dateStr)
      .sort((a, b) => a.time.localeCompare(b.time));
  }, [appointments, selectedDate]);

  const selectedDayHoliday = useMemo(() => getHolidayForDate(selectedDate), [selectedDate]);

  const selectedDayRegularAppointments = useMemo(() => {
    return selectedDayAppointments.filter(app => !app.id.startsWith('feriado_') && app.category !== 'Feriado');
  }, [selectedDayAppointments]);

  const parseLocalDateStr = (dateStr: string): Date => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  };

  const scheduledAppointmentDates = useMemo(() => {
    const unique = new Set<string>();
    for (const a of appointments) {
      if (a.date && !a.id.startsWith('feriado_') && a.category !== 'Feriado') {
        unique.add(a.date);
      }
    }
    return Array.from(unique).sort();
  }, [appointments]);

  const currentDateStr = format(selectedDate, 'yyyy-MM-dd');

  const prevAppointmentDateStr = useMemo(() => {
    for (let i = scheduledAppointmentDates.length - 1; i >= 0; i--) {
      if (scheduledAppointmentDates[i] < currentDateStr) {
        return scheduledAppointmentDates[i];
      }
    }
    return null;
  }, [scheduledAppointmentDates, currentDateStr]);

  const nextAppointmentDateStr = useMemo(() => {
    for (let i = 0; i < scheduledAppointmentDates.length; i++) {
      if (scheduledAppointmentDates[i] > currentDateStr) {
        return scheduledAppointmentDates[i];
      }
    }
    return null;
  }, [scheduledAppointmentDates, currentDateStr]);

  const handlePrevDay = () => {
    if (!prevAppointmentDateStr) return;
    setSelectedDate(parseLocalDateStr(prevAppointmentDateStr));
  };

  const handleNextDay = () => {
    if (!nextAppointmentDateStr) return;
    setSelectedDate(parseLocalDateStr(nextAppointmentDateStr));
  };

  const handleToday = () => {
    setSelectedDate(new Date());
  };

  const handlePrevEventDate = handlePrevDay;

  const handleNextEventDate = handleNextDay;

  const handleCalendarDateSelect = (day: Date) => {
    setSelectedDate(day);
    const dateStr = format(day, 'yyyy-MM-dd');
    const hasRegularApps = appointments.some(
      (app) => app.date === dateStr && !app.id.startsWith('feriado_') && app.category !== 'Feriado'
    );
    if (hasRegularApps) {
      setIsCalendarDayOpen(true);
    }
  };

  const activeAppointment = appointments.find(a => a.id === activeAppointmentId) || null;

  const renderAppCard = (app: Appointment) => {
    if (app.category === 'Feriado' || app.id.startsWith('feriado_')) {
      return null;
    }
    const isReport = app.hasReport;
    const statusInfo = getAppointmentStatusInfo(app, recordingTimer, statusNow);
    return (
      <div key={app.id} 
        onClick={() => isReport ? setSelectedReport(reports.find(r => r.appointmentId === app.id) || null) : setActiveAppointmentId(app.id)}
        className={`group rounded-xl sm:rounded-2xl p-3 sm:p-4 transition-all hover:translate-x-1 cursor-pointer border-l-4 sm:border-l-6 relative shadow-sm w-full overflow-hidden ${
          isReport 
            ? 'border-l-[#0F52BA] bg-[#112240]/80 border border-[#0F52BA]/30' 
            : 'border-l-[#0F52BA] bg-[#112240] hover:bg-[#1A2B4C] border border-[#0F52BA]/50'
        }`}>
        
        <div className="flex flex-col gap-3">
          <div className="flex items-start justify-between">
            <h4 className="text-[14px] sm:text-[15px] font-black text-white uppercase tracking-tight group-hover:text-[#FDD835] transition-colors leading-tight">
              · {app.time} - {app.title} ({app.duration} min)
            </h4>
            {app.reminders && app.reminders.length > 0 && (
              <div className="flex items-center gap-1 text-[#FDD835] flex-shrink-0 ml-2" title={`Lembretes ativados!`} >
                <Bell size={12} className="animate-pulse" />
              </div>
            )}
          </div>
          
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 px-2 py-1">
            <div className="flex items-center gap-2">
              <span className="text-[9px] font-black text-white/40 uppercase tracking-wider">Status:</span>
              {statusInfo.key === 'recording' ? (
                <span className="text-[9px] font-black text-[#EF5350] uppercase bg-[#EF5350]/15 border border-[#EF5350]/40 px-1.5 py-0.5 rounded animate-pulse">{statusInfo.label}</span>
              ) : statusInfo.key === 'past_documented' || statusInfo.key === 'future_documented' ? (
                <span className="text-[9px] font-black text-[#FDD835] uppercase bg-[#FDD835]/20 border border-[#FDD835]/40 px-1.5 py-0.5 rounded">{statusInfo.label}</span>
              ) : statusInfo.key === 'past_closed' ? (
                <span className="text-[9px] font-black text-red-300 uppercase bg-red-500/20 border border-red-400/40 px-1.5 py-0.5 rounded">{statusInfo.label}</span>
              ) : (
                <span className="text-[9px] font-black text-emerald-300 uppercase bg-emerald-500/20 border border-emerald-400/40 px-1.5 py-0.5 rounded">{statusInfo.label}</span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[9px] font-black text-white/40 uppercase tracking-wider">Categoria:</span>
              <span className="text-[9px] font-black text-white/80 uppercase">{app.category || 'Geral'}</span>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[9px] font-black text-white/40 uppercase tracking-wider">Local:</span>
              <span className="text-[9px] font-black text-white/80 uppercase">{app.location || 'Não Definido'}</span>
            </div>

            <div className="flex items-start gap-2 sm:col-span-2">
              <span className="text-[9px] font-black text-white/40 uppercase tracking-wider whitespace-nowrap">Assuntos:</span>
              <span className="text-[9px] font-black text-white/60 uppercase break-words whitespace-normal">
                {typeof app.description === 'string' && app.description.trim()
                  ? app.description
                  : app.description != null && String(app.description).trim()
                    ? String(app.description)
                    : 'Sem assunto informado'}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between mt-1 pt-3 border-t border-white/5">
            <div className="flex items-center gap-2">
              {app.potentialConflict && (
                <span className="text-[8px] text-[#EF5350] font-black uppercase flex items-center gap-1">
                  <Info size={10} /> Conflito
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button type="button" onClick={(e) => handleShareAppointment(e, app)} title="Compartilhar" aria-label="Compartilhar compromisso" className="p-2 bg-[#0A1526] border border-[#233559] rounded-lg text-blue-300 hover:text-white hover:bg-[#1A2B4C] transition-all shadow-sm"><Share2 size={13}/></button>
              <button type="button" onClick={(e) => openEditModal(e, app)} title="Editar" aria-label="Editar compromisso" className="p-2 bg-[#0A1526] border border-[#233559] rounded-lg text-white hover:bg-[#1A2B4C] transition-all shadow-sm"><Edit2 size={13}/></button>
              <button type="button" onClick={(e) => handleDeleteAppointment(e, app.id)} title="Excluir" aria-label="Excluir compromisso" className="p-2 bg-[#0A1526] border border-[#233559] rounded-lg text-[#EF5350] hover:bg-[#EF5350]/20 transition-all shadow-sm"><Trash2 size={13}/></button>
              <ChevronRight size={14} className="text-white/20 group-hover:text-[#FDD835] ml-1 transition-colors" />
            </div>
          </div>
        </div>
      </div>
    );
  };

  const devicePlatform = detectDevicePlatform();
  const isInAppBrowser = detectIsInAppBrowser();

  const topInstallBanner = showInstallBanner ? (
    <div className="pt-4 w-full animate-in slide-in-from-top-4 duration-500">
      <div className="bg-[#112240] border-2 border-[#FDD835] rounded-2xl shadow-2xl p-4 flex items-center gap-4 relative w-full">
        <button onClick={dismissInstallBanner} aria-label="Fechar aviso de instalação" className="absolute -top-2 -right-2 w-8 h-8 bg-[#1A2B4C] border border-[#233559] rounded-full flex items-center justify-center text-white hover:bg-red-500 hover:text-white transition-all shadow-md z-10">
          <X size={16} />
        </button>
        <div className="flex-shrink-0 relative">
          <img src="/logo.svg" alt="Logo" className="w-[52px] h-[52px] rounded-full border-2 border-[#FDD835] shadow-[0_0_15px_rgba(253,216,53,0.3)] object-cover bg-[#1A2B4C]" />
          <div className="absolute -bottom-1 -right-1 w-5 h-5 bg-[#FDD835] rounded-full flex items-center justify-center border-2 border-[#112240]">
            <Sparkles size={10} className="text-black" />
          </div>
        </div>
        <div className="flex-1 min-w-0">
          <h4 className="text-sm font-black text-white uppercase tracking-wider">Instalar Agendei</h4>
          <p className="text-[10px] text-white/70 uppercase">Tenha acesso rápido direto na sua tela inicial.</p>
        </div>
        <button
          onClick={handleInstallClick}
          disabled={isInstallingApp}
          data-testid="top-install-button"
          className="px-4 py-2 bg-[#FDD835] text-black font-black uppercase text-[10px] tracking-widest rounded-xl hover:scale-105 active:scale-95 transition-all shadow-md shrink-0 disabled:opacity-80"
        >
          {isInstallingApp ? 'Instalando...' : 'Instalar'}
        </button>
      </div>
    </div>
  ) : null;

  return (
    <>
      {isActivationLocked && (
        <div className="fixed inset-0 z-[5000] bg-[#0A1931] flex flex-col items-center justify-start sm:justify-center p-5 overflow-y-auto gap-4">
          {topInstallBanner && (
            <div className="w-full max-w-sm shrink-0">
              {topInstallBanner}
            </div>
          )}
          <div className="w-full max-w-sm bg-[#112240] border-2 border-[#FDD835]/50 rounded-[2rem] p-7 shadow-2xl text-center space-y-5">
            <div className="w-16 h-16 bg-[#1A2B4C] border-2 border-[#FDD835] rounded-full flex items-center justify-center mx-auto text-[#FDD835]">
              <KeyRound size={28} />
            </div>

            <div>
              <h2 className="text-xl font-black text-white uppercase tracking-tight">
                {activationReason === 'blocked' ? 'Acesso Bloqueado' : 'Ativação do Agendei'}
              </h2>
              <p className="text-xs text-white/80 mt-2 leading-relaxed">
                {activationReason === 'blocked'
                  ? 'Este aparelho está bloqueado pela administração. Informe um código de ativação válido ou fale com o suporte.'
                  : 'Este aplicativo requer um código de ativação para liberar o acesso neste aparelho.'}
              </p>
              <p className="text-[11px] font-bold text-[#FDD835] mt-2">
                Seus compromissos e registros continuam salvos com segurança.
              </p>
            </div>

            <div className="bg-[#0A1931] border border-[#233559] rounded-xl px-3 py-2 text-[11px] font-bold text-white/85 uppercase tracking-wider">
              {rarbInstallationNumber
                ? `Instalação #${rarbInstallationNumber}`
                : `ID: ${rarbDeviceId.slice(0, 18)}`}
            </div>

            <form onSubmit={handleSubmitActivationCode} className="space-y-3 text-left">
              <label className="block text-[10px] font-black text-white uppercase tracking-widest ml-1">
                Código de Ativação
              </label>
              <input
                type="text"
                value={activationCodeInput}
                onChange={(e) => setActivationCodeInput(e.target.value.toUpperCase())}
                placeholder="EX: RARB-A1B2-C3D4"
                className="w-full bg-[#1A2B4C] border-2 border-[#233559] focus:border-[#FDD835] rounded-xl px-4 py-3 text-sm font-black text-white uppercase tracking-wider outline-none"
              />
              {activationError && (
                <p className="text-[11px] font-bold text-[#EF5350] leading-snug">
                  {activationError}
                </p>
              )}
              <button
                type="submit"
                disabled={isSubmittingActivation}
                className="w-full py-3.5 bg-[#FDD835] text-black font-black uppercase text-xs tracking-widest rounded-xl shadow-lg hover:brightness-110 active:scale-95 transition-all disabled:opacity-60"
              >
                {isSubmittingActivation ? 'Verificando...' : 'Ativar Aplicativo'}
              </button>
            </form>

            <button
              type="button"
              onClick={handleOpenSupport}
              disabled={isOpeningSupport}
              className="w-full py-3 bg-[#1A2B4C] border border-[#233559] hover:border-[#FDD835] text-white rounded-xl text-[11px] font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-all"
            >
              <MessageCircle size={15} className="text-[#FDD835]" />
              <span>{isOpeningSupport ? 'Abrindo WhatsApp...' : 'Falar com Suporte'}</span>
            </button>
          </div>
        </div>
      )}

      {supportNotice && (
        <div className="fixed bottom-24 left-4 right-4 z-[4500] max-w-md mx-auto bg-[#112240] border-2 border-[#FDD835] rounded-2xl px-4 py-3 shadow-2xl flex items-center justify-between gap-3">
          <p className="text-xs font-bold text-white leading-snug">{supportNotice}</p>
          <button
            type="button"
            onClick={() => setSupportNotice(null)}
            className="text-white hover:text-[#FDD835] p-1 flex-shrink-0"
            aria-label="Fechar aviso"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {isIOSModalOpen && (
        <div className="fixed inset-0 z-[6000] flex flex-col justify-end p-4 animate-in fade-in duration-300">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setIsIOSModalOpen(false)}></div>
          <div className="bg-[#112240] rounded-[2rem] p-6 w-full max-w-sm mx-auto relative shadow-2xl border-t-8 border-t-[#FDD835] mb-4 animate-in slide-in-from-bottom-10">
            <button onClick={() => setIsIOSModalOpen(false)} className="absolute top-4 right-4 text-white/50 hover:text-white">
              <X size={24} />
            </button>
            <h3 className="text-xl font-black uppercase text-white mb-6 text-center">Atalho na Tela de Início (iOS)</h3>
            <div className="space-y-4 text-sm font-medium text-blue-100">
              {isInAppBrowser ? (
                <>
                  <p className="flex items-center gap-3 bg-white/5 p-4 rounded-xl border border-[#FDD835]/30">
                    <span className="bg-[#1A2B4C] text-[#FDD835] w-6 h-6 rounded-full flex items-center justify-center font-black flex-shrink-0">1</span>
                    <span>Toque no ícone do navegador ou nos <strong>3 pontos (⋯)</strong> e escolha <strong>&quot;Abrir no Safari&quot;</strong>.</span>
                  </p>
                  <p className="flex items-center gap-3 bg-white/5 p-4 rounded-xl">
                    <span className="bg-[#1A2B4C] text-[#FDD835] w-6 h-6 rounded-full flex items-center justify-center font-black flex-shrink-0">2</span>
                    <span>No Safari, toque em <strong>Compartilhar</strong> <Share2 size={16} className="inline mx-1 align-text-bottom" /> ➔ <strong>&quot;Adicionar à Tela de Início&quot;</strong> <Plus size={16} className="inline mx-1 align-text-bottom" /> ➔ <strong>&quot;Adicionar&quot;</strong>.</span>
                  </p>
                </>
              ) : (
                <>
                  <p className="flex items-center gap-3 bg-white/5 p-4 rounded-xl">
                    <span className="bg-[#1A2B4C] text-[#FDD835] w-6 h-6 rounded-full flex items-center justify-center font-black flex-shrink-0">1</span>
                    <span>Toque em <strong>Compartilhar</strong> <Share2 size={16} className="inline mx-1 align-text-bottom" /> na barra do navegador (ou no botão abaixo).</span>
                  </p>
                  <p className="flex items-center gap-3 bg-white/5 p-4 rounded-xl">
                    <span className="bg-[#1A2B4C] text-[#FDD835] w-6 h-6 rounded-full flex items-center justify-center font-black flex-shrink-0">2</span>
                    <span>Role para baixo e toque em <strong>&quot;Adicionar à Tela de Início&quot;</strong> <Plus size={16} className="inline mx-1 align-text-bottom" /> e depois em <strong>&quot;Adicionar&quot;</strong>.</span>
                  </p>
                </>
              )}
              <p className="text-[11px] text-white/60 text-center">O Agendei ficará na tela inicial do seu iPhone/iPad com o ícone oficial. Ao abrir pelo atalho, permita Notificações e Microfone.</p>
            </div>
            <div className="mt-5 space-y-2.5">
              {!isInAppBrowser && typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
                <button
                  type="button"
                  onClick={handleOpenIOSShareForShortcut}
                  className="w-full py-3 bg-[#1A2B4C] border border-[#FDD835]/60 text-[#FDD835] font-black uppercase text-xs tracking-wider rounded-xl shadow-md hover:bg-[#233559] active:scale-95 transition-all flex items-center justify-center gap-2"
                >
                  <Share2 size={15} />
                  Abrir Compartilhar
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsIOSModalOpen(false)}
                className="w-full py-3 bg-[#FDD835] text-black font-black uppercase text-xs tracking-wider rounded-xl shadow-lg hover:scale-[1.02] active:scale-95 transition-all"
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}

      {isAndroidModalOpen && (
        <div className="fixed inset-0 z-[6000] flex flex-col justify-end p-4 animate-in fade-in duration-300">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setIsAndroidModalOpen(false)}></div>
          <div className="bg-[#112240] rounded-[2rem] p-6 w-full max-w-sm mx-auto relative shadow-2xl border-t-8 border-t-[#FDD835] mb-4 animate-in slide-in-from-bottom-10">
            <button onClick={() => setIsAndroidModalOpen(false)} className="absolute top-4 right-4 text-white/50 hover:text-white">
              <X size={24} />
            </button>
            <h3 className="text-xl font-black uppercase text-white mb-6 text-center">
              {devicePlatform === 'android' ? 'Instalar no Android' : 'Instalar Aplicativo'}
            </h3>
            <div className="space-y-4 text-sm font-medium text-blue-100">
              {devicePlatform === 'desktop' ? (
                <>
                  <p className="flex items-center gap-3 bg-white/5 p-4 rounded-xl">
                    <span className="bg-[#1A2B4C] text-[#FDD835] w-6 h-6 rounded-full flex items-center justify-center font-black flex-shrink-0">1</span>
                    <span>Toque no ícone de instalação na barra de endereço do navegador (ou no menu <strong>⋮</strong> ➔ <strong>&quot;Instalar Agendei&quot;</strong>).</span>
                  </p>
                  <p className="flex items-center gap-3 bg-white/5 p-4 rounded-xl">
                    <span className="bg-[#1A2B4C] text-[#FDD835] w-6 h-6 rounded-full flex items-center justify-center font-black flex-shrink-0">2</span>
                    <span>Confirme para criar o atalho e permita Notificações e Microfone quando solicitado.</span>
                  </p>
                </>
              ) : isInAppBrowser ? (
                <>
                  <p className="flex items-center gap-3 bg-white/5 p-4 rounded-xl border border-[#FDD835]/30">
                    <span className="bg-[#1A2B4C] text-[#FDD835] w-6 h-6 rounded-full flex items-center justify-center font-black flex-shrink-0">1</span>
                    <span>Toque nos <strong>3 pontos (⋮)</strong> no canto da tela e escolha <strong>&quot;Abrir no navegador&quot;</strong> (Google Chrome).</span>
                  </p>
                  <p className="flex items-center gap-3 bg-white/5 p-4 rounded-xl">
                    <span className="bg-[#1A2B4C] text-[#FDD835] w-6 h-6 rounded-full flex items-center justify-center font-black flex-shrink-0">2</span>
                    <span>No Chrome, toque no botão <strong>Instalar</strong> do topo (ou <strong>⋮</strong> ➔ <strong>&quot;Adicionar à tela inicial&quot;</strong>) para fixar o ícone oficial do <strong>AGENDEI</strong>.</span>
                  </p>
                </>
              ) : (
                <>
                  <p className="flex items-center gap-3 bg-white/5 p-4 rounded-xl">
                    <span className="bg-[#1A2B4C] text-[#FDD835] w-6 h-6 rounded-full flex items-center justify-center font-black flex-shrink-0">1</span>
                    <span>No navegador (Chrome), toque nos <strong>3 pontos (⋮)</strong> ➔ <strong>&quot;Adicionar à tela inicial&quot;</strong> ➔ <strong>&quot;Criar atalho&quot;</strong> (ou <strong>&quot;Instalar aplicativo&quot;</strong>).</span>
                  </p>
                  <p className="flex items-center gap-3 bg-white/5 p-4 rounded-xl">
                    <span className="bg-[#1A2B4C] text-[#FDD835] w-6 h-6 rounded-full flex items-center justify-center font-black flex-shrink-0">2</span>
                    <span>Confirme para fixar o ícone oficial do <strong>AGENDEI</strong> na tela inicial (se for para a gaveta de apps, arraste para a tela inicial) e permita Notificações e Microfone.</span>
                  </p>
                </>
              )}
            </div>
            <button
              onClick={() => setIsAndroidModalOpen(false)}
              className="mt-5 w-full py-3 bg-[#FDD835] text-black font-black uppercase text-xs tracking-wider rounded-xl shadow-lg hover:scale-[1.02] active:scale-95 transition-all"
            >
              Entendido
            </button>
          </div>
        </div>
      )}

      {isThemeModalOpen && (
        <div className="fixed inset-0 z-[3000] flex flex-col justify-end p-4 animate-in fade-in duration-300">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setIsThemeModalOpen(false)}></div>
          <div className="bg-[#112240] rounded-[2rem] p-6 w-full max-w-lg mx-auto relative shadow-2xl border-t-8 border-t-[#FDD835] mb-4 animate-in slide-in-from-bottom-10 max-h-[88vh] overflow-y-auto">
            <button onClick={() => setIsThemeModalOpen(false)} className="absolute top-4 right-4 text-white/50 hover:text-white">
              <X size={24} />
            </button>
            <div className="mb-4">
              <h3 className="text-xl font-black uppercase text-white">Aparência do Aplicativo</h3>
              <p className="text-xs text-white/60 uppercase mt-0.5">Alterne entre os tons de realce em tempo real</p>
            </div>
            
            <ThemeSelector currentTheme={currentTheme} onSelectTheme={handleSelectTheme} />

            <button
              onClick={() => setIsThemeModalOpen(false)}
              className="mt-5 w-full py-3 bg-[#FDD835] text-black font-black uppercase text-xs tracking-wider rounded-xl shadow-lg hover:scale-[1.02] active:scale-95 transition-all"
            >
              Concluir
            </button>
          </div>
        </div>
      )}

    <div className="min-h-screen flex flex-col pb-44 px-4 sm:px-6 md:px-8 max-w-2xl mx-auto w-full">
      {!isActivationLocked && topInstallBanner}
      <header className="pt-8 pb-4 flex flex-col items-center relative w-full">
        <div className="mb-3 relative">
          <div className="w-[72px] h-[72px] bg-[#1A2B4C] border-2 border-[#FDD835] rounded-full flex items-center justify-center text-white shadow-[0_0_20px_rgba(253,216,53,0.4)]">
            <NotebookPen size={36} strokeWidth={2.5} />
          </div>
          <div className="absolute -bottom-1 -right-1 w-7 h-7 bg-[#FDD835] rounded-full flex items-center justify-center border-2 border-[#112240]">
            <Sparkles size={14} className="text-black" />
          </div>
        </div>
        
        <h1 className="text-[46px] sm:text-[58px] font-black logo-executive leading-none tracking-tighter text-center mt-2 text-[#FDD835]">AGENDEI</h1>
        <p className="text-[10.5px] sm:text-[11.5px] font-black text-white uppercase tracking-[0.3em] sm:tracking-[0.4em] mt-1.5 text-center">Agenda Inteligente</p>

        {!isPro && (
          <button 
            onClick={() => setIsSubscriptionModalOpen(true)}
            className="absolute top-4 left-0 sm:left-2 flex items-center gap-1 sm:gap-1.5 px-3 py-2 bg-[#FDD835] rounded-full text-[9px] font-black text-black uppercase tracking-widest hover:bg-white transition-all shadow-[0_0_15px_rgba(253,216,53,0.5)] animate-pulse"
          >
            <Sparkles size={14} /> Assinar Agora
          </button>
        )}

        <div className="absolute top-4 right-0 sm:right-2 flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={handleOpenSupport}
            disabled={isOpeningSupport}
            className="flex items-center gap-1.5 px-2.5 sm:px-3 py-2 glass-panel rounded-full text-[9px] sm:text-[10px] font-black text-white uppercase tracking-widest hover:border-[#FDD835] hover:text-[#FDD835] transition-all group shadow-sm disabled:opacity-60"
            title="Suporte via WhatsApp"
            aria-label="Suporte via WhatsApp"
          >
            <LifeBuoy size={13} className="text-[#FDD835]" />
            <span className="hidden sm:inline">{isOpeningSupport ? 'Abrindo...' : 'Suporte'}</span>
          </button>
          <button 
            onClick={() => setIsThemeModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-2 glass-panel rounded-full text-[9px] sm:text-[10px] font-black text-white uppercase tracking-widest hover:border-[#FDD835] hover:text-[#FDD835] transition-all group shadow-sm"
            title="Alterar Realce de Cores"
          >
            <Palette size={13} className="text-[#FDD835] group-hover:rotate-45 transition-transform" />
            <span>Cores</span>
          </button>
        </div>
      </header>

      {activeTab === 'home' ? (
        <main className="space-y-4 animate-in fade-in duration-500">
          {!isPro && (
            <section className="animate-in fade-in slide-in-from-top-4 duration-700">
              <AdBanner />
            </section>
          )}

          <section className="animate-in fade-in slide-in-from-bottom-4 duration-700">
            <CalendarView 
              appointments={appointments} 
              selectedDate={selectedDate} 
              onDateSelect={handleCalendarDateSelect}
              onDateDoubleClick={handleCalendarDateSelect}
              onDelete={() => {}} 
              selectedLanguage={selectedLang} 
            />
          </section>

          <section className="space-y-3 w-full">
            <div className="flex items-center justify-between px-1 sm:px-2">
              <div className="flex items-center gap-2 sm:gap-3">
                <div className="w-2 h-5 bg-[#FDD835] rounded-full shadow-[0_0_15px_rgba(253,216,53,0.3)]"></div>
                <h3 className="text-[11.5px] sm:text-[13px] font-black uppercase tracking-[0.15em] sm:tracking-[0.2em] text-white">Agenda do Dia</h3>
              </div>
              <div className="flex items-center gap-2">
                {(selectedDayRegularAppointments.length > 0 || selectedDayHoliday) && (
                  <>
                    <button onClick={syncAllToFirestore} className="w-[38px] h-[38px] sm:w-[46px] sm:h-[46px] bg-[#1A2B4C] border border-[#233559] rounded-xl flex items-center justify-center text-white hover:bg-[#233559] shadow-sm transition-all" title="Sincronizar com a Base">
                      <RefreshCw size={18} className="sm:w-5 sm:h-5 text-blue-400" />
                    </button>
                    <button onClick={shareDayAgenda} className="w-[38px] h-[38px] sm:w-[46px] sm:h-[46px] bg-[#1A2B4C] border border-[#233559] rounded-xl flex items-center justify-center text-white hover:bg-[#233559] shadow-sm transition-all" title="Compartilhar Agenda do Dia">
                      <Share2 size={18} className="sm:w-5 sm:h-5 text-blue-300" />
                    </button>
                  </>
                )}
                <button onClick={openCreateModal} className="w-[46px] h-[46px] sm:w-[55px] sm:h-[55px] bg-[#1A2B4C] border-2 border-[#FDD835] rounded-full btn-press flex items-center justify-center text-white hover:bg-[#FDD835] hover:text-black shadow-md transition-all">
                  <Plus size={23} strokeWidth={3} className="sm:w-7 sm:h-7" />
                </button>
              </div>
            </div>

            <div className="space-y-3 w-full">
              {selectedDayHoliday && (
                <div className="bg-gradient-to-r from-[#0d281e] via-[#112240] to-[#0A1931] border-2 border-emerald-500/50 rounded-2xl p-4 shadow-xl flex items-center justify-between gap-3 animate-in fade-in">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-lg flex-shrink-0 shadow-inner">
                      🇧🇷
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-black uppercase tracking-widest text-emerald-400">Feriado Nacional</span>
                        <span className="text-[8.5px] bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded font-bold uppercase tracking-wider">Lembrete Ativo</span>
                      </div>
                      <h4 className="text-[14px] sm:text-[15px] font-black text-white uppercase tracking-tight">{selectedDayHoliday.name}</h4>
                      <p className="text-[10px] text-white/60 font-medium uppercase mt-0.5">{selectedDayHoliday.description}</p>
                    </div>
                  </div>
                </div>
              )}

              {selectedDayRegularAppointments.length > 0 ? (
                selectedDayRegularAppointments.map(renderAppCard)
              ) : !selectedDayHoliday ? (
                <div className="py-20 glass-panel rounded-[2.5rem] flex flex-col items-center justify-center border-dashed border-2 border-white/10">
                  <LayoutGrid size={36} className="mb-4 text-[#FDD835]/20" />
                  <p className="text-[11.5px] font-black uppercase tracking-[0.4em] text-white/30">Nada agendado</p>
                </div>
              ) : null}
            </div>
          </section>
        </main>
      ) : activeTab === 'agenda' ? (
        <main className="flex-1 flex flex-col pt-8 pb-20 px-2 animate-in fade-in duration-500">
           <div ref={agendaListRef} className="bg-[#0A1931] p-4 sm:p-6 -mx-2 sm:-mx-4 rounded-[2.5rem]">
             <div className="flex flex-col gap-3 mb-5">
               <div className="flex items-center gap-2.5 min-w-0">
                 <CalendarIcon size={22} className="text-[#FDD835] flex-shrink-0" />
                 <div className="flex flex-col min-w-0">
                   <h2 className="text-base sm:text-xl font-black text-white uppercase tracking-wider leading-tight break-words">
                     Compromissos do Dia
                   </h2>
                   <span className="text-[11px] font-black text-[#FDD835] uppercase tracking-wider mt-0.5">
                     {format(selectedDate, 'dd/MM/yyyy')}
                   </span>
                 </div>
               </div>

               <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 w-full" data-exclude-download="true">
                 <button
                   type="button"
                   disabled
                   aria-disabled="true"
                   data-testid="mirror-dev-button"
                   className="min-w-0 px-2.5 py-2 bg-[#1A2B4C]/70 border border-[#FDD835]/30 rounded-xl flex items-center justify-center gap-2 text-[#FDD835]/70 shadow-sm opacity-75 cursor-not-allowed"
                   title="Espelhamento de tela (em desenvolvimento)"
                 >
                   <Monitor size={15} className="flex-shrink-0" />
                   <div className="flex flex-col items-start min-w-0 text-left leading-tight">
                     <span className="text-[10px] font-black uppercase tracking-wide truncate w-full">
                       Espelhamento
                     </span>
                     <span className="text-[8.5px] font-bold uppercase tracking-wider text-[#FDD835]/90">
                       Em desenvolvimento
                     </span>
                   </div>
                 </button>

                 <button
                   type="button"
                   onClick={syncAllToFirestore}
                   className="min-w-0 px-2.5 py-2 bg-[#1A2B4C] border border-[#233559] rounded-xl flex items-center justify-center gap-2 text-blue-400 hover:text-white hover:bg-[#233559] shadow-sm transition-all active:scale-95"
                   title="Sincronizar com a Base"
                   aria-label="Sincronizar agenda"
                 >
                   <RefreshCw size={15} className="flex-shrink-0" />
                   <span className="text-[10px] font-black uppercase tracking-wide truncate">
                     Sincronizar
                   </span>
                 </button>

                 <button
                   type="button"
                   onClick={downloadDayAgendaJpeg}
                   className="min-w-0 px-2.5 py-2 bg-[#1A2B4C] border border-[#233559] rounded-xl flex items-center justify-center gap-2 text-blue-300 hover:text-white hover:bg-[#233559] shadow-sm transition-all active:scale-95"
                   title="Baixar todos os compromissos do dia"
                   aria-label="Baixar todos os compromissos"
                 >
                   <Download size={15} className="flex-shrink-0" />
                   <span className="text-[10px] font-black uppercase tracking-wide truncate">
                     Baixar Todos
                   </span>
                 </button>

                 <button
                   type="button"
                   onClick={shareDayAgenda}
                   className="min-w-0 px-2.5 py-2 bg-[#1A2B4C] border border-[#233559] rounded-xl flex items-center justify-center gap-2 text-blue-300 hover:text-white hover:bg-[#233559] shadow-sm transition-all active:scale-95"
                   title="Compartilhar compromissos do dia"
                   aria-label="Compartilhar compromissos do dia"
                 >
                   <Share2 size={15} className="flex-shrink-0" />
                   <span className="text-[10px] font-black uppercase tracking-wide truncate">
                     Compartilhar
                   </span>
                 </button>
               </div>
             </div>
             
             {/* Barra de Navegação e Rolagem Temporal (Para frente e para trás) */}
             <div className="mb-6 space-y-3" data-exclude-download="true">
               {/* Controles Principais de Navegação Dia a Dia */}
               <div className="bg-[#112240] border border-[#233559] rounded-2xl p-2.5 sm:p-3 flex items-center justify-between gap-2 shadow-lg">
                   <div className="flex items-center gap-1.5">
                     <button
                       onClick={handlePrevEventDate}
                       disabled={!prevAppointmentDateStr}
                       className="p-2 sm:px-2.5 sm:py-2 bg-[#1A2B4C] hover:bg-[#233559] text-white/70 hover:text-white rounded-xl border border-white/5 transition-all text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-[#1A2B4C] disabled:active:scale-100"
                       title={prevAppointmentDateStr ? 'Pular para compromisso anterior' : 'Sem compromisso anterior'}
                     >
                       <ChevronLeft size={14} />
                       <span className="hidden md:inline">Evento Ant.</span>
                     </button>
                     <button
                       onClick={handlePrevDay}
                       disabled={!prevAppointmentDateStr}
                       className="p-2 sm:px-3 sm:py-2 bg-[#1A2B4C] hover:bg-[#FDD835] hover:text-black text-white rounded-xl border border-white/10 flex items-center gap-1.5 transition-all text-xs font-black uppercase shadow-sm group active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-[#1A2B4C] disabled:hover:text-white disabled:active:scale-100"
                       title={prevAppointmentDateStr ? 'Compromisso anterior (Voltar)' : 'Sem compromisso anterior'}
                     >
                       <ChevronLeft size={18} className={prevAppointmentDateStr ? 'group-hover:-translate-x-0.5 transition-transform' : ''} />
                       <span className="hidden sm:inline">Anterior</span>
                     </button>
                   </div>

                   {/* Indicador Central da Data Selecionada */}
                   <div 
                     onClick={handleToday}
                     className="flex flex-col items-center text-center cursor-pointer px-2 py-1 rounded-xl hover:bg-white/5 transition-all"
                     title="Clique para voltar para Hoje"
                   >
                     <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap justify-center">
                       <span className="text-[13px] sm:text-[15px] font-black text-white uppercase tracking-tight">
                         {format(selectedDate, "dd 'de' MMMM", { locale: selectedLang.locale })}
                       </span>
                       {isToday(selectedDate) && (
                         <span className="text-[8.5px] bg-[#FDD835] text-black font-black px-1.5 py-0.5 rounded uppercase">
                           Hoje
                         </span>
                       )}
                       {selectedDayHoliday && (
                         <span className="text-[8.5px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold px-1.5 py-0.5 rounded uppercase flex items-center gap-0.5">
                           🇧🇷 Feriado
                         </span>
                       )}
                     </div>
                     <span className="text-[9.5px] sm:text-[10.5px] font-bold text-white/50 uppercase tracking-wider mt-0.5">
                       {format(selectedDate, "EEEE, yyyy", { locale: selectedLang.locale })}
                     </span>
                   </div>

                   <div className="flex items-center gap-1.5">
                     {!isToday(selectedDate) && (
                       <button
                         onClick={handleToday}
                         className="px-2.5 py-1.5 bg-[#FDD835]/15 hover:bg-[#FDD835] text-[#FDD835] hover:text-black rounded-lg border border-[#FDD835]/30 transition-all text-[10px] font-black uppercase tracking-wider active:scale-95"
                         title="Ir para o dia de hoje"
                       >
                         Hoje
                       </button>
                     )}
                     <button
                       onClick={handleNextDay}
                       disabled={!nextAppointmentDateStr}
                       className="p-2 sm:px-3 sm:py-2 bg-[#1A2B4C] hover:bg-[#FDD835] hover:text-black text-white rounded-xl border border-white/10 flex items-center gap-1.5 transition-all text-xs font-black uppercase shadow-sm group active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-[#1A2B4C] disabled:hover:text-white disabled:active:scale-100"
                       title={nextAppointmentDateStr ? 'Próximo compromisso (Avançar)' : 'Sem próximo compromisso'}
                     >
                       <span className="hidden sm:inline">Próximo</span>
                       <ChevronRight size={18} className={nextAppointmentDateStr ? 'group-hover:translate-x-0.5 transition-transform' : ''} />
                     </button>
                     <button
                       onClick={handleNextEventDate}
                       disabled={!nextAppointmentDateStr}
                       className="p-2 sm:px-2.5 sm:py-2 bg-[#1A2B4C] hover:bg-[#233559] text-white/70 hover:text-white rounded-xl border border-white/5 transition-all text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-[#1A2B4C] disabled:active:scale-100"
                       title={nextAppointmentDateStr ? 'Pular para próximo compromisso' : 'Sem próximo compromisso'}
                     >
                       <span className="hidden md:inline">Próx. Evento</span>
                       <ChevronRight size={14} />
                     </button>
                   </div>
                 </div>

             </div>
             
             {selectedDayHoliday && (
               <div className="bg-gradient-to-r from-[#0d281e] via-[#112240] to-[#0A1931] border-2 border-emerald-500/50 rounded-2xl p-4 sm:p-5 mb-4 shadow-xl flex items-center justify-between gap-3 animate-in fade-in">
                 <div className="flex items-center gap-3">
                   <div className="w-11 h-11 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-xl flex-shrink-0 shadow-inner">
                     🇧🇷
                   </div>
                   <div>
                     <div className="flex items-center gap-2">
                       <span className="text-[10px] font-black uppercase tracking-widest text-emerald-400">Feriado Nacional</span>
                       <span className="text-[8.5px] bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded font-bold uppercase tracking-wider">Lembrete Ativo</span>
                     </div>
                     <h4 className="text-[15px] sm:text-[16px] font-black text-white uppercase tracking-tight">{selectedDayHoliday.name}</h4>
                     <p className="text-[11px] text-white/60 font-medium uppercase mt-0.5">{selectedDayHoliday.description}</p>
                   </div>
                 </div>
               </div>
             )}
             
             <div className="w-full bg-[#112240] rounded-[2rem] border-t-4 border-[#0F52BA] border-[#233559] shadow-xl overflow-hidden">
                {selectedDayRegularAppointments.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-16 px-4">
                    <p className="text-white/40 text-xs font-bold uppercase text-center tracking-wider">
                      {selectedDayHoliday ? 'Nenhum compromisso adicional marcado para este dia.' : 'Nenhum compromisso marcado para este dia.'}
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col">
                    {selectedDayRegularAppointments.map((app, index, arr) => {
                      const isReport = app.hasReport;
                      const statusInfo = getAppointmentStatusInfo(app, recordingTimer, statusNow);
                     return (
                     <div key={app.id} 
                         onClick={() => isReport ? setSelectedReport(reports.find(r => r.appointmentId === app.id) || null) : setActiveAppointmentId(app.id)}
                         className={`p-5 sm:p-6 cursor-pointer hover:bg-[#1A2B4C]/40 transition-colors ${index !== arr.length - 1 ? 'border-b border-white/5' : ''}`}>
                         
                         <div className="space-y-4">
                             <div className="flex items-start justify-between gap-2">
                               <h4 className="text-[16px] sm:text-[18px] font-black text-white uppercase tracking-tight leading-tight">
                                 · {app.time} - {app.title} ({app.duration} min)
                               </h4>
                               {app.reminders && app.reminders.length > 0 && (
                                 <div className="flex items-center gap-1 text-[#FDD835] flex-shrink-0 ml-2" title="Lembretes ativados!">
                                   <Bell size={14} className="animate-pulse" />
                                 </div>
                               )}
                             </div>
                             
                             <div className="grid grid-cols-1 gap-2.5">
                               <div className="flex items-center gap-3">
                                 <span className="text-[10.5px] font-black text-white/30 uppercase tracking-[0.1em] min-w-[70px]">Status:</span>
                                 <span className={`text-[10.5px] font-black uppercase tracking-wider px-2 py-0.5 rounded border ${
                                    statusInfo.key === 'recording'
                                      ? 'bg-[#EF5350]/15 text-[#EF5350] border-[#EF5350]/40 animate-pulse'
                                      : statusInfo.key === 'past_documented' || statusInfo.key === 'future_documented'
                                        ? 'bg-[#FDD835]/20 text-[#FDD835] border-[#FDD835]/40'
                                        : statusInfo.key === 'past_closed'
                                          ? 'bg-red-500/20 text-red-300 border-red-400/40'
                                          : 'bg-emerald-500/20 text-emerald-300 border-emerald-400/40'
                                 }`}>
                                    {statusInfo.label}
                                 </span>
                               </div>
                               
                               <div className="flex items-center gap-3">
                                 <span className="text-[10.5px] font-black text-white/30 uppercase tracking-[0.1em] min-w-[70px]">Categoria:</span>
                                 <span className="text-[10.5px] font-black text-white/80 uppercase tracking-wide">{app.category || 'Geral'}</span>
                               </div>
                               
                               <div className="flex items-center gap-3">
                                 <span className="text-[10.5px] font-black text-white/30 uppercase tracking-[0.1em] min-w-[70px]">Local:</span>
                                 <span className="text-[10px] font-black text-white/80 uppercase tracking-wide">{app.location || 'Não Definido'}</span>
                               </div>

                               <div className="flex items-start gap-3 mt-1">
                                 <span className="text-[10.5px] font-black text-white/30 uppercase tracking-[0.1em] min-w-[70px] mt-0.5">Assuntos:</span>
                                 <p className="text-[10.5px] text-white/60 font-medium uppercase leading-relaxed break-words whitespace-normal">
                                   {typeof app.description === 'string' && app.description.trim()
                                     ? app.description
                                     : app.description != null && String(app.description).trim()
                                       ? String(app.description)
                                       : 'Sem assunto informado'}
                                 </p>
                               </div>
                             </div>

                             <div className="flex items-center justify-between pt-3 border-t border-white/5">
                               <div className="flex items-center gap-2">
                                 {app.potentialConflict && (
                                   <span className="text-[9px] text-[#EF5350] font-black uppercase flex items-center gap-1">
                                     <Info size={11} /> Conflito
                                   </span>
                                 )}
                               </div>
                               <div className="flex items-center gap-1.5">
                                 <button type="button" onClick={(e) => handleShareAppointment(e, app)} title="Compartilhar" aria-label="Compartilhar compromisso" className="p-2 bg-[#0A1526] border border-[#233559] rounded-lg text-blue-300 hover:text-white hover:bg-[#1A2B4C] transition-all shadow-sm"><Share2 size={13}/></button>
                                 <button type="button" onClick={(e) => openEditModal(e, app)} title="Editar" aria-label="Editar compromisso" className="p-2 bg-[#0A1526] border border-[#233559] rounded-lg text-white hover:bg-[#1A2B4C] transition-all shadow-sm"><Edit2 size={13}/></button>
                                 <button type="button" onClick={(e) => handleDeleteAppointment(e, app.id)} title="Excluir" aria-label="Excluir compromisso" className="p-2 bg-[#0A1526] border border-[#233559] rounded-lg text-[#EF5350] hover:bg-[#EF5350]/20 transition-all shadow-sm"><Trash2 size={13}/></button>
                                 <ChevronRight size={14} className="text-white/20 ml-1" />
                               </div>
                             </div>
                         </div>
                     </div>
                     );
                  })}
                </div>
              )}
           </div>
           </div>
        </main>
      ) : activeTab === 'history' ? (
        <main className="flex-1 flex flex-col pt-8 pb-20 px-2 animate-in fade-in duration-500">
           <div className="flex items-center gap-3 mb-6">
              <Clock size={24} className="text-[#FDD835]" />
              <h2 className="text-xl font-black text-white uppercase tracking-widest">Histórico de Atas</h2>
           </div>
           <div className="space-y-4">
              {appointments.filter(a => a.hasReport).sort((a,b) => new Date(`${b.date}T${b.time}`).getTime() - new Date(`${a.date}T${a.time}`).getTime()).map(renderAppCard)}
              {appointments.filter(a => a.hasReport).length === 0 && (
                <p className="text-white/50 text-xs font-bold uppercase text-center py-10">Nenhuma ata gerada ainda.</p>
              )}
           </div>
        </main>
      ) : activeTab === 'alerts' ? (
        <main className="flex-1 flex flex-col pt-8 pb-20 px-2 animate-in fade-in duration-500">
           <div className="flex items-center gap-3 mb-6">
              <Bell size={24} className="text-[#FDD835]" />
              <h2 className="text-xl font-black text-white uppercase tracking-widest">Central de Avisos</h2>
           </div>

           {/* Status das Notificações em Segundo Plano */}
           <div className="bg-[#112240] border border-[#233559] p-4 rounded-2xl flex items-center justify-between gap-3 shadow-lg mb-4">
             <div className="flex items-center gap-3">
               <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${
                 isPushSubscribed ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' : 'bg-[#FDD835]/20 text-[#FDD835]'
               }`}>
                 <Bell size={20} />
               </div>
               <div>
                 <h4 className="text-xs font-black text-white uppercase tracking-wider">Avisos com App Fechado</h4>
                 <p className="text-[10px] text-white/50 uppercase mt-0.5">
                   {isPushSubscribed ? 'Notificações no topo da tela ativas' : 'Permita avisos para receber alertas com a tela bloqueada'}
                 </p>
               </div>
             </div>
             {!isPushSubscribed ? (
               <button
                 onClick={handleEnablePushNotifications}
                 className="px-3 py-1.5 bg-[#FDD835] text-black text-[9.5px] font-black uppercase rounded-lg hover:scale-105 active:scale-95 transition-all shadow-md flex-shrink-0"
               >
                 Ativar
               </button>
             ) : (
               <button
                 onClick={() => handleTestBackgroundPush(false)}
                 className="px-2.5 py-1.5 bg-[#1A2B4C] hover:bg-[#233559] text-[#FDD835] text-[9px] font-black uppercase rounded-lg border border-[#FDD835]/30 transition-all flex-shrink-0"
                 title="Testar envio com tela bloqueada"
               >
                 Testar
               </button>
             )}
           </div>

           <div className="space-y-4">
              {appointments.filter(a => a.potentialConflict || a.callAlert).length === 0 ? (
                 <p className="text-white/50 text-xs font-bold uppercase text-center py-10">Nenhum aviso pendente</p>
              ) : (
                appointments.filter(a => a.potentialConflict || a.callAlert).map(app => (
                   <div key={app.id} className="bg-[#112240] border-l-4 border-l-[#EF5350] p-4 rounded-xl flex items-start gap-4">
                      <div className="bg-[#EF5350]/20 p-2 rounded-lg">
                        <Bell size={20} className="text-[#EF5350]" />
                      </div>
                      <div className="flex-1">
                        <h4 className="text-sm font-bold text-white uppercase">{app.title}</h4>
                        <p className="text-[10px] text-white/50 uppercase">{app.date} às {app.time}</p>
                        {app.potentialConflict && <p className="text-[11px] text-[#EF5350] font-bold mt-1">⚠️ Conflito de Horário Potencial</p>}
                        {app.callAlert && <p className="text-[11px] text-[#FDD835] font-bold mt-1">📞 Lembrete de Ligação Ativo</p>}
                      </div>
                   </div>
                ))
              )}
           </div>
        </main>
      ) : activeTab === 'settings' ? (
         <main className="flex-1 flex flex-col pt-8 pb-20 px-2 animate-in fade-in duration-500">
           <div className="flex items-center gap-3 mb-6">
              <Settings size={24} className="text-[#FDD835]" />
              <h2 className="text-xl font-black text-white uppercase tracking-widest">Ajustes</h2>
           </div>
           
           <div className="space-y-6">
             <div className="glass-panel p-5 rounded-2xl border-2 border-white/5">
                <h3 className="text-[11px] font-black text-[#FDD835] uppercase mb-4 tracking-widest">Conta</h3>
                <div className="flex justify-between items-center bg-[#112240] p-4 rounded-xl">
                  <div>
                    <p className="text-sm font-bold text-white uppercase">Plano Pro</p>
                    <p className="text-[10px] text-white/50 uppercase">{isPro ? 'Ativo' : 'Não Assinante'}</p>
                  </div>
                  {!isPro && (
                    <button onClick={() => setIsSubscriptionModalOpen(true)} className="px-4 py-2 bg-[#FDD835] text-black text-[10px] font-black uppercase rounded-lg">Assinar</button>
                  )}
                </div>
              </div>
              
              <div className="glass-panel p-5 rounded-2xl border-2 border-white/5">
                <ThemeSelector currentTheme={currentTheme} onSelectTheme={handleSelectTheme} />
             </div>
             
             <div className="glass-panel p-5 rounded-2xl border-2 border-white/5">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-[11px] font-black text-[#FDD835] uppercase tracking-widest">Avisos no Topo do Celular (Segundo Plano)</h3>
                  <span className={`text-[8.5px] px-2 py-0.5 rounded font-black uppercase tracking-wider ${
                    isPushSubscribed ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'bg-yellow-500/20 text-yellow-300'
                  }`}>
                    {isPushSubscribed ? 'Ativo no Aparelho' : 'Pendente'}
                  </span>
                </div>

                <div className="bg-[#112240] p-4 rounded-xl mb-3 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                  <div>
                    <p className="text-sm font-bold text-white uppercase">Notificações com App Fechado</p>
                    <p className="text-[10px] text-white/50 uppercase">Receba avisos de reuniões e ligações mesmo com celular bloqueado</p>
                  </div>
                  {(!isPushSubscribed || notificationPermission === 'denied') ? (
                    <button 
                      onClick={handleEnablePushNotifications} 
                      className="px-4 py-2 bg-[#FDD835] text-black text-[10px] font-black uppercase rounded-lg hover:scale-105 active:scale-95 transition-all shadow-md flex-shrink-0"
                    >
                      Ativar Notificações
                    </button>
                  ) : (
                    <span className="text-emerald-400 text-xs font-black uppercase flex items-center gap-1">
                      <Check size={14} /> Ativado
                    </span>
                  )}
                </div>

                <div className="bg-[#0A1526] p-3 rounded-xl border border-white/5 flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] font-bold text-white/80 uppercase">Testar Aviso com Celular Bloqueado:</p>
                    <span className="text-[8px] text-[#FDD835] font-mono font-bold bg-[#FDD835]/10 px-1.5 py-0.5 rounded">Disparo em 5s</span>
                  </div>
                  <p className="text-[9px] text-white/50 leading-relaxed">
                    Clique em um botão abaixo, <strong>bloqueie a tela do celular imediatamente</strong> ou saia do navegador. O aviso surgirá no topo em 5 segundos.
                  </p>
                  <div className="flex items-center gap-2 flex-wrap pt-1">
                    <button
                      onClick={() => handleTestBackgroundPush(false)}
                      className="px-3 py-2 bg-[#1A2B4C] hover:bg-[#233559] text-white text-[9.5px] font-black uppercase rounded-lg border border-white/10 transition-all flex items-center gap-1.5 active:scale-95 shadow-sm"
                    >
                      <Bell size={13} className="text-[#FDD835]" />
                      Testar Aviso Push (5s)
                    </button>
                    <button
                      onClick={() => handleTestBackgroundPush(true)}
                      className="px-3 py-2 bg-[#1A2B4C] hover:bg-[#233559] text-[#FDD835] text-[9.5px] font-black uppercase rounded-lg border border-[#FDD835]/30 transition-all flex items-center gap-1.5 active:scale-95 shadow-sm"
                    >
                      <PhoneCall size={13} className="text-[#FDD835]" />
                      Testar Ligação Push (5s)
                    </button>
                  </div>
                </div>

                <div className="mt-3 p-3 bg-white/5 rounded-xl border border-white/10 text-[9px] text-white/60 space-y-1">
                  <p className="font-bold text-[#FDD835] uppercase text-[9.5px]">📱 Como garantir que o celular receba com o app fechado:</p>
                  <p>• <strong>No Android:</strong> Confirme que as notificações do navegador (Chrome) estão permitidas e que o app não está em "Otimização restrita de bateria".</p>
                  <p>• <strong>No iPhone (iOS):</strong> É obrigatório adicionar à Tela de Início (Compartilhar ➔ "Adicionar à Tela de Início") para receber notificações em segundo plano (requer iOS 16.4+).</p>
                  <p>• <strong>Na Vercel:</strong> O Cron Job periódico foi adicionado no <code className="text-[#FDD835]">vercel.json</code> para verificar os lembretes a cada minuto automaticamente.</p>
                </div>
             </div>

             <div className="glass-panel p-5 rounded-2xl border-2 border-white/5">
                <h3 className="text-[11px] font-black text-[#FDD835] uppercase mb-4 tracking-widest">Aplicativo</h3>
                <div className="flex justify-between items-center bg-[#112240] p-4 rounded-xl">
                  <div>
                    <p className="text-sm font-bold text-white uppercase">Instalar no Aparelho</p>
                    <p className="text-[10px] text-white/50 uppercase">Instale com a logo oficial na tela de início</p>
                  </div>
                  <button onClick={handleInstallClick} className="px-4 py-2 bg-[#FDD835] text-black text-[10px] font-black uppercase rounded-lg hover:scale-105 active:scale-95 transition-all shadow-md">
                    Instalar
                  </button>
                </div>
             </div>
             
             <div className="glass-panel p-5 rounded-2xl border-2 border-white/5">
                <h3 className="text-[11px] font-black text-[#FDD835] uppercase mb-4 tracking-widest">Feriados Nacionais</h3>
                <div className="flex justify-between items-center bg-[#112240] p-4 rounded-xl">
                  <div>
                    <p className="text-sm font-bold text-white uppercase">Calendário Oficial</p>
                    <p className="text-[10px] text-white/50 uppercase">Sincronizar feriados brasileiros na agenda</p>
                  </div>
                  <button 
                    onClick={() => {
                      setAppointments(prev => syncHolidaysWithAppointments(prev));
                      alert('Feriados nacionais sincronizados com sucesso na agenda!');
                    }} 
                    className="px-4 py-2 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[10px] font-black uppercase rounded-lg hover:bg-emerald-500/30 active:scale-95 transition-all shadow-md"
                  >
                    Sincronizar
                  </button>
                </div>
             </div>
             
             <div className="glass-panel p-5 rounded-2xl border-2 border-white/5">
                <h3 className="text-[11px] font-black text-[#FDD835] uppercase mb-4 tracking-widest">Suporte</h3>
                <div className="flex justify-between items-center gap-3 bg-[#112240] p-4 rounded-xl">
                  <div>
                    <p className="text-sm font-bold text-white uppercase">Atendimento WhatsApp</p>
                    <p className="text-[10px] text-white/50 uppercase">
                      {rarbInstallationNumber
                        ? `Agendei • Instalação #${rarbInstallationNumber}`
                        : `Agendei • ID ${rarbDeviceId.slice(0, 14)}`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleOpenSupport}
                    disabled={isOpeningSupport}
                    className="px-4 py-2 bg-[#1A2B4C] border border-[#FDD835]/40 text-[#FDD835] hover:bg-[#FDD835] hover:text-black text-[10px] font-black uppercase rounded-lg transition-all shadow-md flex items-center gap-1.5 flex-shrink-0 disabled:opacity-60"
                  >
                    <MessageCircle size={13} />
                    <span>{isOpeningSupport ? 'Abrindo...' : 'Suporte'}</span>
                  </button>
                </div>
             </div>

             <div className="glass-panel p-5 rounded-2xl border-2 border-red-500/20">
                <h3 className="text-[11px] font-black text-red-500 uppercase mb-4 tracking-widest">Zona de Perigo</h3>
                <button onClick={() => setDeleteConfirmation({ type: 'all_data', id: 'global' })} className="w-full py-4 bg-red-500/10 text-red-500 border border-red-500/30 rounded-xl text-xs font-black uppercase tracking-widest hover:bg-red-500 hover:text-white transition-all">Apagar Todos os Dados</button>
             </div>
           </div>
        </main>
      ) : null}

      {activeReminder && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center p-6 animate-in fade-in duration-300">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setActiveReminder(null)}></div>
          <div className="bg-[#1A2B4C] rounded-[2.5rem] p-10 w-full max-w-sm relative shadow-2xl border-t-8 border-t-[#FDD835] text-center">
            <div className="w-20 h-20 bg-[#FDD835]/10 rounded-full flex items-center justify-center mx-auto mb-6">
              <Bell size={32} className="text-[#FDD835] animate-bounce" />
            </div>
            <h3 className="text-2xl font-black uppercase text-white mb-2">Lembrete</h3>
            <p className="text-blue-200 text-sm font-medium mb-6">
              O compromisso <strong className="text-[#FDD835]">{activeReminder.title}</strong> começa em {activeReminder.timeStr}!
            </p>
            <button 
              onClick={() => setActiveReminder(null)}
              className="w-full bg-[#FDD835] py-4 rounded-2xl text-[11px] font-black uppercase tracking-widest text-black shadow-lg hover:bg-white transition-all"
            >
              Entendi
            </button>
          </div>
        </div>
      )}

      {incomingCall && (
        <div className="fixed inset-0 z-[1500] flex flex-col p-6 animate-in slide-in-from-bottom-full duration-500 bg-[#0F172A] shadow-2xl">
          <div className="flex-1 flex flex-col items-center justify-center pt-20">
            <div className="w-32 h-32 bg-[#FDD835]/20 rounded-full flex items-center justify-center mb-8 relative">
              <div className="absolute inset-0 bg-[#FDD835]/20 rounded-full animate-ping"></div>
              <div className="w-24 h-24 bg-[#D4AF37] rounded-full flex items-center justify-center relative z-10 shadow-[0_0_40px_rgba(212,175,55,0.4)]">
                 <PhoneCall size={40} className="text-[#1A2B4C] animate-pulse" />
              </div>
            </div>
            <h2 className="text-3xl font-black text-white text-center mb-2 px-4 shadow-sm">{incomingCall.app.title}</h2>
            <p className="text-xl text-[#FDD835] font-semibold mb-2">Começa em {incomingCall.timeStr}</p>
            <p className="text-blue-200 text-sm mb-12">Chamada de Alerta - Agendei</p>
          </div>
          
          <div className="pb-16 flex justify-around px-8">
            <button 
              onClick={() => setIncomingCall(null)}
              className="w-20 h-20 bg-red-500 rounded-full flex flex-col items-center justify-center shadow-lg hover:bg-red-600 transition-transform active:scale-95 text-white"
            >
              <PhoneCall size={28} className="rotate-[135deg] mb-1" />
              <span className="text-[10px] uppercase font-bold tracking-wider">Recusar</span>
            </button>
            <button 
              onClick={() => {
                setIncomingCall(null);
                setActiveTab('reports');
              }}
              className="w-20 h-20 bg-green-500 rounded-full flex flex-col items-center justify-center shadow-lg hover:bg-green-600 transition-transform active:scale-95 animate-bounce text-white pt-1"
            >
              <PhoneCall size={28} className="mb-1" />
              <span className="text-[10px] uppercase font-bold tracking-wider">Aceitar</span>
            </button>
          </div>
        </div>
      )}

      {isManualModalOpen && (
        <div className="fixed inset-0 z-[500] flex items-center justify-center p-4 sm:p-6 animate-in fade-in duration-300">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setIsManualModalOpen(false)}></div>
          <div className="bg-[#1A2B4C] rounded-[2rem] sm:rounded-[2.5rem] p-6 sm:p-10 w-full max-w-sm relative shadow-2xl border-t-8 border-t-[#D4AF37] max-h-[90vh] overflow-y-auto custom-scrollbar">
            <h3 className="text-xl sm:text-2xl font-black uppercase text-white mb-6 sm:mb-8">{editingAppointment ? 'Editar' : 'Novo'} Compromisso</h3>
            
            {!editingAppointment && (
              <div className="mb-8 p-4 bg-[#FDD835]/5 rounded-2xl border border-[#FDD835]/20">
                <p className="text-[10px] font-black text-[#FDD835] uppercase tracking-widest text-center mb-2">Ou agende por voz:</p>
                <p className="text-[9px] text-white/60 text-center mb-4 italic">Dica: Diga o horário e o compromisso (ex: "Reunião às 14h")</p>
                <VoiceAssistant 
                  onAddAppointment={(app) => {
                    handleAddAppointment(app);
                    setIsManualModalOpen(false);
                    return true;
                  }}
                  onLiveUpdate={(partial) => {
                    setManualForm((prev) => ({
                      ...prev,
                      title: partial.title ? partial.title.toUpperCase() : prev.title,
                      date: partial.date || prev.date,
                      time: partial.time || prev.time,
                      duration: typeof partial.duration === 'number' ? partial.duration : prev.duration,
                      category: partial.category || prev.category,
                      location: partial.location ? partial.location.toUpperCase() : prev.location,
                      description: partial.description ? partial.description.toUpperCase() : prev.description,
                    }));
                  }}
                  appointments={appointments} 
                  currentSelectedDate={selectedDate} 
                  selectedLanguage={selectedLang}
                  isInsideModal={true}
                />
              </div>
            )}

            <form onSubmit={handleManualSave} className="space-y-6">
              <div className="space-y-2">
                <label className="text-[9px] font-black text-blue-200 uppercase tracking-widest ml-1">O que será feito?</label>
                <input 
                  autoFocus 
                  type="text" 
                  placeholder="EX: REUNIÃO DE VENDAS" 
                  className="w-full bg-[#1A2B4C] border-2 border-[#233559] rounded-2xl px-6 py-4 text-xs font-bold text-white focus:border-[#FDD835] outline-none transition-all" 
                  value={manualForm.title} 
                  onChange={e => setManualForm({...manualForm, title: e.target.value.toUpperCase()})} 
                  required 
                />
              </div>
              <div className="grid grid-cols-2 gap-5">
                <div className="space-y-2">
                   <label className="text-[9px] font-black text-blue-200 uppercase tracking-widest ml-1">Data</label>
                   <input type="date" className="w-full bg-[#1A2B4C] border-2 border-[#233559] rounded-2xl px-6 py-4 text-xs font-bold text-white uppercase" value={manualForm.date} onChange={e => setManualForm({...manualForm, date: e.target.value})} required />
                </div>
                <div className="space-y-2">
                   <label className="text-[9px] font-black text-blue-200 uppercase tracking-widest ml-1">Hora</label>
                   <input type="time" className="w-full bg-[#1A2B4C] border-2 border-[#233559] rounded-2xl px-6 py-4 text-xs font-bold text-white" value={manualForm.time} onChange={e => setManualForm({...manualForm, time: e.target.value})} required />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-5">
                <div className="space-y-2">
                   <label className="text-[9px] font-black text-blue-200 uppercase tracking-widest ml-1">Duração</label>
                   <input type="number" placeholder="MIN" className="w-full bg-[#1A2B4C] border-2 border-[#233559] rounded-2xl px-6 py-4 text-xs font-bold text-white" value={manualForm.duration} onChange={e => setManualForm({...manualForm, duration: parseInt(e.target.value) || 0})} />
                </div>
                <div className="space-y-2">
                   <label className="text-[9px] font-black text-blue-200 uppercase tracking-widest ml-1">Categoria</label>
                   <select className="w-full bg-[#1A2B4C] border-2 border-[#233559] rounded-2xl px-6 py-4 text-xs font-bold text-white appearance-none" value={manualForm.category} onChange={e => setManualForm({...manualForm, category: e.target.value})}>
                     <option value="Geral">GERAL</option>
                     <option value="Reunião">REUNIÃO</option>
                     <option value="Visita">VISITA</option>
                     <option value="Agenda">AGENDA</option>
                     <option value="Saúde">SAÚDE</option>
                     <option value="Trabalho">TRABALHO</option>
                     <option value="Pessoal">PESSOAL</option>
                     <option value="Urgente">URGENTE</option>
                   </select>
                </div>
              </div>

              <div className="space-y-2">
                 <label className="text-[9px] font-black text-blue-200 uppercase tracking-widest ml-1">Local</label>
                 <input type="text" placeholder="EX: QG, GOOGLE MEET" className="w-full bg-[#1A2B4C] border-2 border-[#233559] rounded-2xl px-6 py-4 text-xs font-bold text-white uppercase" value={manualForm.location} onChange={e => setManualForm({...manualForm, location: e.target.value})} />
              </div>
              <div className="space-y-2">
                <label className="text-[9px] font-black text-blue-200 uppercase tracking-widest ml-1">Pautas da Reunião (Opcional)</label>
                <textarea 
                  placeholder="EX: DISCUTIR METAS, APROVAR ORÇAMENTO..." 
                  className="w-full bg-[#1A2B4C] border-2 border-[#233559] rounded-2xl px-6 py-4 text-xs font-bold text-white focus:border-[#FDD835] outline-none transition-all resize-none h-24" 
                  value={manualForm.description} 
                  onChange={e => setManualForm({...manualForm, description: e.target.value.toUpperCase()})} 
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between ml-1">
                  <label className="text-[9px] font-black text-blue-200 uppercase tracking-widest flex items-center gap-1">
                    <Bell size={11} /> Antecedência dos Avisos (Push e Ligação)
                  </label>
                  <span className="text-[8px] text-[#FDD835] font-black tracking-wider uppercase bg-[#FDD835]/15 px-2 py-0.5 rounded border border-[#FDD835]/30">
                    24h, 2h e 1h Pré-Programados
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { value: 1440, label: '24 HORAS', badge: 'PADRÃO' },
                    { value: 120, label: '2 HORAS', badge: 'PADRÃO' },
                    { value: 60, label: '1 HORA', badge: 'PADRÃO' }
                  ].map(opt => {
                    const isActive = (manualForm.reminders || []).includes(opt.value);
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          setManualForm(prev => {
                            const curr = prev.reminders || [];
                            return {
                              ...prev,
                              reminders: isActive 
                                ? curr.filter(r => r !== opt.value) 
                                : [...curr, opt.value].sort((a,b) => b - a)
                            };
                          });
                        }}
                        className={`py-2.5 px-2 rounded-xl text-[9px] font-black uppercase transition-all flex flex-col items-center justify-center gap-0.5 ${
                          isActive 
                            ? 'bg-[#FDD835] text-black shadow-md border border-[#FDD835]' 
                            : 'bg-[#112240] text-slate-300 border border-[#233559] hover:border-[#FDD835]/50'
                        }`}
                      >
                        <span className="leading-tight">{opt.label}</span>
                        <span className={`text-[7px] font-bold ${isActive ? 'text-black/80' : 'text-white/70'}`}>{opt.badge}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              
              <div className="space-y-2">
                <label className="text-[9px] font-black text-blue-200 uppercase tracking-widest ml-1 flex items-center gap-1">
                  <PhoneCall size={10} /> Alerta de Ligação
                </label>
                <button
                  type="button"
                  onClick={() => setManualForm(prev => ({ ...prev, callAlert: !prev.callAlert }))}
                  className={`w-full py-3 rounded-xl border-2 flex items-center justify-center gap-2 text-[10px] font-bold uppercase transition-all ${
                    manualForm.callAlert 
                      ? 'border-[#EF5350] bg-[#EF5350]/10 text-[#EF5350]' 
                      : 'border-[#233559] bg-[#1A2B4C] text-white/85 hover:border-[#FDD835]/50'
                  }`}
                >
                  <PhoneCall size={14} className={manualForm.callAlert ? 'animate-pulse' : ''} />
                  {manualForm.callAlert ? 'Ligação Ativa nos Avisos Programados' : 'Simular Ligação nos Avisos Programados'}
                </button>
                <p className="text-[8.5px] text-white/50 ml-1 italic leading-tight">
                  Quando ativado, o aplicativo simula chamada de voz no horário dos avisos programados (24h, 2h ou 1h).
                </p>
              </div>
              
              <div className="flex flex-col gap-3 pt-4">
                <button type="submit" className="w-full bg-[#FDD835] py-5 rounded-2xl text-[11px] font-black uppercase tracking-widest text-black shadow-lg hover:bg-[#233559] hover:text-white transition-all">Salvar Alterações</button>
                {editingAppointment && (
                  <button type="button" onClick={() => handleDeleteAppointment(null, editingAppointment.id)} className="w-full bg-[#1A2B4C] border-2 border-red-500/40 py-4 rounded-2xl text-[9px] font-black uppercase tracking-widest text-red-500 hover:bg-red-500/20 transition-all flex items-center justify-center gap-2">
                    <Trash2 size={14} /> Excluir ou Cancelar
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {isSubscriptionModalOpen && (
        <div className="fixed inset-0 z-[500] flex items-center justify-center p-4 sm:p-6 animate-in fade-in duration-300">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setIsSubscriptionModalOpen(false)}></div>
          <div className="bg-[#1A2B4C] rounded-[2rem] sm:rounded-[2.5rem] p-6 sm:p-10 w-full max-w-sm relative shadow-2xl border-t-8 border-t-[#FDD835] text-center">
            <div className="w-20 h-20 bg-[#FDD835]/10 rounded-full flex items-center justify-center mx-auto mb-6">
              <Sparkles size={32} className="text-[#FDD835]" />
            </div>
            <h3 className="text-2xl font-black uppercase text-white mb-2">Plano Pro</h3>
            <p className="text-blue-200 text-sm font-medium mb-6">
              Desbloqueie todos os recursos e remova os anúncios.
            </p>
            
            <div className="bg-[#0A1931] rounded-2xl p-6 mb-8 border-2 border-[#FDD835]/30">
              <div className="text-[10px] font-black text-[#FDD835] uppercase tracking-widest mb-1">Assinatura Mensal</div>
              <div className="text-4xl font-black text-white">R$ 9,90</div>
              <div className="text-[10px] text-white/40 font-bold mt-1">COBRADO MENSALMENTE</div>
              
              <ul className="mt-6 space-y-3 text-left">
                <li className="flex items-center gap-2 text-[10px] font-bold text-white uppercase">
                  <Check size={12} className="text-[#FDD835]" /> Gravações Ilimitadas
                </li>
                <li className="flex items-center gap-2 text-[10px] font-bold text-white uppercase">
                  <Check size={12} className="text-[#FDD835]" /> Sem Anúncios
                </li>
                <li className="flex items-center gap-2 text-[10px] font-bold text-white uppercase">
                  <Check size={12} className="text-[#FDD835]" /> Suporte Prioritário
                </li>
              </ul>
            </div>

            <div className="flex flex-col gap-3">
              <button 
                onClick={() => {
                  setIsPro(true);
                  setIsSubscriptionModalOpen(false);
                  alert('Parabéns! Você agora é um usuário PRO.');
                }}
                className="w-full bg-[#FDD835] py-5 rounded-2xl text-[11px] font-black uppercase tracking-widest text-black shadow-lg hover:bg-white transition-all"
              >
                Assinar Agora
              </button>
              <button 
                onClick={() => setIsSubscriptionModalOpen(false)}
                className="w-full py-2 text-[9px] font-black uppercase tracking-widest text-white/40 hover:text-white transition-all"
              >
                Talvez mais tarde
              </button>
            </div>
          </div>
        </div>
      )}

      {(activeAppointment || selectedReport) && (
        <div className="fixed inset-0 z-[450] flex items-end sm:items-center justify-center p-0 sm:p-4 pb-0 sm:pb-8 animate-in slide-in-from-bottom duration-500">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-md" onClick={() => { setActiveAppointmentId(null); setSelectedReport(null); }}></div>
          <div className="w-full max-w-lg bg-[#1A2B4C] rounded-t-[2.5rem] sm:rounded-[3rem] p-6 sm:p-10 max-h-[90vh] sm:max-h-[85vh] overflow-y-auto custom-scrollbar relative shadow-2xl border-t-8 border-t-[#0F52BA]">
            <div className="absolute top-4 sm:top-8 right-4 sm:right-8 flex items-center gap-2 z-10">
              {activeAppointment && !selectedReport && (
                <button onClick={(e) => handleDeleteAppointment(e, activeAppointment.id)} className="p-3 bg-red-50 rounded-2xl text-red-500 hover:text-red-700 hover:bg-red-100 transition-all" title="Excluir Compromisso"><Trash2 size={20}/></button>
              )}
              <button onClick={() => { setActiveAppointmentId(null); setSelectedReport(null); }} className="p-3 bg-[#1A2B4C] rounded-2xl text-blue-300 hover:text-red-500 transition-all"><X size={20}/></button>
            </div>
            
            {activeAppointment && !selectedReport && (
              <MeetingManager 
                activeAppointment={activeAppointment} 
                onReportGenerated={handleReportGenerated} 
                selectedLanguage={selectedLang} 
                onTimerUpdate={(time) => setRecordingTimer(prev => prev ? {...prev, time} : null)}
                onRecordingStateChange={(isRecording) => setRecordingTimer(isRecording ? {id: activeAppointment.id, time: 0, isRecording: true} : null)}
              />
            )}

            {selectedReport && (
              <div className="space-y-8 pt-2 text-white">
                <header className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-black text-[#FDD835] tracking-[0.25em] uppercase bg-[#FDD835]/10 border border-[#FDD835]/30 px-3.5 py-1.5 rounded-full inline-block">
                      Memória do Registro Executivo da Reunião
                    </span>
                    <div className="flex items-center gap-2">
                      <button onClick={() => handleShareReport(selectedReport)} className="p-3 bg-[#1A2B4C] rounded-xl text-white hover:bg-[#FDD835] hover:text-black transition-all" title="Compartilhar"><Share2 size={18}/></button>
                      <button onClick={(e) => handleDeleteReport(e, selectedReport.appointmentId)} className="p-3 bg-[#1A2B4C] rounded-xl text-orange-400 hover:text-orange-600 hover:bg-orange-50 transition-all" title="Excluir apenas a Ata"><Trash2 size={18}/></button>
                      <button onClick={(e) => handleDeleteAppointment(e, selectedReport.appointmentId)} className="p-3 bg-red-50 rounded-xl text-red-500 hover:text-red-700 hover:bg-red-100 transition-all" title="Excluir Compromisso e Ata"><X size={18}/></button>
                    </div>
                  </div>
                  <h2 className="text-2xl sm:text-3xl font-black text-white uppercase leading-tight pr-16 sm:pr-0">
                    {appointments.find(a => a.id === selectedReport.appointmentId)?.title}
                  </h2>
                </header>

                <div className="space-y-6">
                  <div className="bg-[#1A2B4C] p-5 sm:p-8 rounded-[2rem] sm:rounded-[2.5rem] border-2 border-[#FDD835]/20 text-[13px] sm:text-[15px] text-blue-100 leading-relaxed shadow-inner markdown-body">
                    <Markdown>{getFormattedReportText(selectedReport)}</Markdown>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2">
                   <button 
                     onClick={() => {
                       navigator.clipboard.writeText(getFormattedReportText(selectedReport)).catch(e => console.error("Clipboard error:", e));
                       alert('Memória do registro executivo copiada com sucesso!');
                     }} 
                     className="py-3.5 sm:py-4 px-3 bg-[#1A2B4C] rounded-2xl text-[10px] font-black uppercase text-white border border-[#233559] hover:bg-[#233559] transition-all flex items-center justify-center gap-1.5 active:scale-95 shadow-sm"
                     title="Copiar texto completo"
                   >
                     <span>Copiar Tudo</span>
                   </button>
                   
                   <button 
                     onClick={() => handleDownloadPDF(selectedReport)} 
                     className="py-3.5 sm:py-4 px-3 bg-[#FDD835] rounded-2xl text-[10px] font-black uppercase text-black shadow-lg hover:bg-[#ffe566] transition-all flex items-center justify-center gap-1.5 active:scale-95"
                     title="Baixar em PDF oficial"
                   >
                     <Download size={15} /> 
                     <span>Baixar PDF</span>
                   </button>

                   <button 
                     onClick={() => handleDownloadWord(selectedReport)} 
                     className="py-3.5 sm:py-4 px-3 bg-[#2563EB] rounded-2xl text-[10px] font-black uppercase text-white shadow-lg hover:bg-[#1d4ed8] transition-all flex items-center justify-center gap-1.5 active:scale-95"
                     title="Baixar em Word para editar e corrigir"
                   >
                     <FileText size={15} /> 
                     <span>Baixar Word</span>
                   </button>

                   <button 
                     onClick={() => handleShareReport(selectedReport)} 
                     className="py-3.5 sm:py-4 px-3 bg-[#0A1931] rounded-2xl text-[10px] font-black uppercase text-white border border-white/10 hover:border-[#FDD835] transition-all flex items-center justify-center gap-1.5 active:scale-95 shadow-sm"
                     title="Enviar ou Compartilhar"
                   >
                     <Share2 size={15} /> 
                     <span>Enviar</span>
                   </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {deleteConfirmation && (
        <div className="fixed inset-0 z-[600] flex items-center justify-center p-6 animate-in fade-in duration-300">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setDeleteConfirmation(null)}></div>
          <div className="bg-[#1A2B4C] rounded-[2.5rem] p-10 w-full max-w-sm relative shadow-2xl border-t-8 border-t-red-500 text-center">
            <div className="w-20 h-20 bg-red-50 rounded-full flex items-center justify-center mx-auto mb-6">
              <Trash2 size={32} className="text-red-500" />
            </div>
            <h3 className="text-2xl font-black uppercase text-white mb-4">Confirmar Exclusão</h3>
            <p className="text-[14px] font-bold text-white/85 mb-8">
              {deleteConfirmation.type === 'appointment' 
                ? 'Deseja realmente excluir este compromisso e todos os seus dados?' 
                : deleteConfirmation.type === 'report'
                  ? 'Deseja realmente excluir a ata desta reunião? O compromisso será mantido.'
                  : deleteConfirmation.type === 'all_data'
                    ? 'Deseja realmente APAGAR TODOS OS DADOS da sua agenda? Esta ação não pode ser desfeita.'
                    : 'Deseja realmente desativar o espelhamento? O link atual parará de funcionar.'}
            </p>
            <div className="flex flex-col gap-3">
              <button onClick={confirmDeletion} className="w-full bg-red-500 py-5 rounded-2xl text-[11px] font-black uppercase tracking-widest text-white shadow-lg hover:bg-red-600 transition-all">
                Sim, Excluir
              </button>
              <button onClick={() => setDeleteConfirmation(null)} className="w-full bg-[#1A2B4C] py-4 rounded-2xl text-[11px] font-black uppercase tracking-widest text-white hover:bg-[#1A2B4C] transition-all">
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {isMirrorModalOpen && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center p-6 animate-in fade-in duration-300">
          <div className="absolute inset-0 bg-black/80 backdrop-blur-md" onClick={() => setIsMirrorModalOpen(false)}></div>
          <div className="bg-[#112240] rounded-[2.5rem] p-8 w-full max-w-sm relative shadow-2xl border border-[#FDD835]/30 text-center overflow-hidden">
            <div className="absolute top-0 left-0 w-full h-1 bg-[#FDD835]"></div>
            
            <div className="w-20 h-20 bg-[#FDD835]/10 rounded-full flex items-center justify-center mx-auto mb-6">
              <Monitor size={36} className="text-[#FDD835]" />
            </div>
            
            <h3 className="text-2xl font-black uppercase text-white mb-2 tracking-tighter">Espelhamento</h3>
            <p className="text-[11px] font-bold text-white/50 mb-8 uppercase tracking-widest leading-relaxed">
              Compartilhe sua agenda em tempo real com executivos e diretores. Eles podem inclusive instalar um atalho exclusivo no celular para abrir direto no espelhamento.
            </p>

            {!mirrorId ? (
              <button 
                onClick={enableMirroring}
                className="w-full bg-[#FDD835] py-5 rounded-2xl text-[11px] font-black uppercase tracking-widest text-black shadow-lg hover:scale-105 active:scale-95 transition-all"
              >
                Ativar Espelhamento
              </button>
            ) : (
              <div className="space-y-4">
                <div className="bg-[#0A1931] p-4 rounded-xl border border-white/5 text-left mb-6">
                  <p className="text-[9px] font-black text-[#FDD835] uppercase mb-1 tracking-widest">Link de Acesso</p>
                  <p className="text-[10px] text-white/40 break-all font-mono">{`${window.location.origin}/mirror/${mirrorId}`}</p>
                </div>
                
                <div className="grid grid-cols-2 gap-3">
                  <button 
                    onClick={() => {
                      navigator.clipboard.writeText(`${window.location.origin}/mirror/${mirrorId}`).catch(e => console.error(e));
                      alert("Link copiado!");
                    }}
                    className="bg-white/5 py-4 rounded-xl text-[9px] font-black uppercase tracking-widest text-white border border-white/10 hover:bg-white/10"
                  >
                    Copiar Link
                  </button>
                  <button 
                    onClick={syncAllToFirestore}
                    className="bg-blue-500/20 border border-blue-500/30 py-4 rounded-xl text-[9px] font-black uppercase tracking-widest text-blue-400 hover:bg-blue-500/30"
                  >
                    Sincronizar
                  </button>
                </div>
                
                <button 
                  onClick={() => {
                    if (navigator.share) {
                      navigator.share({
                        title: 'Agendei - Espelhamento Executivo',
                        text: 'Acompanhe minha agenda em tempo real no AGENDEI. Você pode instalar o atalho na tela do seu celular para acompanhar diretamente!',
                        url: `${window.location.origin}/mirror/${mirrorId}`
                      }).catch(e => console.error("Share error:", e));
                    }
                  }}
                  className="w-full bg-[#FDD835] py-4 rounded-xl text-[9px] font-black uppercase tracking-widest text-black shadow-md hover:scale-105"
                >
                  Enviar Link para WhatsApp
                </button>
                
                <button 
                  onClick={() => setDeleteConfirmation({ type: 'mirror', id: 'mirror' })}
                  className="w-full mt-4 py-3 text-[9px] font-black uppercase text-red-500/50 hover:text-red-500 transition-colors"
                >
                  Desativar Serviço
                </button>
              </div>
            )}
            
            <button 
              onClick={() => setIsMirrorModalOpen(false)}
              className="mt-6 text-[10px] font-black text-white/30 uppercase tracking-widest hover:text-white"
            >
              Fechar
            </button>
          </div>
        </div>
      )}

      {isCalendarDayOpen && (
        <DayCardsFullscreenModal
          selectedDate={selectedDate}
          appointments={selectedDayRegularAppointments}
          allAppointments={appointments}
          selectedDayHoliday={selectedDayHoliday}
          selectedLanguage={selectedLang}
          recordingTimer={recordingTimer}
          now={statusNow}
          onClose={() => setIsCalendarDayOpen(false)}
          onSelectDate={(d) => setSelectedDate(d)}
          onOpenAppointment={(app) => {
            if (app.hasReport) {
              setSelectedReport(reports.find((r) => r.appointmentId === app.id) || null);
            } else {
              setActiveAppointmentId(app.id);
            }
          }}
          onShareAppointment={handleShareAppointment}
          onEditAppointment={openEditModal}
          onDeleteAppointment={handleDeleteAppointment}
          onCreateNew={openCreateModal}
        />
      )}

      <RarbCodingLogo />

      {/* Bottom Navigation */}
      <nav className="fixed bottom-0 left-0 right-0 bg-black border-t border-white/10 pb-6 pt-3 px-8 flex justify-between items-center z-50 max-w-2xl mx-auto">
        <button onClick={() => setActiveTab('home')} className={`flex flex-col items-center gap-1 transition-colors ${activeTab === 'home' ? 'text-[#FDD835]' : 'text-[#9E9E9E] hover:text-white'}`}>
          <Home size={28} strokeWidth={2.5} />
          <span className="text-[11px] font-bold">Início</span>
        </button>
        <button onClick={() => setActiveTab('agenda')} className={`flex flex-col items-center gap-1 transition-colors ${activeTab === 'agenda' ? 'text-[#FDD835]' : 'text-[#9E9E9E] hover:text-white'}`}>
          <CalendarIcon size={28} strokeWidth={2.5} />
          <span className="text-[11px] font-bold">Agenda</span>
        </button>
        <button onClick={() => setActiveTab('history')} className={`flex flex-col items-center gap-1 transition-colors ${activeTab === 'history' ? 'text-[#FDD835]' : 'text-[#9E9E9E] hover:text-white'}`}>
          <Clock size={28} strokeWidth={2.5} />
          <span className="text-[11px] font-bold">Histórico</span>
        </button>
        <button onClick={() => setActiveTab('alerts')} className={`flex flex-col items-center gap-1 transition-colors ${activeTab === 'alerts' ? 'text-[#FDD835]' : 'text-[#9E9E9E] hover:text-white'}`}>
          <Bell size={28} strokeWidth={2.5} />
          <span className="text-[11px] font-bold">Avisos</span>
        </button>
        <button onClick={() => setActiveTab('settings')} className={`flex flex-col items-center gap-1 transition-colors ${activeTab === 'settings' ? 'text-[#FDD835]' : 'text-[#9E9E9E] hover:text-white'}`}>
          <Settings size={28} strokeWidth={2.5} />
          <span className="text-[11px] font-bold">Ajustes</span>
        </button>
      </nav>
    </div>
    </>
  );
};

export default App;
