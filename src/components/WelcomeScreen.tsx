import { FormEvent, useEffect, useRef, useState } from 'react';
import {
  ConfirmationResult,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  signInWithPopup,
  User,
} from 'firebase/auth';
import { ArrowLeft, Phone, X } from 'lucide-react';
import { auth, googleProvider } from '../firebase';
import {
  ensureUserWalletOnSignIn,
  fetchUserWallet,
  sanitizeDisplayName,
} from '../services/walletService';
import { BLUEPRINT_CONSTRAINTS, UserWallet } from '../types';
import { PWAInstallButton } from './PWAInstallButton';
import { SpinFilsLogo } from './SpinFilsLogo';

interface WelcomeScreenProps {
  onAuthenticated: (wallet: UserWallet) => void;
  pendingPhoneUser: User | null;
  onClearPendingPhoneUser: () => void;
  isModal?: boolean;
  onClose?: () => void;
  noticeMessage?: string | null;
}

type AuthStep = 'welcome' | 'phone-input' | 'phone-otp' | 'phone-name';

const COUNTRY_CODES = [
  { code: '+225', label: 'CI (+225)' },
  { code: '+221', label: 'SN (+221)' },
  { code: '+237', label: 'CM (+237)' },
  { code: '+242', label: 'CG (+242)' },
  { code: '+243', label: 'CD (+243)' },
  { code: '+229', label: 'BJ (+229)' },
  { code: '+226', label: 'BF (+226)' },
  { code: '+228', label: 'TG (+228)' },
  { code: '+223', label: 'ML (+223)' },
  { code: '+241', label: 'GA (+241)' },
  { code: '+33', label: 'FR (+33)' },
  { code: '+1', label: 'US/CA (+1)' },
];

function mapAuthErrorToFrench(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code: unknown }).code)
      : '';
  const message = error instanceof Error ? error.message : String(error);

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Connexion annulée. Tu peux réessayer quand tu es prêt.';
  }
  if (code === 'auth/popup-blocked') {
    return 'La fenêtre Google a été bloquée par ton navigateur. Autorise les fenêtres contextuelles puis réessaie.';
  }
  if (code === 'auth/invalid-phone-number') {
    return 'Ce numéro de téléphone n’est pas valide. Vérifie l’indicatif et les chiffres.';
  }
  if (code === 'auth/missing-phone-number') {
    return 'Saisis un numéro de téléphone valide.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Trop de tentatives. Patiente quelques minutes avant de réessayer.';
  }
  if (code === 'auth/invalid-verification-code') {
    return 'Code SMS incorrect. Vérifie les 6 chiffres et réessaie.';
  }
  if (code === 'auth/code-expired') {
    return 'Ce code SMS a expiré. Demande un nouveau code.';
  }
  if (
    code === 'auth/operation-not-allowed' ||
    code === 'auth/configuration-not-found' ||
    code === 'auth/captcha-check-failed' ||
    code === 'auth/invalid-app-credential'
  ) {
    return "La connexion par téléphone n’est pas encore activée dans la console Firebase du projet (Authentication > Sign-in method > Téléphone). Utilise Google pour le moment ou active le fournisseur Téléphone.";
  }
  if (message.includes('permission-denied') || message.includes('PERMISSION_DENIED')) {
    return 'Ce numéro de téléphone est déjà lié à un autre compte ou l’accès a été refusé.';
  }
  return 'Impossible de finaliser la connexion. Réessaie dans un instant.';
}

