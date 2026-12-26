import React, { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { Lock, Plus, Trash2, LogOut, ArrowLeft, ExternalLink, ShieldCheck, AlertTriangle } from 'lucide-react';
import { Sponsor } from '../types';

const STYLE_OPTIONS = [
  { key: 'brasil', label: 'Azul & Verde', color: 'bg-gradient-to-r from-[#002776] to-[#009B3A]', textColor: 'text-white' },
  { key: 'ouro', label: 'Ouro & Laranja', color: 'bg-gradient-to-r from-[#FEDF00] to-orange-400', textColor: 'text-[#002776]' },
  { key: 'grafite', label: 'Grafite', color: 'bg-gradient-to-r from-slate-800 to-slate-600', textColor: 'text-white' },
  { key: 'azul', label: 'Safira', color: 'bg-gradient-to-r from-[#0F52BA] to-[#1A2B4C]', textColor: 'text-white' },
  { key: 'esmeralda', label: 'Esmeralda', color: 'bg-gradient-to-r from-emerald-800 to-emerald-500', textColor: 'text-white' },
  { key: 'vinho', label: 'Vinho', color: 'bg-gradient-to-r from-rose-900 to-rose-700', textColor: 'text-white' },
];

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

export const SponsorAdminView: React.FC = () => {
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [configured, setConfigured] = useState(true);
  const [authSource, setAuthSource] = useState<'env' | 'local' | 'none'>('none');
  const [token, setToken] = useState<string | null>(null);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [sponsors, setSponsors] = useState<Sponsor[]>([]);
  const [loadingSponsors, setLoadingSponsors] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [cta, setCta] = useState('Conhecer');
  const [link, setLink] = useState('');
  const [styleKey, setStyleKey] = useState('brasil');
  const [submitting, setSubmitting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<Sponsor | null>(null);
  const [deleting, setDeleting] = useState(false);

  const checkStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const res = await fetch('/api/sponsors/admin/status');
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

  const loadSponsors = useCallback(async () => {
    setLoadingSponsors(true);
    try {
      const res = await fetch('/api/sponsors');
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
      loadSponsors();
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
      setToken(data.token);
    } catch {
      setAuthError('Erro de conexão ao entrar.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    if (token) {
      try {
        await fetch('/api/sponsors/admin/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // ignore network errors on logout
      }
    }
    setToken(null);
    setFeedback(null);
  };

  const handleCreateSponsor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setFeedback(null);

    const normalizedLink = link.trim();
    if (!/^https?:\/\//i.test(normalizedLink)) {
      setFeedback({ type: 'error', text: 'O link deve começar com https:// ou http://.' });
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/sponsors', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          cta: cta.trim(),
          link: normalizedLink,
          styleKey,
        }),
      });
      const data = await res.json();
      if (res.status === 401) {
        setToken(null);
        setAuthError('Sua sessão expirou. Entre novamente.');
        return;
      }
      if (!res.ok) {
        setFeedback({ type: 'error', text: data.error || 'Não foi possível adicionar o patrocinador.' });
        return;
      }
      setSponsors((prev) => [...prev, data.sponsor]);
      setTitle('');
      setDescription('');
      setCta('Conhecer');
      setLink('');
      setFeedback({ type: 'ok', text: 'Patrocinador adicionado e já visível para os usuários.' });
    } catch {
      setFeedback({ type: 'error', text: 'Erro de conexão ao adicionar patrocinador.' });
    } finally {
      setSubmitting(false);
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
      setDeleteTarget(null);
      setFeedback({ type: 'ok', text: 'Patrocinador excluído com sucesso.' });
    } catch {
      setFeedback({ type: 'error', text: 'Erro de conexão ao excluir patrocinador.' });
    } finally {
      setDeleting(false);
    }
  };

  const selectedPreset = STYLE_OPTIONS.find((opt) => opt.key === styleKey) || STYLE_OPTIONS[0];

  return (
    <div className="min-h-screen bg-[#0A1931] text-white px-4 py-8">
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-3">
          <Link
            to="/"
            className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-[#1A2B4C] border border-[#233559] text-xs font-black uppercase tracking-wider text-white/90 hover:border-[#FDD835] transition-colors"
          >
            <ArrowLeft size={15} />
            Voltar ao Agendei
          </Link>

          {token && (
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-[#1A2B4C] border border-[#233559] text-xs font-black uppercase tracking-wider text-[#FDD835] hover:bg-[#233559] transition-colors"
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
                Configuração de Patrocinadores
              </h1>
              <p className="text-[11px] font-bold uppercase tracking-widest text-[#FDD835]">
                Área Restrita do Administrador
              </p>
            </div>
          </div>

          {loadingStatus ? (
            <p className="text-xs text-white/70 py-8 text-center">Verificando acesso...</p>
          ) : !token ? (
            !configured ? (
              <form onSubmit={handleSetup} className="space-y-4 mt-6">
                <div className="bg-[#0A1931] border border-[#FDD835]/30 rounded-2xl p-4 text-xs text-white/85 leading-relaxed">
                  Defina sua senha exclusiva de administrador para liberar a inserção e exclusão de patrocinadores. Nenhum usuário comum terá acesso a esta área.
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[10px] font-black uppercase tracking-widest text-white/80">
                    Nova Senha de Administrador
                  </label>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Mínimo 6 caracteres"
                    className="w-full bg-[#0A1931] border-2 border-[#233559] focus:border-[#FDD835] rounded-xl px-4 py-3 text-sm text-white outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[10px] font-black uppercase tracking-widest text-white/80">
                    Confirmar Senha
                  </label>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repita a senha"
                    className="w-full bg-[#0A1931] border-2 border-[#233559] focus:border-[#FDD835] rounded-xl px-4 py-3 text-sm text-white outline-none"
                  />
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
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Digite sua senha"
                    className="w-full bg-[#0A1931] border-2 border-[#233559] focus:border-[#FDD835] rounded-xl px-4 py-3 text-sm text-white outline-none"
                  />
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
                    Para trocar permanentemente via ambiente, defina a variável SPONSORS_ADMIN_PASSWORD no servidor.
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

              <form onSubmit={handleCreateSponsor} className="space-y-4 bg-[#0A1931] border border-[#233559] rounded-2xl p-4 sm:p-5">
                <h2 className="text-xs font-black uppercase tracking-widest text-[#FDD835] flex items-center gap-2">
                  <Plus size={16} />
                  Inserir Novo Patrocinador
                </h2>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-[10px] font-black uppercase tracking-wider text-white/75">
                      Nome / Título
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
                    Descrição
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
                    Link de Destino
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

                <div className="space-y-1.5">
                  <label className="block text-[10px] font-black uppercase tracking-wider text-white/75">
                    Estilo do Cartão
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

                <div className="space-y-1.5 pt-1">
                  <span className="block text-[10px] font-black uppercase tracking-wider text-white/50">
                    Prévia para os usuários
                  </span>
                  <div className={`w-full ${selectedPreset.color} ${selectedPreset.textColor} p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3`}>
                    <div className="flex-1 min-w-[140px]">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-[9px] font-black uppercase tracking-widest opacity-60 bg-black/10 px-1.5 py-0.5 rounded-md">
                          Patrocinado
                        </span>
                        <h4 className="font-black text-[13px] uppercase tracking-wide truncate">
                          {title.trim() || 'TÍTULO DO PATROCINADOR'}
                        </h4>
                      </div>
                      <p className="text-[11px] opacity-90 line-clamp-2">
                        {description.trim() || 'Descrição exibida no banner do aplicativo.'}
                      </p>
                    </div>
                    <span className="flex items-center gap-1.5 text-[10.5px] font-black uppercase tracking-widest bg-white/20 px-3 py-1.5 rounded-lg">
                      {cta.trim() || 'Conhecer'} <ExternalLink size={12} />
                    </span>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3 bg-[#FDD835] text-black font-black uppercase text-xs tracking-widest rounded-xl hover:brightness-110 active:scale-[0.99] transition-all disabled:opacity-60 flex items-center justify-center gap-2"
                >
                  <Plus size={16} />
                  {submitting ? 'Inserindo...' : 'Adicionar Patrocinador'}
                </button>
              </form>

              <div className="space-y-3">
                <h2 className="text-xs font-black uppercase tracking-widest text-white/85">
                  Patrocinadores Ativos ({sponsors.length})
                </h2>

                {loadingSponsors ? (
                  <p className="text-xs text-white/60 py-4 text-center">Carregando lista...</p>
                ) : sponsors.length === 0 ? (
                  <div className="bg-[#0A1931] border border-dashed border-[#233559] rounded-2xl p-6 text-center text-xs text-white/55">
                    Nenhum patrocinador cadastrado no momento.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {sponsors.map((s) => (
                      <div
                        key={s.id}
                        className="bg-[#0A1931] border border-[#233559] rounded-2xl p-3 space-y-2.5"
                      >
                        <div className={`w-full ${s.color} ${s.textColor} p-3.5 rounded-xl flex flex-wrap items-center justify-between gap-2`}>
                          <div className="flex-1 min-w-[140px]">
                            <div className="flex items-center gap-2 mb-0.5">
                              <span className="text-[8.5px] font-black uppercase tracking-widest opacity-60 bg-black/10 px-1.5 py-0.5 rounded">
                                Patrocinado
                              </span>
                              <h4 className="font-black text-[13px] uppercase tracking-wide truncate">{s.title}</h4>
                            </div>
                            <p className="text-[11px] opacity-90 line-clamp-2">{s.description}</p>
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

                        <div className="flex items-center justify-between gap-2 px-1">
                          <span className="text-[10px] text-white/50 truncate">{s.link}</span>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(s)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/15 border border-red-400/30 text-red-300 hover:bg-red-500/25 text-[10px] font-black uppercase tracking-wider shrink-0 transition-colors"
                          >
                            <Trash2 size={13} />
                            Excluir
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {deleteTarget && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center p-5 bg-black/75 backdrop-blur-sm">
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
