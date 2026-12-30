import React, { useEffect, useState } from 'react';
import {
  User,
  Mail,
  Phone,
  ShieldCheck,
  RefreshCw,
  ArrowLeft,
  MessageCircle,
  Smartphone,
} from 'lucide-react';
import {
  detectDeviceInfo,
  requestRegistrationCode,
  verifyRegistrationCode,
  type RarbUserRegistration,
} from '../utils/rarbConnect';
import { RarbCodingLogo } from './RarbCodingLogo';

interface RegistrationModalProps {
  topInstallBanner?: React.ReactNode;
  onRegistered: (
    registration: RarbUserRegistration,
    meta: { allowed?: boolean; reason?: string | null; installation_number?: number | null }
  ) => void;
  onOpenSupport: () => void;
  isOpeningSupport: boolean;
}

const formatPhoneInput = (raw: string): string => {
  const digits = raw.replace(/\D/g, '').slice(0, 11);
  if (digits.length <= 2) return digits ? `(${digits}` : '';
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
};

const formatCountdown = (seconds: number): string => {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

export const RegistrationModal: React.FC<RegistrationModalProps> = ({
  topInstallBanner,
  onRegistered,
  onOpenSupport,
  isOpeningSupport,
}) => {
  const [step, setStep] = useState<'form' | 'code'>('form');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [emailMasked, setEmailMasked] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [expiresIn, setExpiresIn] = useState(0);
  const [resendIn, setResendIn] = useState(0);

  const deviceInfo = detectDeviceInfo();

  useEffect(() => {
    if (step !== 'code') return;
    if (expiresIn <= 0 && resendIn <= 0) return;

    const timer = window.setInterval(() => {
      setExpiresIn((prev) => (prev > 0 ? prev - 1 : 0));
      setResendIn((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);

    return () => window.clearInterval(timer);
  }, [step, expiresIn, resendIn]);

  const handleRequestCode = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    setInfo(null);

    const cleanName = name.replace(/\s+/g, ' ').trim();
    const cleanEmail = email.trim().toLowerCase();
    const phoneDigits = phone.replace(/\D/g, '');

    if (cleanName.length < 3) {
      setError('Digite seu nome completo.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      setError('Digite um e-mail válido.');
      return;
    }
    if (phoneDigits.length < 10) {
      setError('Digite seu número de celular com DDD.');
      return;
    }

    setIsSending(true);
    const result = await requestRegistrationCode({
      name: cleanName,
      email: cleanEmail,
      phone,
    });
    setIsSending(false);

    if (!result.ok) {
      if (typeof result.resendAfterSeconds === 'number' && result.resendAfterSeconds > 0) {
        setResendIn(result.resendAfterSeconds);
      }
      setError(result.error || 'Não foi possível enviar o código agora.');
      return;
    }

    setEmail(cleanEmail);
    setEmailMasked(result.emailMasked || cleanEmail);
    setExpiresIn(result.expiresInSeconds ?? 600);
    setResendIn(result.resendAfterSeconds ?? 60);
    setCode('');
    setStep('code');
    setInfo('Código enviado! Confira sua caixa de entrada e a pasta de spam.');
  };

  const handleConfirmCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);

    const digits = code.replace(/\D/g, '').slice(0, 6);
    if (digits.length !== 6) {
      setError('Digite os 6 números do código enviado para o seu e-mail.');
      return;
    }

    setIsVerifying(true);
    const result = await verifyRegistrationCode({
      email: email.trim().toLowerCase(),
      code: digits,
    });
    setIsVerifying(false);

    if (!result.ok || !result.registration) {
      setError(result.error || 'Código inválido ou expirado.');
      return;
    }

    onRegistered(result.registration, {
      allowed: result.allowed,
      reason: result.reason,
      installation_number: result.installation_number,
    });
  };

  return (
    <div className="fixed inset-0 z-[5100] bg-[#0A1931] flex flex-col items-center justify-start sm:justify-center p-5 overflow-y-auto gap-4">
      {topInstallBanner && (
        <div className="w-full max-w-sm shrink-0">
          {topInstallBanner}
        </div>
      )}

      <div className="w-full max-w-sm bg-[#112240] border-2 border-[#FDD835]/50 rounded-[2rem] p-7 shadow-2xl text-center space-y-5">
        <div className="w-16 h-16 bg-[#1A2B4C] border-2 border-[#FDD835] rounded-full flex items-center justify-center mx-auto text-[#FDD835]">
          {step === 'form' ? <User size={28} /> : <ShieldCheck size={28} />}
        </div>

        <div>
          <h1 className="text-[28px] font-black text-[#FDD835] tracking-tight leading-none">
            AGENDEI
          </h1>
          <h2 className="text-lg font-black text-white uppercase tracking-tight mt-2">
            {step === 'form' ? 'Cadastro Inicial' : 'Confirmar E-mail'}
          </h2>
          <p className="text-xs text-white/80 mt-2 leading-relaxed">
            {step === 'form'
              ? 'Preencha seus dados para liberar o Agendei neste aparelho. Enviaremos um código de confirmação para o seu e-mail.'
              : `Digite o código de 6 dígitos enviado para ${emailMasked || email}.`}
          </p>
        </div>

        <div className="bg-[#0A1931] border border-[#233559] rounded-xl px-3 py-2 text-[10px] font-bold text-white/80 uppercase tracking-wider flex items-center justify-center gap-2">
          <Smartphone size={13} className="text-[#FDD835] shrink-0" />
          <span className="truncate">
            {deviceInfo.device_model} • {deviceInfo.device_os}
          </span>
        </div>

        {step === 'form' ? (
          <form onSubmit={handleRequestCode} className="space-y-3 text-left">
            <div>
              <label className="block text-[10px] font-black text-white uppercase tracking-widest ml-1 mb-1">
                Nome completo
              </label>
              <div className="relative">
                <User size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#FDD835]/80" />
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Seu nome completo"
                  autoComplete="name"
                  required
                  className="w-full bg-[#1A2B4C] border-2 border-[#233559] focus:border-[#FDD835] rounded-xl pl-10 pr-4 py-3 text-sm font-bold text-white placeholder:text-white/35 outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-[10px] font-black text-white uppercase tracking-widest ml-1 mb-1">
                E-mail
              </label>
              <div className="relative">
                <Mail size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#FDD835]/80" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="voce@exemplo.com"
                  autoComplete="email"
                  inputMode="email"
                  required
                  className="w-full bg-[#1A2B4C] border-2 border-[#233559] focus:border-[#FDD835] rounded-xl pl-10 pr-4 py-3 text-sm font-bold text-white placeholder:text-white/35 outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-[10px] font-black text-white uppercase tracking-widest ml-1 mb-1">
                Número de celular
              </label>
              <div className="relative">
                <Phone size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#FDD835]/80" />
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(formatPhoneInput(e.target.value))}
                  placeholder="(00) 00000-0000"
                  autoComplete="tel"
                  inputMode="tel"
                  required
                  className="w-full bg-[#1A2B4C] border-2 border-[#233559] focus:border-[#FDD835] rounded-xl pl-10 pr-4 py-3 text-sm font-bold text-white placeholder:text-white/35 outline-none"
                />
              </div>
            </div>

            {error && (
              <p className="text-[11px] font-bold text-[#EF5350] leading-snug pt-0.5">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={isSending}
              className="w-full py-3.5 mt-1 bg-[#FDD835] text-black font-black uppercase text-xs tracking-widest rounded-xl shadow-lg hover:brightness-110 active:scale-95 transition-all disabled:opacity-60"
            >
              {isSending ? 'Enviando código...' : 'Enviar código no e-mail'}
            </button>
          </form>
        ) : (
          <form onSubmit={handleConfirmCode} className="space-y-3 text-left">
            <div>
              <div className="flex items-center justify-between mb-1 ml-1 mr-1">
                <label className="text-[10px] font-black text-white uppercase tracking-widest">
                  Código de confirmação
                </label>
                <span
                  className={`text-[10px] font-black uppercase tracking-wider ${
                    expiresIn > 0 ? 'text-[#FDD835]' : 'text-[#EF5350]'
                  }`}
                >
                  {expiresIn > 0 ? `Validade ${formatCountdown(expiresIn)}` : 'Expirado'}
                </span>
              </div>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                required
                className="w-full bg-[#1A2B4C] border-2 border-[#233559] focus:border-[#FDD835] rounded-xl px-4 py-3.5 text-center text-2xl font-black text-[#FDD835] tracking-[0.5em] placeholder:text-white/25 outline-none"
              />
            </div>

            {info && (
              <p className="text-[11px] font-bold text-emerald-400 leading-snug">
                {info}
              </p>
            )}

            {error && (
              <p className="text-[11px] font-bold text-[#EF5350] leading-snug">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={isVerifying || code.replace(/\D/g, '').length !== 6}
              className="w-full py-3.5 bg-[#FDD835] text-black font-black uppercase text-xs tracking-widest rounded-xl shadow-lg hover:brightness-110 active:scale-95 transition-all disabled:opacity-60"
            >
              {isVerifying ? 'Confirmando...' : 'Confirmar cadastro'}
            </button>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setStep('form');
                  setError(null);
                  setInfo(null);
                  setCode('');
                }}
                className="text-[10.5px] font-bold text-white/75 hover:text-white uppercase tracking-wider flex items-center gap-1"
              >
                <ArrowLeft size={12} />
                <span>Alterar dados</span>
              </button>

              <button
                type="button"
                disabled={isSending || resendIn > 0}
                onClick={() => handleRequestCode()}
                className="text-[10.5px] font-black text-[#FDD835] hover:brightness-110 uppercase tracking-wider flex items-center gap-1 disabled:opacity-50"
              >
                <RefreshCw size={12} className={isSending ? 'animate-spin' : ''} />
                <span>{resendIn > 0 ? `Reenviar (${resendIn}s)` : 'Reenviar código'}</span>
              </button>
            </div>
          </form>
        )}

        <button
          type="button"
          onClick={onOpenSupport}
          disabled={isOpeningSupport}
          className="w-full py-3 bg-[#1A2B4C] border border-[#233559] hover:border-[#FDD835] text-white rounded-xl text-[11px] font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-all"
        >
          <MessageCircle size={15} className="text-[#FDD835]" />
          <span>{isOpeningSupport ? 'Abrindo WhatsApp...' : 'Falar com Suporte'}</span>
        </button>
      </div>

      <div className="shrink-0 -mt-6">
        <RarbCodingLogo />
      </div>
    </div>
  );
};