export function WelcomeScreen({
  onAuthenticated,
  pendingPhoneUser,
  onClearPendingPhoneUser,
  isModal = false,
  onClose,
  noticeMessage,
}: WelcomeScreenProps) {
  const [step, setStep] = useState<AuthStep>(pendingPhoneUser ? 'phone-name' : 'welcome');
  const [countryCode, setCountryCode] = useState('+225');
  const [localPhone, setLocalPhone] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [fullName, setFullName] = useState('');
  const [confirmedUser, setConfirmedUser] = useState<User | null>(pendingPhoneUser);
  const [confirmationResult, setConfirmationResult] = useState<ConfirmationResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showTermsModal, setShowTermsModal] = useState(false);

  const recaptchaRef = useRef<RecaptchaVerifier | null>(null);
  const recaptchaContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (pendingPhoneUser) {
      setConfirmedUser(pendingPhoneUser);
      setStep('phone-name');
    }
  }, [pendingPhoneUser]);

  useEffect(() => {
    return () => {
      if (recaptchaRef.current) {
        try {
          recaptchaRef.current.clear();
        } catch {
          // ignore cleanup error
        }
        recaptchaRef.current = null;
      }
    };
  }, []);

  const handleGoogleSignIn = async () => {
    setErrorMessage(null);
    setIsLoading(true);
    try {
      const credential = await signInWithPopup(auth, googleProvider);
      const wallet = await ensureUserWalletOnSignIn(credential.user, 'google');
      onAuthenticated(wallet);
    } catch (error) {
      setErrorMessage(mapAuthErrorToFrench(error));
    } finally {
      setIsLoading(false);
    }
  };

  const getOrCreateRecaptcha = () => {
    if (recaptchaRef.current) {
      return recaptchaRef.current;
    }
    if (!recaptchaContainerRef.current) {
      throw new Error('Conteneur reCAPTCHA indisponible.');
    }
    const verifier = new RecaptchaVerifier(auth, recaptchaContainerRef.current, {
      size: 'invisible',
    });
    recaptchaRef.current = verifier;
    return verifier;
  };

  const handleSendOtp = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);

    const digits = localPhone.replace(/\D/g, '');
    const normalizedPhone = `${countryCode}${digits}`;

    if (!BLUEPRINT_CONSTRAINTS.PHONE_PATTERN.test(normalizedPhone)) {
      setErrorMessage('Entre un numéro de téléphone valide (chiffres uniquement).');
      return;
    }

    setIsLoading(true);
    try {
      const verifier = getOrCreateRecaptcha();
      const result = await signInWithPhoneNumber(auth, normalizedPhone, verifier);
      setConfirmationResult(result);
      setStep('phone-otp');
    } catch (error) {
      if (recaptchaRef.current) {
        try {
          recaptchaRef.current.clear();
        } catch {
          // ignore
        }
        recaptchaRef.current = null;
      }
      setErrorMessage(mapAuthErrorToFrench(error));
    } finally {
      setIsLoading(false);
    }
  };

  const handleVerifyOtp = async (event: FormEvent) => {
    event.preventDefault();
    if (!confirmationResult) return;
    setErrorMessage(null);

    const cleanedCode = otpCode.replace(/\D/g, '');
    if (cleanedCode.length < 6) {
      setErrorMessage('Entre les 6 chiffres du code reçu par SMS.');
      return;
    }

    setIsLoading(true);
    try {
      const credential = await confirmationResult.confirm(cleanedCode);
      const existing = await fetchUserWallet(credential.user.uid);
      if (existing) {
        // Existing phone account: never ask for name again and never re-grant spins
        onAuthenticated(existing);
      } else {
        // New phone account: collect name once to display "Bonjour [nom]"
        setConfirmedUser(credential.user);
        setStep('phone-name');
      }
    } catch (error) {
      setErrorMessage(mapAuthErrorToFrench(error));
    } finally {
      setIsLoading(false);
    }
  };

  const handleCompletePhoneProfile = async (event: FormEvent) => {
    event.preventDefault();
    const targetUser = confirmedUser || auth.currentUser;
    if (!targetUser) {
      setStep('welcome');
      return;
    }

    const sanitized = sanitizeDisplayName(fullName, '');
    if (!sanitized) {
      setErrorMessage('Entre ton prénom ou ton nom pour continuer.');
      return;
    }

    setErrorMessage(null);
    setIsLoading(true);
    try {
      const wallet = await ensureUserWalletOnSignIn(targetUser, 'phone', sanitized);
      onClearPendingPhoneUser();
      onAuthenticated(wallet);
    } catch (error) {
      setErrorMessage(mapAuthErrorToFrench(error));
    } finally {
      setIsLoading(false);
    }
  };

  const resetToWelcome = () => {
    setErrorMessage(null);
    setOtpCode('');
    setConfirmationResult(null);
    onClearPendingPhoneUser();
    setStep('welcome');
  };

  return (
    <div
      className={
        isModal
          ? 'w-full bg-[#FFFFFF] text-[#070E24] rounded-t-3xl sm:rounded-3xl p-6 sm:p-8 max-h-[90dvh] overflow-y-auto relative'
          : 'min-h-screen w-full bg-[#FFFFFF] text-[#070E24] flex flex-col justify-between px-6 py-10 sm:py-14'
      }
    >
      {isModal && onClose && (
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-[#070E24] cursor-pointer"
          aria-label="Fermer"
        >
          <X className="w-5 h-5" />
        </button>
      )}
      <div className={isModal ? 'w-full' : 'w-full max-w-[440px] mx-auto flex-1 flex flex-col justify-center'}>
        {/* Small logo at top */}
        <div className={isModal ? 'mb-6 flex items-center gap-3 pr-10' : 'mb-10 flex items-center gap-3'}>
          <SpinFilsLogo size={isModal ? 32 : 40} variant="light" />
          <span className="font-display text-lg font-bold tracking-tight text-[#070E24]">
            Spin Fils
          </span>
        </div>

        {step === 'welcome' && (
          <div>
            <h1 className={isModal ? 'font-display text-2xl font-bold tracking-tight text-[#070E24] leading-snug mb-2' : 'font-display text-3xl sm:text-[34px] font-bold tracking-tight text-[#070E24] leading-[1.15] text-balance mb-4'}>
              {isModal ? 'Connecte-toi pour jouer' : 'Bienvenue sur Spin Fils'}
            </h1>
            <p className={isModal ? 'text-sm text-slate-600 leading-relaxed mb-6' : 'text-base text-slate-600 leading-relaxed mb-12'}>
              {noticeMessage || 'Tourne la roue, tente ta chance et gagne des récompenses.'}
            </p>

            {errorMessage && (
              <div
                role="alert"
                className="mb-6 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 leading-relaxed"
              >
                {errorMessage}
              </div>
            )}

            <div className="flex flex-col gap-3.5">
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={isLoading}
                className="w-full min-h-[54px] px-6 rounded-full border border-slate-300 bg-white text-[#070E24] text-[15px] font-semibold flex items-center justify-center gap-3 hover:bg-slate-50 active:scale-[0.99] transition-all disabled:opacity-60 cursor-pointer"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.3 0 6.08-1.09 8.11-2.96l-3.88-3.05c-1.1.74-2.51 1.18-4.23 1.18-3.25 0-6.01-2.19-6.99-5.14H1.01v3.14C3.03 21.18 7.21 24 12 24z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.01 14.03c-.25-.74-.39-1.54-.39-2.36 0-.82.14-1.62.39-2.36V6.17H1.01C.37 7.45 0 8.88 0 10.37c0 1.49.37 2.92 1.01 4.2l4-3.14z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.8 0 3.41.62 4.68 1.84l3.51-3.51C18.07 1.19 15.3 0 12 0 7.21 0 3.03 2.82 1.01 6.83l4 3.14c.98-2.95 3.74-5.22 6.99-5.22z"
                  />
                </svg>
                <span>Continuer avec Google</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setErrorMessage(null);
                  setStep('phone-input');
                }}
                disabled={isLoading}
                className="w-full min-h-[54px] px-6 rounded-full bg-[#070E24] text-white text-[15px] font-semibold flex items-center justify-center gap-3 hover:bg-[#0E1A3D] active:scale-[0.99] transition-all disabled:opacity-60 cursor-pointer"
              >
                <Phone className="w-[18px] h-[18px] text-[#FACC15]" aria-hidden="true" />
                <span>Continuer avec un numéro de téléphone</span>
              </button>

              {!isModal && <PWAInstallButton />}
            </div>
          </div>
        )}

        {step === 'phone-input' && (
          <form onSubmit={handleSendOtp}>
            <button
              type="button"
              onClick={resetToWelcome}
              className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-[#070E24] mb-8 min-h-[44px] cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Retour</span>
            </button>

            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#070E24] mb-3">
              Ton numéro de téléphone
            </h1>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed mb-8">
              Un numéro correspond à un seul compte Spin Fils. Nous allons t&apos;envoyer un code par SMS.
            </p>

            {errorMessage && (
              <div
                role="alert"
                className="mb-6 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 leading-relaxed"
              >
                {errorMessage}
              </div>
            )}

            <div className="flex gap-2.5 mb-8">
              <label className="sr-only" htmlFor="country-code">
                Indicatif pays
              </label>
              <select
                id="country-code"
                value={countryCode}
                onChange={(e) => setCountryCode(e.target.value)}
                className="h-[52px] px-3 rounded-2xl border border-slate-300 bg-white text-sm font-medium text-[#070E24] focus:outline-none focus:ring-2 focus:ring-[#070E24]"
              >
                {COUNTRY_CODES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>

              <label className="sr-only" htmlFor="phone-number">
                Numéro de téléphone
              </label>
              <input
                id="phone-number"
                type="tel"
                inputMode="tel"
                autoComplete="tel-national"
                placeholder="07 01 02 03 04"
                value={localPhone}
                onChange={(e) => setLocalPhone(e.target.value)}
                required
                className="flex-1 min-w-0 h-[52px] px-4 rounded-2xl border border-slate-300 bg-white text-base text-[#070E24] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#070E24] tabular-nums"
              />
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full min-h-[54px] px-6 rounded-full bg-[#070E24] text-white text-[15px] font-semibold hover:bg-[#0E1A3D] active:scale-[0.99] transition-all disabled:opacity-60 cursor-pointer"
            >
              {isLoading ? 'Envoi du code...' : 'Recevoir le code SMS'}
            </button>
          </form>
        )}

        {step === 'phone-otp' && (
          <form onSubmit={handleVerifyOtp}>
            <button
              type="button"
              onClick={() => {
                setErrorMessage(null);
                setStep('phone-input');
              }}
              className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-[#070E24] mb-8 min-h-[44px] cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Modifier le numéro</span>
            </button>

            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#070E24] mb-3">
              Code de vérification
            </h1>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed mb-8">
              Entre le code à 6 chiffres envoyé au{' '}
              <span className="font-semibold text-[#070E24] tabular-nums">
                {countryCode} {localPhone}
              </span>
              .
            </p>

            {errorMessage && (
              <div
                role="alert"
                className="mb-6 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 leading-relaxed"
              >
                {errorMessage}
              </div>
            )}

            <label className="sr-only" htmlFor="otp-code">
              Code SMS à 6 chiffres
            </label>
            <input
              id="otp-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              value={otpCode}
              onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              required
              className="w-full h-[56px] px-4 rounded-2xl border border-slate-300 bg-white text-center text-2xl font-bold tracking-[0.35em] text-[#070E24] placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-[#070E24] tabular-nums mb-8"
            />

            <button
              type="submit"
              disabled={isLoading}
              className="w-full min-h-[54px] px-6 rounded-full bg-[#070E24] text-white text-[15px] font-semibold hover:bg-[#0E1A3D] active:scale-[0.99] transition-all disabled:opacity-60 cursor-pointer"
            >
              {isLoading ? 'Vérification...' : 'Confirmer le code'}
            </button>
          </form>
        )}

        {step === 'phone-name' && (
          <form onSubmit={handleCompletePhoneProfile}>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#070E24] mb-3">
              Comment t&apos;appelles-tu ?
            </h1>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed mb-8">
              Ce nom apparaîtra dans ton portefeuille Spin Fils.
            </p>

            {errorMessage && (
              <div
                role="alert"
                className="mb-6 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 leading-relaxed"
              >
                {errorMessage}
              </div>
            )}

            <label className="sr-only" htmlFor="display-name">
              Prénom ou nom
            </label>
            <input
              id="display-name"
              type="text"
              autoComplete="name"
              maxLength={BLUEPRINT_CONSTRAINTS.DISPLAY_NAME_MAX_LENGTH}
              placeholder="Ton prénom ou nom"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
              className="w-full h-[54px] px-4 rounded-2xl border border-slate-300 bg-white text-base text-[#070E24] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#070E24] mb-8"
            />

            <button
              type="submit"
              disabled={isLoading}
              className="w-full min-h-[54px] px-6 rounded-full bg-[#FACC15] text-[#070E24] text-[15px] font-bold hover:bg-[#EAB308] active:scale-[0.99] transition-all disabled:opacity-60 cursor-pointer"
            >
              {isLoading ? 'Création du compte...' : 'Accéder à mon portefeuille'}
            </button>
          </form>
        )}

        <div ref={recaptchaContainerRef} id="recaptcha-container" />
      </div>

      {/* Bottom legal notice */}
      <footer className={isModal ? 'w-full pt-6 text-center space-y-1.5' : 'w-full max-w-[440px] mx-auto pt-8 text-center space-y-1.5'}>
        <p className="text-xs text-slate-500 leading-relaxed">
          En continuant, tu acceptes les{' '}
          <button
            type="button"
            onClick={() => setShowTermsModal(true)}
            className="underline underline-offset-2 text-slate-700 hover:text-[#070E24] cursor-pointer"
          >
            conditions d&apos;utilisation de Filsproduction
          </button>
          .
        </p>
        {!isModal && (
          <p className="text-xs text-slate-400">
            Fils TSIBA
          </p>
        )}
      </footer>

      {showTermsModal && (
        <div
          className="fixed inset-0 z-50 bg-[#070E24]/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="terms-title"
        >
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-6 sm:p-8 border border-slate-200">
            <div className="flex items-center justify-between mb-4">
              <h2 id="terms-title" className="font-display text-lg font-bold text-[#070E24]">
                Conditions d&apos;utilisation
              </h2>
              <button
                type="button"
                onClick={() => setShowTermsModal(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-[#070E24] cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3 text-sm text-slate-600 leading-relaxed mb-6">
              <p>
                L&apos;accès à Spin Fils nécessite la création d&apos;un compte personnel via Google ou numéro de téléphone.
              </p>
              <p>
                Chaque numéro de téléphone est strictement limité à un seul compte. Les 2 tours gratuits démo sont offerts une seule fois lors de l&apos;ouverture du compte.
              </p>
              <p>
                Les gains obtenus durant la phase démo servent à découvrir la roue et ne sont pas retirables.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowTermsModal(false)}
              className="w-full min-h-[48px] rounded-full bg-[#070E24] text-white text-sm font-semibold hover:bg-[#0E1A3D] transition-colors cursor-pointer"
            >
              Compris
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
