import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Lock,
  Plus,
  Trash2,
  LogOut,
  ArrowLeft,
  ExternalLink,
  ShieldCheck,
  AlertTriangle,
  Edit2,
  Power,
  Image as ImageIcon,
  X,
  Eye,
  EyeOff,
} from 'lucide-react';
import { Sponsor } from '../types';

const STYLE_OPTIONS = [
  { key: 'brasil', label: 'Azul & Verde', color: 'bg-gradient-to-r from-[#002776] to-[#009B3A]', textColor: 'text-white' },
  { key: 'ouro', label: 'Ouro & Laranja', color: 'bg-gradient-to-r from-[#FEDF00] to-orange-400', textColor: 'text-[#002776]' },
  { key: 'grafite', label: 'Grafite', color: 'bg-gradient-to-r from-slate-800 to-slate-600', textColor: 'text-white' },
  { key: 'azul', label: 'Safira', color: 'bg-gradient-to-r from-[#0F52BA] to-[#1A2B4C]', textColor: 'text-white' },
  { key: 'esmeralda', label: 'Esmeralda', color: 'bg-gradient-to-r from-emerald-800 to-emerald-500', textColor: 'text-white' },
  { key: 'vinho', label: 'Vinho', color: 'bg-gradient-to-r from-rose-900 to-rose-700', textColor: 'text-white' },
];

const SAFE_DATA_IMAGE_REGEX = /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;

const getSafeExternalUrl = (rawUrl: string): string => {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return '#';
};

const getSafeImageUrl = (rawUrl?: string): string => {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:')) {
    return SAFE_DATA_IMAGE_REGEX.test(trimmed) ? trimmed : '';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return '';
};

const findStyleKeyByColor = (color?: string): string => {
  const match = STYLE_OPTIONS.find((opt) => opt.color === color);
  return match ? match.key : 'brasil';
};

