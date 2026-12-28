console.log("Iniciando Agendei...");
import React, { Component, ErrorInfo, ReactNode } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import App from './App';
import MirrorView from './src/components/MirrorView';
import { SponsorAdminView } from './src/components/SponsorAdminView';
import { registerSW } from 'virtual:pwa-register';
import './index.css';

class ErrorBoundary extends Component<{children: ReactNode}, {hasError: boolean, error: Error | null}> {
  constructor(props: {children: ReactNode}) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }
  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Erro capturado pelo Boundary:", error, errorInfo);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: '40px', color: 'white', background: '#0A1931', height: '100vh', textAlign: 'center' }}>
          <h1 style={{ color: '#FFD700' }}>Erro de Renderização</h1>
          <p>Ocorreu um problema ao exibir os dados.</p>
          <pre style={{ background: 'rgba(0,0,0,0.5)', padding: '10px', borderRadius: '8px', overflow: 'auto', fontSize: '12px' }}>
            {this.state.error?.toString()}
          </pre>
          <button 
            onClick={() => { localStorage.clear(); window.location.reload(); }}
            style={{ marginTop: '20px', padding: '12px 24px', background: '#FFD700', color: 'black', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer' }}
          >
            Resetar App (Limpar Tudo)
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Elemento root não encontrado.");
}
// Global error handling
const isBenignViteError = (message: string, stack?: string) => {
  const msgLower = (message || '').toLowerCase();
  const stackLower = (stack || '').toLowerCase();
  return (
    msgLower.includes('websocket') ||
    stackLower.includes('websocket') ||
    msgLower.includes('vite') ||
    stackLower.includes('vite') ||
    msgLower.includes('hmr') ||
    stackLower.includes('hmr') ||
    msgLower.includes('failed to connect') ||
    msgLower.includes('closed without opened')
  );
};
const isNonFatalBackgroundError = (message: string, stack?: string) => {
  const combined = `${message || ''} ${stack || ''}`.toLowerCase();
  return (
    combined.includes('serviceworker') ||
    combined.includes('service worker') ||
    combined.includes('pushmanager') ||
    combined.includes('push') ||
    combined.includes('notification') ||
    combined.includes('workbox') ||
    combined.includes('bad-precaching-response') ||
    combined.includes('aborterror') ||
    combined.includes('notallowederror') ||
    combined.includes('securityerror') ||
    combined.includes('networkerror') ||
    combined.includes('failed to fetch') ||
    combined.includes('load failed') ||
    combined.includes('firestore') ||
    combined.includes('firebase') ||
    combined.includes('resizeobserver') ||
    combined.includes('script error')
  );
};
// Auto-recover once if a stale cached module/chunk/SW fails to load after an update (preserves localStorage!)
const STALE_MODULE_RELOAD_KEY = 'agendei_stale_module_reload_once';
const isStaleAssetError = (message: string) => {
  const lower = (message || '').toLowerCase();
  return (
    lower.includes('failed to fetch dynamically imported module') ||
    lower.includes('importing a module script failed') ||
    lower.includes('failed to load module script') ||
    lower.includes('expected a javascript') ||
    lower.includes('mime type') ||
    lower.includes('chunkloaderror') ||
    lower.includes('loading chunk') ||
    lower.includes('loading css chunk') ||
    lower.includes('unexpected token \'<\'') ||
    lower.includes('bad-precaching-response') ||
    lower.includes('error loading dynamically imported module')
  );
};
const tryRecoverFromStaleModule = (message: string) => {
  if (!isStaleAssetError(message)) return false;
  try {
    if (!sessionStorage.getItem(STALE_MODULE_RELOAD_KEY)) {
      sessionStorage.setItem(STALE_MODULE_RELOAD_KEY, '1');
      const reloadPage = () => window.location.reload();
      const tasks: Promise<unknown>[] = [];
      if (typeof caches !== 'undefined') {
        tasks.push(
          caches.keys().then((names) => Promise.all(names.map((n) => caches.delete(n)))).catch(() => {})
        );
      }
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        tasks.push(
          navigator.serviceWorker
            .getRegistrations()
            .then((regs) => Promise.all(regs.map((r) => r.unregister().catch(() => false))))
            .catch(() => {})
        );
      }
      Promise.all(tasks).finally(reloadPage);
      return true;
    }
  } catch {
    // ignore storage errors
  }
  return false;
};
const showFatalError = (message: string, stack?: string) => {
  if (isBenignViteError(message, stack)) return;
  if (document.getElementById('fatal-error-overlay')) return;
  const errDiv = document.createElement('div');
  errDiv.id = 'fatal-error-overlay';
  errDiv.innerHTML = `
    <div style="color:red; background:#0A1931; padding:20px; z-index:9999; position:fixed; top:0; left:0; width:100%; height:100%; overflow:auto; display:flex; flex-direction:column; align-items:center; justify-content:center; text-align:center;">
      <h1 style="color:#FFD700; font-size:24px; margin-bottom:10px;">⚠️ O App não pôde iniciar</h1>
      <p style="color:#ccc; margin-bottom:20px;">Isso pode ser resolvido limpando o cache ou os dados locais.</p>
      <pre style="color:white; white-space:pre-wrap; font-size:11px; background:rgba(0,0,0,0.5); padding:15px; border-radius:8px; max-width:90%; text-align:left; border: 1px solid rgba(255,215,0,0.2);">${stack || message}</pre>
      <div style="margin-top:30px; display:flex; gap:15px;">
        <button onclick="window.location.reload()" style="padding:14px 28px; background:transparent; color:white; border:2px solid #FFD700; border-radius:12px; font-weight:black; cursor:pointer; text-transform:uppercase; letter-spacing:1px;">Recarregar</button>
        <button onclick="localStorage.clear(); window.location.reload();" style="padding:14px 28px; background:#FFD700; color:black; border:none; border-radius:12px; font-weight:black; cursor:pointer; text-transform:uppercase; letter-spacing:1px; box-shadow: 0 4px 15px rgba(255,215,0,0.3);">Recuperar App</button>
      </div>
    </div>
  `;
  document.body.appendChild(errDiv);
};
window.addEventListener('error', (event) => {
  const msg = event.message || event.error?.message || '';
  const stack = event.error?.stack || '';
  if (isBenignViteError(msg, stack)) {
    console.warn("Ignorando erro benigno do Vite WebSocket:", msg);
    return;
  }
  if (tryRecoverFromStaleModule(msg)) {
    return;
  }
  if (isNonFatalBackgroundError(msg, stack)) {
    console.warn("Ignorando erro não fatal em segundo plano:", msg);
    return;
  }
  console.error("Erro Global:", event.error);
  if (rootElement.children.length === 0) {
    showFatalError(msg, stack);
  }
});
window.addEventListener('unhandledrejection', (event) => {
  const reasonMsg = String(event.reason?.message || event.reason || '');
  const reasonStr = event.reason?.stack || reasonMsg;
  if (isBenignViteError(reasonStr, reasonStr)) {
    console.warn("Ignorando rejeição benigna do Vite WebSocket:", reasonMsg);
    return;
  }
  if (tryRecoverFromStaleModule(reasonMsg)) {
    return;
  }
  if (isNonFatalBackgroundError(reasonMsg, reasonStr)) {
    console.warn("Ignorando rejeição não fatal em segundo plano:", reasonMsg);
    return;
  }
  console.error("Rejeição não tratada:", event.reason);
  if (rootElement.children.length === 0) {
    showFatalError("Falha Assíncrona", reasonStr);
  }
});
// Direct mirror standalone redirect for executive phones
try {
  const isStandalone = typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)')?.matches || (window.navigator as any)?.standalone === true);
  const savedMirrorId = typeof localStorage !== 'undefined' ? localStorage.getItem('agendei_standalone_mirror_id') : null;
  const isMirrorOnly = typeof localStorage !== 'undefined' ? localStorage.getItem('agendei_mirror_only_mode') === 'true' : false;

  if (typeof window !== 'undefined' && window.location.pathname === '/' && savedMirrorId && isStandalone && isMirrorOnly && !window.location.search.includes('admin')) {
    window.location.replace(`/mirror/${savedMirrorId}`);
  }
} catch {
  // Ignore storage restrictions in sandboxed environments
}

