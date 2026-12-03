import {PermissionsProvider} from './lib/PermissionsProvider';
import {AccessPage} from './components/AccessPage';
import {showToast} from './lib/actionFeedback';
import { syncUserLanguage } from './lib/userLanguage';
import { useState, useEffect, useRef } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { initAuth, googleSignIn } from './lib/auth';
import { checkAndRunDailyAutomatedBackup } from './lib/backupService';
import { Layout } from './components/Layout';
import { User } from 'firebase/auth';
import { db, doc, getDoc, onSnapshot, verifyCloudIdentity } from './lib/cloudStore';
import { SignInScreen } from './components/SignInScreen';
import { 
  checkAndAcceptPendingInvitation, 
  getStoreInvitationById, 
  setActiveStoreSession
} from './lib/api';
import { TeamInvitation } from './types';

import Dashboard from './pages/Dashboard';
import POS from './pages/POS';
import Stock from './pages/Stock';
import Purchases from './pages/Purchases';
import Pricing from './pages/Pricing';
import Debt from './pages/Debt';
import SettingsView from './pages/SettingsView';
import Tutorial from './pages/Tutorial';
import Onboarding from './pages/Onboarding';
import Movements from './pages/Movements';
import { EmployeeProvider } from './lib/employeeContext';
import { hydrateCloudCategories } from './lib/categories';
import { updateSettings } from './lib/api';
import { showActionError } from './lib/actionFeedback';