const compressImageFile = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (!allowedTypes.includes(file.type)) {
      reject(new Error('Use uma imagem JPG, PNG, WebP ou GIF.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Não foi possível ler a imagem.'));
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) {
        reject(new Error('Imagem inválida.'));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error('Não foi possível processar a imagem.'));
      img.onload = () => {
        const maxSide = 600;
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;
        if (width > maxSide || height > maxSide) {
          if (width >= height) {
            height = Math.max(1, Math.round((height * maxSide) / width));
            width = maxSide;
          } else {
            width = Math.max(1, Math.round((width * maxSide) / height));
            height = maxSide;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Não foi possível otimizar a imagem.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        let compressed = canvas.toDataURL('image/jpeg', 0.82);
        if (compressed.length > 480_000) {
          compressed = canvas.toDataURL('image/jpeg', 0.6);
        }
        if (compressed.length > 480_000) {
          reject(new Error('A imagem ficou muito grande. Escolha uma imagem menor.'));
          return;
        }
        resolve(compressed);
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });

const notifySponsorsUpdated = () => {
  try {
    window.dispatchEvent(new Event('agendei:sponsors-updated'));
  } catch {
    // ignore event dispatch errors
  }
};

interface SponsorAdminViewProps {
  embedded?: boolean;
  onClose?: () => void;
}

export const SponsorAdminView: React.FC<SponsorAdminViewProps> = ({ embedded = false, onClose }) => {
  const navigate = useNavigate();
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [configured, setConfigured] = useState(true);
  const [authSource, setAuthSource] = useState<'env' | 'local' | 'none'>('none');
  const [token, setToken] = useState<string | null>(null);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [sponsors, setSponsors] = useState<Sponsor[]>([]);
  const [loadingSponsors, setLoadingSponsors] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [cta, setCta] = useState('Conhecer');
  const [link, setLink] = useState('');
  const [styleKey, setStyleKey] = useState('brasil');
  const [isActive, setIsActive] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [processingImage, setProcessingImage] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<Sponsor | null>(null);
  const [deleting, setDeleting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tokenRef = useRef<string | null>(null);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  // Encerra a sessão da memória ao fechar/sair da tela
  useEffect(() => {
    return () => {
      const currentToken = tokenRef.current;
      if (currentToken) {
        fetch('/api/sponsors/admin/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${currentToken}` },
        }).catch(() => {});
      }
    };
  }, []);

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setDescription('');
    setImageUrl('');
    setCta('Conhecer');
    setLink('');
    setStyleKey('brasil');
    setIsActive(true);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const checkStatus = useCallback(async () => {
    setLoadingStatus(true);
    setAuthError(null);
    try {
      const res = await fetch('/api/sponsors/admin/status', { cache: 'no-store' });
      if (!res.ok) throw new Error('Falha ao consultar status.');
      const data = await res.json();
      setConfigured(Boolean(data.configured));
      setAuthSource(data.source === 'env' || data.source === 'local' ? data.source : 'none');
      if (!data.authenticated) {
        setToken(null);
      }
    } catch {
      setAuthError('Não foi possível conectar ao servidor agora.');
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const loadSponsors = useCallback(async (activeToken: string) => {
    setLoadingSponsors(true);
    try {
      const res = await fetch('/api/sponsors/admin/list', {
        cache: 'no-store',
        headers: { Authorization: `Bearer ${activeToken}` },
      });
      if (res.status === 401) {
        setToken(null);
        setAuthError('Sua sessão expirou. Entre novamente.');
        return;
      }
      if (!res.ok) throw new Error('Erro ao carregar patrocinadores.');
      const data = await res.json();
      setSponsors(Array.isArray(data.sponsors) ? data.sponsors : []);
    } catch {
      setFeedback({ type: 'error', text: 'Não foi possível carregar os patrocinadores.' });
    } finally {
      setLoadingSponsors(false);
    }
  }, []);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  useEffect(() => {
    if (token) {
      loadSponsors(token);
    }
  }, [token, loadSponsors]);

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (password.trim().length < 6) {
      setAuthError('A senha deve ter pelo menos 6 caracteres.');
      return;
    }
    if (password !== confirmPassword) {
      setAuthError('As senhas digitadas não coincidem.');
      return;
    }
    setAuthSubmitting(true);
    try {
      const res = await fetch('/api/sponsors/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: password.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || 'Não foi possível configurar a senha.');
        return;
      }
      setPassword('');
      setConfirmPassword('');
      setShowPassword(false);
      setShowConfirmPassword(false);
      setConfigured(true);
      setAuthSource('local');
      setToken(data.token);
    } catch {
      setAuthError('Erro de conexão ao configurar a senha.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (!password.trim()) {
      setAuthError('Informe a senha de administrador.');
      return;
    }
    setAuthSubmitting(true);
    try {
      const res = await fetch('/api/sponsors/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: password.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || 'Senha incorreta.');
        return;
      }
      setPassword('');
      setShowPassword(false);
      setToken(data.token);
    } catch {
      setAuthError('Erro de conexão ao entrar.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    const current = token;
    setToken(null);
    tokenRef.current = null;
    resetForm();
    setShowPassword(false);
    setShowConfirmPassword(false);
    setSponsors([]);
    setFeedback(null);
    if (current) {
      try {
        await fetch('/api/sponsors/admin/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${current}` },
        });
      } catch {
        // ignore network errors on logout
      }
    }
  };

  const handleBack = async () => {
    await handleLogout();
    if (onClose) {
      onClose();
    } else {
      navigate('/?tab=settings', { replace: true });
    }
  };

  const handleImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFeedback(null);
    setProcessingImage(true);
    try {
      const compressed = await compressImageFile(file);
      setImageUrl(compressed);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao processar a imagem.',
      });
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    } finally {
      setProcessingImage(false);
    }
  };

  const handleStartEdit = (s: Sponsor) => {
    setFeedback(null);
    setEditingId(s.id);
    setTitle(s.title);
    setDescription(s.description);
    setImageUrl(s.imageUrl || '');
    setCta(s.cta);
    setLink(s.link);
    setStyleKey(findStyleKeyByColor(s.color));
    setIsActive(s.active !== false);
  };

  const handleSaveSponsor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setFeedback(null);

    const normalizedLink = link.trim();
    if (!/^https?:\/\//i.test(normalizedLink)) {
      setFeedback({ type: 'error', text: 'O link do botão deve começar com https:// ou http://.' });
      return;
    }

    const trimmedImg = imageUrl.trim();
    if (trimmedImg && !trimmedImg.startsWith('data:') && !/^https?:\/\//i.test(trimmedImg)) {
      setFeedback({ type: 'error', text: 'A URL da imagem deve começar com https:// ou http://.' });
      return;
    }

    setSubmitting(true);
    try {
      const isEditing = Boolean(editingId);
      const endpoint = isEditing ? `/api/sponsors/${encodeURIComponent(editingId!)}` : '/api/sponsors';
      const res = await fetch(endpoint, {
        method: isEditing ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          imageUrl: trimmedImg,
          cta: cta.trim(),
          link: normalizedLink,
          styleKey,
          active: isActive,
        }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setToken(null);
        setAuthError('Sua sessão expirou. Entre novamente.');
        return;
      }
      if (!res.ok) {
        setFeedback({ type: 'error', text: data.error || 'Não foi possível salvar o patrocinador.' });
        return;
      }

      if (isEditing) {
        setSponsors((prev) => prev.map((s) => (s.id === data.sponsor.id ? data.sponsor : s)));
        setFeedback({ type: 'ok', text: 'Patrocinador atualizado com sucesso.' });
      } else {
        setSponsors((prev) => [...prev, data.sponsor]);
        setFeedback({ type: 'ok', text: 'Patrocinador cadastrado e salvo no servidor.' });
      }
      resetForm();
      notifySponsorsUpdated();
    } catch {
      setFeedback({ type: 'error', text: 'Erro de conexão ao salvar patrocinador.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (s: Sponsor) => {
    if (!token || togglingId) return;
    setFeedback(null);
    setTogglingId(s.id);
    const nextActive = s.active === false;
    try {
      const res = await fetch(`/api/sponsors/${encodeURIComponent(s.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ active: nextActive }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setToken(null);
        setAuthError('Sua sessão expirou. Entre novamente.');
        return;
      }
      if (!res.ok) {
        setFeedback({ type: 'error', text: data.error || 'Não foi possível alterar o status.' });
        return;
      }
      setSponsors((prev) => prev.map((item) => (item.id === s.id ? data.sponsor : item)));
      if (editingId === s.id) {
        setIsActive(Boolean(data.sponsor.active));
      }
      setFeedback({
        type: 'ok',
        text: nextActive
          ? 'Patrocinador ativado no banner principal.'
          : 'Patrocinador desativado e removido do banner principal.',
      });
      notifySponsorsUpdated();
    } catch {
      setFeedback({ type: 'error', text: 'Erro de conexão ao alterar o status.' });
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!token || !deleteTarget) return;
    setDeleting(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/sponsors/${encodeURIComponent(deleteTarget.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.status === 401) {
        setDeleteTarget(null);
        setToken(null);
        setAuthError('Sua sessão expirou. Entre novamente.');
        return;
      }
      if (!res.ok) {
        setFeedback({ type: 'error', text: data.error || 'Não foi possível excluir o patrocinador.' });
        return;
      }
      setSponsors((prev) => prev.filter((s) => s.id !== deleteTarget.id));
      if (editingId === deleteTarget.id) {
        resetForm();
      }
      setDeleteTarget(null);
      setFeedback({ type: 'ok', text: 'Patrocinador excluído com sucesso.' });
      notifySponsorsUpdated();
    } catch {
      setFeedback({ type: 'error', text: 'Erro de conexão ao excluir patrocinador.' });
    } finally {
      setDeleting(false);
    }
  };

  const selectedPreset = STYLE_OPTIONS.find((opt) => opt.key === styleKey) || STYLE_OPTIONS[0];
  const previewImage = getSafeImageUrl(imageUrl);

  return (
    <div className={embedded ? 'w-full text-white' : 'min-h-screen bg-[#0A1931] text-white px-4 py-8'}>
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 py-2 bg-[#0A1931]/95 backdrop-blur-sm">
          <button
            type="button"
            onClick={handleBack}
            data-testid="admin-back-button"
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#1A2B4C] border border-[#233559] text-xs font-black uppercase tracking-wider text-white hover:border-[#FDD835] hover:text-[#FDD835] transition-colors shadow-md"
          >
            <ArrowLeft size={16} />
            Voltar
          </button>

          {token && (
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-2 px-3 py-2.5 rounded-xl bg-[#1A2B4C] border border-[#233559] text-xs font-black uppercase tracking-wider text-[#FDD835] hover:bg-[#233559] transition-colors"
            >
              <LogOut size={15} />
              Sair
            </button>
          )}
        </div>

        <div className="bg-[#112240] border-2 border-[#233559] rounded-3xl p-6 shadow-xl">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-11 h-11 shrink-0 rounded-2xl bg-[#1A2B4C] border border-[#FDD835]/40 flex items-center justify-center text-[#FDD835]">
              {token ? <ShieldCheck size={22} /> : <Lock size={22} />}
            </div>
            <div>
              <h1 className="text-lg sm:text-xl font-black uppercase tracking-wider text-white">
                Área do Administrador
              </h1>
              <p className="text-[11px] font-bold uppercase tracking-widest text-[#FDD835]">
                Gerenciamento de Patrocinadores
              </p>
            </div>
          </div>

          {loadingStatus ? (
            <p className="text-xs text-white/70 py-8 text-center">Verificando acesso...</p>
          ) : !token ? (
            !configured ? (
              <form onSubmit={handleSetup} className="space-y-4 mt-6">
                <div className="bg-[#0A1931] border border-[#FDD835]/30 rounded-2xl p-4 text-xs text-white/85 leading-relaxed">
                  Defina sua senha exclusiva de administrador. Ela será solicitada toda vez que alguém tentar abrir esta área para cadastrar, editar ou excluir patrocinadores.
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[10px] font-black uppercase tracking-widest text-white/80">
                    Nova Senha de Administrador
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Mínimo 6 caracteres"
                      className="w-full bg-[#0A1931] border-2 border-[#233559] focus:border-[#FDD835] rounded-xl px-4 pr-12 py-3 text-sm text-white outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      title={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      className="absolute inset-y-0 right-0 px-3.5 flex items-center justify-center text-white/60 hover:text-[#FDD835] transition-colors"
                    >
                      {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[10px] font-black uppercase tracking-widest text-white/80">
                    Confirmar Senha
                  </label>
                  <div className="relative">
                    <input
                      type={showConfirmPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Repita a senha"
                      className="w-full bg-[#0A1931] border-2 border-[#233559] focus:border-[#FDD835] rounded-xl px-4 pr-12 py-3 text-sm text-white outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      aria-label={showConfirmPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      title={showConfirmPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      className="absolute inset-y-0 right-0 px-3.5 flex items-center justify-center text-white/60 hover:text-[#FDD835] transition-colors"
                    >
                      {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>

                {authError && (
                  <p className="text-xs font-bold text-red-400">{authError}</p>
                )}

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full py-3.5 bg-[#FDD835] text-black font-black uppercase text-xs tracking-widest rounded-xl hover:brightness-110 active:scale-[0.99] transition-all disabled:opacity-60"
                >
                  {authSubmitting ? 'Salvando...' : 'Definir Senha e Entrar'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleLogin} className="space-y-4 mt-6">
                <p className="text-xs text-white/75 leading-relaxed">
                  Digite sua senha de administrador para gerenciar os patrocinadores exibidos no Agendei.
                </p>

                <div className="space-y-1.5">
                  <label className="block text-[10px] font-black uppercase tracking-widest text-white/80">
                    Senha de Administrador
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Digite sua senha"
                      className="w-full bg-[#0A1931] border-2 border-[#233559] focus:border-[#FDD835] rounded-xl px-4 pr-12 py-3 text-sm text-white outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      title={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      className="absolute inset-y-0 right-0 px-3.5 flex items-center justify-center text-white/60 hover:text-[#FDD835] transition-colors"
                    >
                      {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>

                {authError && (
                  <p className="text-xs font-bold text-red-400">{authError}</p>
                )}

                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full py-3.5 bg-[#FDD835] text-black font-black uppercase text-xs tracking-widest rounded-xl hover:brightness-110 active:scale-[0.99] transition-all disabled:opacity-60"
                >
                  {authSubmitting ? 'Verificando...' : 'Entrar na Área Restrita'}
                </button>

                {authSource === 'local' && (
                  <p className="text-[10px] text-white/45 text-center">
                    Senha armazenada com segurança no servidor do aplicativo.
                  </p>
                )}
              </form>
            )
          ) : (
            <div className="mt-6 space-y-6">
              {feedback && (
                <div
                  className={`rounded-xl px-4 py-3 text-xs font-bold border ${
                    feedback.type === 'ok'
                      ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                      : 'bg-red-500/15 border-red-400/40 text-red-300'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <form onSubmit={handleSaveSponsor} className="space-y-4 bg-[#0A1931] border border-[#233559] rounded-2xl p-4 sm:p-5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-black uppercase tracking-widest text-[#FDD835] flex items-center gap-2">
                    {editingId ? <Edit2 size={15} /> : <Plus size={16} />}
                    {editingId ? 'Editar Patrocinador' : 'Cadastrar Patrocinador'}
                  </h2>
                  {editingId && (
                    <button
                      type="button"
                      onClick={() => {
                        resetForm();
                        setFeedback(null);
                      }}
                      className="text-[10px] font-black uppercase tracking-wider text-white/60 hover:text-white"
                    >
                      Cancelar edição
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-[10px] font-black uppercase tracking-wider text-white/75">
                      Nome
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={80}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="Ex: Empresa Parceira"
                      className="w-full bg-[#112240] border border-[#233559] focus:border-[#FDD835] rounded-xl px-3 py-2.5 text-sm text-white outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[10px] font-black uppercase tracking-wider text-white/75">
                      Texto do Botão
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={40}
                      value={cta}
                      onChange={(e) => setCta(e.target.value)}
                      placeholder="Ex: Conhecer"
                      className="w-full bg-[#112240] border border-[#233559] focus:border-[#FDD835] rounded-xl px-3 py-2.5 text-sm text-white outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block text-[10px] font-black uppercase tracking-wider text-white/75">
                    Texto do Banner
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={180}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Ex: Condições especiais para usuários do Agendei."
                    className="w-full bg-[#112240] border border-[#233559] focus:border-[#FDD835] rounded-xl px-3 py-2.5 text-sm text-white outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="block text-[10px] font-black uppercase tracking-wider text-white/75">
                    Link do Botão
                  </label>
                  <input
                    type="url"
                    required
                    maxLength={500}
                    value={link}
                    onChange={(e) => setLink(e.target.value)}
                    placeholder="https://exemplo.com"
                    className="w-full bg-[#112240] border border-[#233559] focus:border-[#FDD835] rounded-xl px-3 py-2.5 text-sm text-white outline-none"
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-[10px] font-black uppercase tracking-wider text-white/75">
                    Imagem (opcional)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      maxLength={1000}
                      value={imageUrl.startsWith('data:') ? '' : imageUrl}
                      onChange={(e) => setImageUrl(e.target.value)}
                      placeholder={
                        imageUrl.startsWith('data:')
                          ? 'Imagem carregada do aparelho'
                          : 'https://exemplo.com/logo.png'
                      }
                      className="flex-1 bg-[#112240] border border-[#233559] focus:border-[#FDD835] rounded-xl px-3 py-2.5 text-sm text-white outline-none"
                    />
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      onChange={handleImageFileChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={processingImage}
                      onClick={() => fileInputRef.current?.click()}
                      className="px-3 py-2.5 rounded-xl bg-[#1A2B4C] border border-[#233559] hover:border-[#FDD835] text-[10px] font-black uppercase tracking-wider text-white inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors disabled:opacity-60"
                    >
                      <ImageIcon size={14} className="text-[#FDD835]" />
                      {processingImage ? 'Processando...' : 'Enviar Imagem'}
                    </button>
                  </div>
                  {imageUrl && (
                    <div className="flex items-center gap-2 pt-1">
                      {previewImage && (
                        <img
                          src={previewImage}
                          alt="Prévia da imagem"
                          className="w-10 h-10 rounded-lg object-cover border border-[#233559]"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setImageUrl('');
                          if (fileInputRef.current) fileInputRef.current.value = '';
                        }}
                        className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-red-300 hover:text-red-200"
                      >
                        <X size={12} /> Remover imagem
                      </button>
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[10px] font-black uppercase tracking-wider text-white/75">
                    Estilo do Banner
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {STYLE_OPTIONS.map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setStyleKey(opt.key)}
                        className={`px-3 py-2 rounded-xl text-[10px] font-black uppercase tracking-wider border-2 transition-all ${opt.color} ${opt.textColor} ${
                          styleKey === opt.key ? 'border-[#FDD835] scale-[1.02]' : 'border-transparent opacity-80 hover:opacity-100'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex items-center gap-2.5 cursor-pointer select-none pt-1">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="w-4 h-4 accent-[#FDD835] rounded"
                  />
                  <span className="text-xs font-bold text-white/90">
                    Patrocinador ativo (exibir no banner da tela principal)
                  </span>
                </label>

                <div className="space-y-1.5 pt-1">
                  <span className="block text-[10px] font-black uppercase tracking-wider text-white/50">
                    Prévia para os usuários
                  </span>
                  <div className={`w-full ${selectedPreset.color} ${selectedPreset.textColor} p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3`}>
                    <div className="flex items-center gap-3 flex-1 min-w-[140px]">
                      {previewImage && (
                        <img
                          src={previewImage}
                          alt="Prévia"
                          className="w-12 h-12 rounded-xl object-cover bg-white/15 border border-white/20 shrink-0"
                        />
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-[9px] font-black uppercase tracking-widest opacity-60 bg-black/10 px-1.5 py-0.5 rounded-md">
                            Patrocinado
                          </span>
                          <h4 className="font-black text-[13px] uppercase tracking-wide truncate">
                            {title.trim() || 'NOME DO PATROCINADOR'}
                          </h4>
                        </div>
                        <p className="text-[11px] opacity-90 line-clamp-2">
                          {description.trim() || 'Texto exibido no banner do aplicativo.'}
                        </p>
                      </div>
                    </div>
                    <span className="flex items-center gap-1.5 text-[10.5px] font-black uppercase tracking-widest bg-white/20 px-3 py-1.5 rounded-lg">
                      {cta.trim() || 'Conhecer'} <ExternalLink size={12} />
                    </span>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting || processingImage}
                  className="w-full py-3 bg-[#FDD835] text-black font-black uppercase text-xs tracking-widest rounded-xl hover:brightness-110 active:scale-[0.99] transition-all disabled:opacity-60 flex items-center justify-center gap-2"
                >
                  {editingId ? <Edit2 size={15} /> : <Plus size={16} />}
                  {submitting
                    ? 'Salvando...'
                    : editingId
                      ? 'Salvar Alterações'
                      : 'Cadastrar Patrocinador'}
                </button>
              </form>

              <div className="space-y-3">
                <h2 className="text-xs font-black uppercase tracking-widest text-white/85">
                  Patrocinadores Cadastrados ({sponsors.length})
                </h2>

                {loadingSponsors ? (
                  <p className="text-xs text-white/60 py-4 text-center">Carregando lista...</p>
                ) : sponsors.length === 0 ? (
                  <div className="bg-[#0A1931] border border-dashed border-[#233559] rounded-2xl p-6 text-center text-xs text-white/55">
                    Nenhum patrocinador cadastrado. Sem patrocinadores ativos, nenhum banner aparece na tela principal.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {sponsors.map((s) => {
                      const active = s.active !== false;
                      const safeImg = getSafeImageUrl(s.imageUrl);
                      return (
                        <div
                          key={s.id}
                          className={`bg-[#0A1931] border rounded-2xl p-3 space-y-2.5 ${
                            active ? 'border-[#233559]' : 'border-white/10 opacity-80'
                          }`}
                        >
                          <div className={`w-full ${s.color} ${s.textColor} p-3.5 rounded-xl flex flex-wrap items-center justify-between gap-2 ${active ? '' : 'grayscale opacity-75'}`}>
                            <div className="flex items-center gap-2.5 flex-1 min-w-[140px]">
                              {safeImg && (
                                <img
                                  src={safeImg}
                                  alt={s.title}
                                  className="w-10 h-10 rounded-lg object-cover bg-white/15 border border-white/20 shrink-0"
                                />
                              )}
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 mb-0.5">
                                  <span className="text-[8.5px] font-black uppercase tracking-widest opacity-60 bg-black/10 px-1.5 py-0.5 rounded">
                                    Patrocinado
                                  </span>
                                  <h4 className="font-black text-[13px] uppercase tracking-wide truncate">{s.title}</h4>
                                </div>
                                <p className="text-[11px] opacity-90 line-clamp-2">{s.description}</p>
                              </div>
                            </div>
                            <a
                              href={getSafeExternalUrl(s.link)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider bg-white/20 hover:bg-white/30 px-2.5 py-1.5 rounded-lg"
                            >
                              {s.cta} <ExternalLink size={12} />
                            </a>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-md border shrink-0 ${
                                  active
                                    ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                                    : 'bg-slate-500/20 border-white/15 text-white/60'
                                }`}
                              >
                                {active ? 'Ativo' : 'Desativado'}
                              </span>
                              <span className="text-[10px] text-white/50 truncate max-w-[180px] sm:max-w-[240px]">
                                {s.link}
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => handleToggleActive(s)}
                                disabled={togglingId === s.id}
                                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[10px] font-black uppercase tracking-wider transition-colors disabled:opacity-60 ${
                                  active
                                    ? 'bg-amber-500/15 border-amber-400/30 text-amber-200 hover:bg-amber-500/25'
                                    : 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300 hover:bg-emerald-500/25'
                                }`}
                              >
                                <Power size={12} />
                                {active ? 'Desativar' : 'Ativar'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleStartEdit(s)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1A2B4C] border border-[#233559] text-white/90 hover:border-[#FDD835] text-[10px] font-black uppercase tracking-wider transition-colors"
                              >
                                <Edit2 size={12} />
                                Editar
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(s)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-500/15 border border-red-400/30 text-red-300 hover:bg-red-500/25 text-[10px] font-black uppercase tracking-wider transition-colors"
                              >
                                <Trash2 size={12} />
                                Excluir
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {deleteTarget && (
        <div className="fixed inset-0 z-[7000] flex items-center justify-center p-5 bg-black/75 backdrop-blur-sm">
          <div className="w-full max-w-sm bg-[#112240] border-2 border-red-400/40 rounded-3xl p-6 space-y-4 shadow-2xl">
            <div className="flex items-center gap-3 text-red-300">
              <AlertTriangle size={22} />
              <h3 className="text-sm font-black uppercase tracking-wider">Excluir Patrocinador</h3>
            </div>
            <p className="text-xs text-white/80 leading-relaxed">
              Tem certeza que deseja excluir <strong className="text-white">{deleteTarget.title}</strong>? Ele deixará de aparecer para todos os usuários.
            </p>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
                className="flex-1 py-2.5 rounded-xl bg-[#1A2B4C] border border-[#233559] text-xs font-black uppercase tracking-wider text-white/90 hover:bg-[#233559] transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={deleting}
                className="flex-1 py-2.5 rounded-xl bg-red-600 text-xs font-black uppercase tracking-wider text-white hover:bg-red-500 transition-colors disabled:opacity-60"
              >
                {deleting ? 'Excluindo...' : 'Confirmar Exclusão'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