// Mounting
const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<App />} />
          <Route path="/mirror/:mirrorId" element={<MirrorView />} />
          <Route path="/admin/patrocinadores" element={<SponsorAdminView />} />
        </Routes>
      </BrowserRouter>
    </ErrorBoundary>
  </React.StrictMode>
);
// Mark boot complete & clear recovery guards / cache-bust param once mounted
const markBootHealthy = () => {
  if (typeof window === 'undefined' || rootElement.children.length === 0) return;
  (window as any).__agendeiMounted = true;
  const recoveryOverlay = document.getElementById('agendei-boot-recovery');
  if (recoveryOverlay) {
    recoveryOverlay.remove();
  }
  try {
    sessionStorage.removeItem(STALE_MODULE_RELOAD_KEY);
    sessionStorage.removeItem('agendei_boot_recover_done');
    localStorage.removeItem('agendei_boot_recover_ts');
  } catch {
    // ignore storage errors
  }
  try {
    const currentUrl = new URL(window.location.href);
    if (currentUrl.searchParams.has('_agendei_r')) {
      currentUrl.searchParams.delete('_agendei_r');
      window.history.replaceState({}, '', `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`);
    }
  } catch {
    // ignore history errors
  }
};
if (typeof requestAnimationFrame === 'function') {
  requestAnimationFrame(() => requestAnimationFrame(markBootHealthy));
} else {
  setTimeout(markBootHealthy, 50);
}
// Watchdog: If app somehow stays empty after 6s, show recovery
window.onload = () => {
  setTimeout(() => {
    if (rootElement.children.length === 0) {
       console.warn("Watchdog iniciado: App parece travado.");
       showFatalError("O aplicativo está demorando muito para carregar.", "Watchdog Timeout");
    } else {
       markBootHealthy();
    }
  }, 6000);
};
// Service Worker Registration
if (import.meta.env.DEV) {
  // Remove stale VitePWA dev-sw.js and poisoned legacy caches, and ensure clean /sw.js is registered for PWA installability & push
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then((registrations) => {
      let hasCleanSw = false;
      registrations.forEach((reg) => {
        const scriptUrl = reg.active?.scriptURL || reg.waiting?.scriptURL || reg.installing?.scriptURL || '';
        if (scriptUrl.includes('dev-sw.js')) {
          reg.unregister().catch(() => {});
        } else if (scriptUrl.endsWith('/sw.js')) {
          hasCleanSw = true;
          reg.update().catch(() => {});
        }
      });
      if (!hasCleanSw) {
        navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
      }
    }).catch(() => {});
  }
  if (typeof caches !== 'undefined') {
    caches.keys().then((names) =>
      Promise.all(
        names
          .filter((n) => n.startsWith('agendei-cache-') || n.startsWith('workbox-precache-'))
          .map((n) => caches.delete(n))
      )
    ).catch(() => {});
  }
} else {
  const SW_REFRESH_RELOAD_KEY = 'agendei_sw_refresh_once';
  const SW_REFRESH_TS_KEY = 'agendei_sw_refresh_ts';
  const triggerOneTimeSwReload = () => {
    try {
      if ((window as any).__agendeiInstalling) {
        return;
      }
      const last = Number(localStorage.getItem(SW_REFRESH_TS_KEY) || '0');
      if (sessionStorage.getItem(SW_REFRESH_RELOAD_KEY) === '1' || (last && Date.now() - last < 20000)) {
        return;
      }
      sessionStorage.setItem(SW_REFRESH_RELOAD_KEY, '1');
      localStorage.setItem(SW_REFRESH_TS_KEY, String(Date.now()));
      window.location.reload();
    } catch {
      // ignore storage errors
    }
  };

  try {
    const hadController =
      typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator &&
      Boolean(navigator.serviceWorker.controller);

    if (hadController && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        triggerOneTimeSwReload();
      });
    }

    const updateSW = registerSW({
      immediate: true,
      onNeedReload() {
        triggerOneTimeSwReload();
      },
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return;
        const checkUpdate = () => {
          if ((window as any).__agendeiInstalling) return;
          registration.update().catch(() => {});
        };
        checkUpdate();
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            checkUpdate();
          }
        });
        window.addEventListener('pageshow', checkUpdate);
        try {
          sessionStorage.removeItem(SW_REFRESH_RELOAD_KEY);
        } catch {
          // ignore storage errors
        }
      },
      onNeedRefresh() {
        try {
          updateSW(true);
        } catch {
          triggerOneTimeSwReload();
        }
      },
      onOfflineReady() {
        console.log("App pronto para uso offline!");
      },
      onRegisterError(error) {
        console.warn("Aviso ao registrar Service Worker:", error);
      },
    });
  } catch (swErr) {
    console.warn("Service Worker indisponível neste navegador:", swErr);
  }
}