export default function App() {
  const [menuPinned, setMenuPinned] = useState(() => {
    try {
      return localStorage.getItem('eu_gerencio_menu_pinned') !== 'false';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('eu_gerencio_menu_pinned', String(menuPinned));
    } catch {
      // The toggle still works when browser storage is unavailable.
    }
  }, [menuPinned]);

  const storeResolvedRef = useRef(false);
  const [cloudError, setCloudError] = useState('');
  const [retryLoad, setRetryLoad] = useState(0);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [loginFailed, setLoginFailed] = useState(false);
  const [onboardingComplete, setOnboardingComplete] = useState<boolean | null>(null);
  const [pendingInvite, setPendingInvite] = useState<TeamInvitation | null>(null);

  // Check URL parameters for team invitation on startup
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const inviteId = urlParams.get('invite');
      if (inviteId) {
        sessionStorage.setItem('pending_invite_id', inviteId);
        getStoreInvitationById(inviteId).then((inv) => {
          if (inv) setPendingInvite(inv);
        }).catch(() => {});
      } else {
        const storedInviteId = sessionStorage.getItem('pending_invite_id');
        if (storedInviteId) {
          getStoreInvitationById(storedInviteId).then((inv) => {
            if (inv) setPendingInvite(inv);
          }).catch(() => {});
        }
      }
    } catch (e) {
      console.warn('Could not inspect invite params:', e);
    }
  }, []);

  useEffect(() => {
    let unsubscribeSettings: (() => void) | null = null;
    let active = true;
    let generation = 0;
    const fail = (error: unknown) => {
      if (!active) return;
      if (storeResolvedRef.current) { showActionError(error, 'Sem confirmação da nuvem. Verifique sua conexão antes de repetir uma operação.'); return; }
      setCloudError(error instanceof Error ? error.message : 'Não foi possível acessar os dados da loja.');
      setLoading(false);
    };
    const unsubscribeAuth = initAuth(async currentUser => {
      const request = ++generation;
      storeResolvedRef.current = false;
      setUser(currentUser); setNeedsAuth(false); setLoading(true); setCloudError('');
      setOnboardingComplete(null); unsubscribeSettings?.(); setActiveStoreSession(null);
      hydrateCloudCategories(undefined, [], 'mercearia');
      try {
        await verifyCloudIdentity(currentUser.uid);
        const inviteId = new URLSearchParams(window.location.search).get('invite') || sessionStorage.getItem('pending_invite_id');
        const session = await checkAndAcceptPendingInvitation(currentUser.uid, currentUser.email || '', inviteId);
        if (!active || request !== generation) return;
        const ownerId = session?.storeOwnerId || currentUser.uid;
        const profileRef = doc(db, 'settings', ownerId);
        const profile = await getDoc(profileRef);
        if (!profile.exists() && !session?.isEmployee) {
          // Existing Google accounts keep their UID; copy legacy data once, never delete the source.
          const { migrateLegacyStore } = await import('./lib/legacyMigration');
          await migrateLegacyStore(ownerId);
        } else if (profile.exists() && profile.data().legacyMigrationPending && !session?.isEmployee) {
          void import('./lib/legacyMigration').then(({ migrateLegacyStore }) => migrateLegacyStore(ownerId))
            .catch(() => console.warn('A migração do legado será retomada quando a origem estiver disponível.'));
        }
        if (!active || request !== generation) return;
        if (inviteId) {
          sessionStorage.removeItem('pending_invite_id');
          if(session?.isEmployee)showToast(`Bem-vindo à equipe da ${session.storeName?.trim() || 'nossa loja'}!`);
        }
        unsubscribeSettings = onSnapshot(profileRef, snapshot => {
          if (!active || request !== generation) return;
          const data = snapshot.exists() ? snapshot.data() : null;
          if (!data?.storeName && session?.isEmployee) { storeResolvedRef.current = false; fail(new Error('O acesso à loja não está disponível. Entre novamente ou fale com o proprietário.')); return; }
          storeResolvedRef.current = true;
          if (data) {
            hydrateCloudCategories(ownerId, data.customCategories || [], data.businessSector || 'mercearia');
            window.dispatchEvent(new CustomEvent('cloud-preferences', { detail: { ...data, currency: ['USD','EUR'].includes(data.currency) ? data.currency : 'BRL' } }));
          }
          setOnboardingComplete(!!data?.storeName);
          setCloudError(''); setLoading(false);
          if (data?.storeName && !session?.isEmployee) void checkAndRunDailyAutomatedBackup();
        }, fail);
      } catch (error) { if (request === generation) fail(error); }
    }, () => {
      generation++; storeResolvedRef.current = false; unsubscribeSettings?.(); setActiveStoreSession(null);
      hydrateCloudCategories(undefined, [], 'mercearia');
      setUser(null); setNeedsAuth(true); setLoading(false); setOnboardingComplete(null); setCloudError('');
    });
    return () => { active = false; generation++; unsubscribeAuth(); unsubscribeSettings?.(); };
  }, [retryLoad]);

  useEffect(() => {
    if (!user) return;
    return syncUserLanguage(user.uid);
  }, [user?.uid]);

  useEffect(() => {
    if (!user || !onboardingComplete) return;
    // Developer analytics only: no blocking work, no new usage/feedback row.
    void import('./lib/usageReporting').then(({ sendReport }) => sendReport({ categoria: 'comercios' })).catch(() => {});
  }, [user?.uid, onboardingComplete]);

  useEffect(() => {
    if (!user || !onboardingComplete || cloudError) return;
    const persist = (event: Event) => {
      void updateSettings((event as CustomEvent).detail).catch(error => showActionError(error, 'Não foi possível salvar a preferência na nuvem.'));
    };
    window.addEventListener('cloud-preference-change', persist);
    return () => window.removeEventListener('cloud-preference-change', persist);
  }, [user, onboardingComplete, cloudError]);

  const handleLogin = async () => {
    setLoginFailed(false);
    setIsLoggingIn(true);
    try {
      await googleSignIn();
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
      if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
        setLoginFailed(true);
      }
    } finally {
      setIsLoggingIn(false);
    }
  };

  if (cloudError && user) {
    return <div className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <div className="w-full max-w-lg space-y-4 rounded-2xl border border-border bg-surface p-6">
        <h1 className="text-xl font-bold">Não foi possível carregar sua loja</h1>
        <p role="alert" className="text-sm text-muted-foreground">{cloudError}</p>
        <p className="text-sm">Seus dados não foram apagados. Verifique a conexão e tente novamente.</p>
        <button type="button" onClick={() => setRetryLoad(value => value + 1)} className="rounded-xl bg-primary px-4 py-3 font-semibold text-white">Tentar novamente</button>
      </div>
    </div>;
  }

  if (loading || (!needsAuth && onboardingComplete === null)) {
    return <div className="flex h-screen items-center justify-center bg-gray-50 text-gray-500">Carregando...</div>;
  }

  if (needsAuth) {
    return <SignInScreen isLoggingIn={isLoggingIn} loginFailed={loginFailed} onLogin={handleLogin} invitation={pendingInvite} />;
  }

  if (!onboardingComplete && user) {
    return <Onboarding user={user} onComplete={() => setOnboardingComplete(true)} />;
  }

  return (
    <BrowserRouter>
      <EmployeeProvider>
      <PermissionsProvider>
        <Routes>
          <Route path="/" element={<Layout menuPinned={menuPinned} onToggleMenuPinned={() => setMenuPinned(previous => !previous)} />}>
            <Route index element={<AccessPage path="/"><Dashboard /></AccessPage>} />
            <Route path="caixa" element={<AccessPage path="/caixa"><POS /></AccessPage>} />
            <Route path="estoque" element={<AccessPage path="/estoque"><Stock /></AccessPage>} />
            <Route path="compras" element={<AccessPage path="/compras"><Purchases /></AccessPage>} />
            <Route path="precos" element={<AccessPage path="/precos"><Pricing /></AccessPage>} />
            <Route path="fiado" element={<AccessPage path="/fiado"><Debt /></AccessPage>} />
            <Route path="movimentacoes" element={<AccessPage path="/movimentacoes"><Movements /></AccessPage>} />
            <Route path="ajustes" element={<AccessPage path="/ajustes"><SettingsView key="settings" /></AccessPage>} />
            <Route path="relatorios" element={<AccessPage path="/relatorios"><SettingsView key="reports" reportsOnly /></AccessPage>} />
            <Route path="tutorial" element={<AccessPage path="/tutorial"><Tutorial /></AccessPage>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </PermissionsProvider>
      </EmployeeProvider>
    </BrowserRouter>
  );
}
