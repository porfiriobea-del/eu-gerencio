import { useState } from 'react';
import { Palette } from 'lucide-react';
import { TermsModal, PrivacyModal } from './LegalModals';
import { usePreferences } from '../lib/preferencesContext';
import type { TeamInvitation } from '../types';
import './SignInScreen.css';

const paletteKey = 'eu_gerencio_sign_in_palette';

interface SignInScreenProps {
  isLoggingIn: boolean;
  loginFailed: boolean;
  registrationCancelled: boolean;
  onLogin: () => void;
  invitation: TeamInvitation | null;
}

export function SignInScreen({ isLoggingIn, loginFailed, registrationCancelled, onLogin, invitation }: SignInScreenProps) {
  const { v } = usePreferences();
  const [bluePalette, setBluePalette] = useState(() => {
    try {
      return localStorage.getItem(paletteKey) === 'blue';
    } catch {
      return false;
    }
  });
  const [legal, setLegal] = useState<'terms' | 'privacy' | null>(null);

  function togglePalette() {
    const next = !bluePalette;
    setBluePalette(next);
    try {
      localStorage.setItem(paletteKey, next ? 'blue' : 'pastel');
    } catch {
      // The palette still changes for the current visit.
    }
  }

  return (
    <main className="sign-in" data-palette={bluePalette ? 'blue' : 'pastel'}>
      <div className="sign-in-frame">
        <button className="sign-in-palette" type="button" aria-pressed={bluePalette} onClick={togglePalette}>
          <Palette size={16} aria-hidden="true" />
          {v('signin.bluePalette', 'Azul e dourado')}
        </button>
        <div className="sign-in-card">
          <div className="sign-in-content">
            <svg className="sign-in-mark" aria-hidden="true" viewBox="0 0 148 138" fill="none">
              <g stroke="var(--brand-accent)" strokeWidth="4.5">
                <path d="M66 39H9v86h59M9 79h39M21 39v86"/>
              </g>
              <g stroke="var(--brand-line)" strokeWidth="4.5">
                <path d="M23 37 92 7v36"/>
                <path d="M131 50a45 45 0 1 0 5 68V92h-19" strokeLinecap="round"/>
              </g>
              <g fill="var(--brand-accent)">
                <path d="M87 82h9v12h-9zm14-7h9v19h-9zm14-9h9v25h-9z"/>
                <path d="M133 17q2 10 12 12-10 2-12 12-2-10-12-12 10-2 12-12"/>
              </g>
            </svg>
            <h1>Eu Gerencio<span>!</span></h1>
            <p className="sign-in-tagline">
              <span>{v('signin.tagline', 'Você pode cuidar melhor do seu comércio.')}</span>{' '}
              <strong>{v('signin.highlight', 'De um jeito simples, prático e ao seu alcance.')}</strong>
            </p>

            <ul className="sign-in-features">
              <li>
                <span><svg viewBox="0 0 48 48" aria-hidden="true">
                  <rect x="23" y="4" width="17" height="8" rx="1" />
                  <path d="M31.5 12v5M3 34l7-17h9l2 3h18l6 14M3 34h42v10H3z" />
                  <path className="sign-in-icon-dots" d="M14 25h.01m5 0h.01m6 0h.01m6 0h.01m6 0h.01M12 30h.01m6 0h.01m7 0h.01m6 0h.01m7 0h.01M24 39h.01" />
                </svg></span>
                {v('signin.sales', 'Vendas')}
              </li>
              <li>
                <span><svg viewBox="0 0 48 48" aria-hidden="true">
                  <path d="M24 5 43 15v19L24 44 5 34V15L24 5ZM5 15l19 10 19-10M24 25v19M14 20l19-10" />
                </svg></span>
                {v('signin.stock', 'Estoque')}
              </li>
              <li>
                <span><svg viewBox="0 0 48 48" aria-hidden="true">
                  <path d="M18 44H7a5 5 0 0 1-5-5V9a5 5 0 0 1 5-5h26a5 5 0 0 1 5 5v6M10 12h20M10 19h14M10 26h10M10 34h6" />
                  <circle cx="36" cy="26" r="6" />
                  <path d="M24 44a12 12 0 0 1 24 0Z" />
                </svg></span>
                {v('signin.debt', 'Fiado')}
              </li>
            </ul>

            <button className="sign-in-google" type="button" disabled={isLoggingIn} onClick={onLogin}>
              <svg viewBox="0 0 48 48" aria-hidden="true">
                <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.55 10.78l7.98-6.19z" />
                <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.25-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
              </svg>
              {isLoggingIn ? v('signin.loading', 'Entrando…') : v('signin.google', 'Continuar com Google')}
            </button>

            {registrationCancelled && (
              <p className="sign-in-error" role="status">{v('onboarding.cancelled', 'Cadastro cancelado.')}</p>
            )}

            {loginFailed && (
              <p className="sign-in-error" role="alert">
                {v('signin.loginError', 'Não foi possível entrar com essa conta Google. Tente novamente.')}
              </p>
            )}

            {invitation && (
              <aside className="sign-in-invitation">
                <strong>{v('signin.invitation', 'Convidado para a equipe?')}</strong>
                <p translate="no" className="notranslate">{invitation.name} · {invitation.storeName?.trim() || invitation.role}</p>
                <p>
                  {v('signin.invitationHint', 'Entre com o Google usando o e-mail do convite.')}{' '}
                  <b translate="no" className="notranslate">{invitation.email}</b>
                </p>
              </aside>
            )}

            <footer className="sign-in-legal">
              <button type="button" onClick={() => setLegal('terms')}>{v('signin.terms', 'Termos de Uso')}</button>
              <button type="button" onClick={() => setLegal('privacy')}>{v('signin.privacy', 'Política de Privacidade')}</button>
            </footer>
          </div>

          <svg className="sign-in-waves" viewBox="0 0 480 120" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <path id="sign-in-wave-back" d="M0 76C129 80 224 76 304 40C367 14 424-7 480 5V120H0Z" />
              <path id="sign-in-wave-front" d="M0 72C74 7 165 34 246 63C341 93 421 117 480 104V120H0Z" />
              <radialGradient id="sign-in-wave-back-glow" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(470 0) scale(188 72)">
                <stop stopColor="var(--brand-wave-back)" />
                <stop offset=".47" stopColor="var(--brand-wave-back-shade)" stopOpacity=".8" />
                <stop offset="1" stopColor="var(--brand-wave-back-shade)" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="sign-in-wave-front-glow" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(162 43) rotate(10) scale(196 39)">
                <stop stopColor="var(--brand-wave-front-edge)" />
                <stop offset=".37" stopColor="var(--brand-wave-front)" />
                <stop offset="1" stopColor="var(--brand-wave-front)" stopOpacity="0" />
              </radialGradient>
              <linearGradient id="sign-in-wave-front-rim">
                <stop stopColor="var(--brand-wave-front)" stopOpacity=".45" />
                <stop offset=".32" stopColor="var(--brand-wave-front-edge)" />
                <stop offset="1" stopColor="var(--brand-wave-front)" stopOpacity=".12" />
              </linearGradient>
            </defs>
            <use href="#sign-in-wave-back" fill="var(--brand-wave-back-base)" />
            <use href="#sign-in-wave-back" fill="url(#sign-in-wave-back-glow)" />
            <path d="M225 64C255 59 281 50 304 40C367 14 424-7 480 5L480 9C425 0 367 19 305 43C280 53 254 62 225 64Z" fill="var(--brand-wave-back)" />
            <use href="#sign-in-wave-front" fill="var(--brand-wave-front-shade)" />
            <use href="#sign-in-wave-front" fill="url(#sign-in-wave-front-glow)" />
            <path d="M0 72C74 7 165 34 246 63C341 93 421 117 480 104" fill="none" stroke="url(#sign-in-wave-front-rim)" strokeWidth="1" />
          </svg>
        </div>
      </div>

      <TermsModal isOpen={legal === 'terms'} onClose={() => setLegal(null)} />
      <PrivacyModal isOpen={legal === 'privacy'} onClose={() => setLegal(null)} />
    </main>
  );
}
