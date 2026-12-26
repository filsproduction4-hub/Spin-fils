import { MouseEvent, useEffect, useRef, useState } from 'react';
import { Banknote, Check, Copy, LogOut, UserRound, Wallet, X } from 'lucide-react';
import { auth } from '../firebase';
import {
  checkSasPayPaymentStatus,
  createPendingPaymentDoc,
  createSasPayCheckoutSession,
  creditVerifiedSasPayPayment,
  executeWheelSpin,
  fetchPaymentConfig,
  fetchPaymentRecord,
  markSasPayPaymentFailed,
  markServerPaymentClaimed,
  PaymentConfigResponse,
} from '../services/walletService';
import { BLUEPRINT_CONSTRAINTS, SpinMode, UserWallet } from '../types';
import {
  pickWeightedSliceIndex,
  randomUnit,
  simulateSpins,
  WHEEL_SLICES,
  WheelSlice,
} from '../wheelConfig';
import { PWAInstallButton } from './PWAInstallButton';
import { SpinFilsLogo } from './SpinFilsLogo';

const ADMIN_EMAIL = 'tsibafils04@gmail.com';
const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 120000;
const PENDING_PAYMENT_KEY_PREFIX = 'spin_fils_pending_payment_';
const SLICE_COUNT = WHEEL_SLICES.length;
const SLICE_ANGLE = 360 / SLICE_COUNT; // 40 deg
const WHEEL_CENTER = 210;
const WHEEL_RADIUS = 188;
const TEXT_RADIUS = 122;
const SPIN_DURATION_MS = 4200; // Fast start, smooth deceleration, crisp stop (<= 4.5s)
const POST_PAYMENT_GUARD_MS = 900; // Prevents accidental tap-through right after payment

function getPendingStorageKey(uid: string): string {
  return `${PENDING_PAYMENT_KEY_PREFIX}${uid}`;
}

function clearPaymentRefFromUrl(): void {
  const url = new URL(window.location.href);
  if (url.searchParams.has('payment_ref')) {
    url.searchParams.delete('payment_ref');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  }
}

function easeOutQuart(t: number): number {
  return 1 - Math.pow(1 - t, 4);
}

function describeSlicePath(index: number): string {
  const startDeg = index * SLICE_ANGLE;
  const endDeg = startDeg + SLICE_ANGLE;
  const startRad = ((startDeg - 90) * Math.PI) / 180;
  const endRad = ((endDeg - 90) * Math.PI) / 180;

  const x1 = WHEEL_CENTER + WHEEL_RADIUS * Math.cos(startRad);
  const y1 = WHEEL_CENTER + WHEEL_RADIUS * Math.sin(startRad);
  const x2 = WHEEL_CENTER + WHEEL_RADIUS * Math.cos(endRad);
  const y2 = WHEEL_CENTER + WHEEL_RADIUS * Math.sin(endRad);

  return `M ${WHEEL_CENTER} ${WHEEL_CENTER} L ${x1.toFixed(3)} ${y1.toFixed(3)} A ${WHEEL_RADIUS} ${WHEEL_RADIUS} 0 0 1 ${x2.toFixed(3)} ${y2.toFixed(3)} Z`;
}

function getSliceEffectDescription(slice: WheelSlice): string {
  if (slice.moneyDelta > 0) {
    return `Ajouté à ton argent gagné (${slice.creditLabel})`;
  }
  if (slice.pointsDelta > 0) {
    return `Ajouté à ton solde de points (${slice.creditLabel})`;
  }
  if (slice.toursRewardDelta > 0) {
    return `Tours bonus crédités (${slice.creditLabel})`;
  }
  if (slice.toursRewardDelta < 0) {
    return `Déduit de tes tours (${slice.creditLabel})`;
  }
  return 'Aucun gain sur ce tour';
}

interface LandedOutcome {
  slice: WheelSlice;
  mode: SpinMode;
  creditSummary: string;
}

interface WheelScreenProps {
  wallet: UserWallet | null;
  onOpenWallet: () => void;
  onRequestAuth: (notice?: string) => void;
  onSignOut: () => Promise<void>;
  onWalletUpdated: (updated: UserWallet) => void;
}

export function WheelScreen({
  wallet,
  onOpenWallet,
  onRequestAuth,
  onSignOut,
  onWalletUpdated,
}: WheelScreenProps) {
  const [isSpinning, setIsSpinning] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isPaying, setIsPaying] = useState(false);
  const [isConfirmingPayment, setIsConfirmingPayment] = useState(false);
  const [frozenWallet, setFrozenWallet] = useState<UserWallet | null>(null);
  const [landedOutcome, setLandedOutcome] = useState<LandedOutcome | null>(null);
  const [paymentMessage, setPaymentMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [simCounts, setSimCounts] = useState<Record<string, number> | null>(null);
  const [showWebhookModal, setShowWebhookModal] = useState(false);
  const [paymentConfig, setPaymentConfig] = useState<PaymentConfigResponse | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [pendingCheckoutUrl, setPendingCheckoutUrl] = useState<string | null>(null);
  const [activePaymentRef, setActivePaymentRef] = useState<string | null>(null);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [showWithdrawalsModal, setShowWithdrawalsModal] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);

  const wheelSvgRef = useRef<SVGSVGElement | null>(null);
  const rotationRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const paymentGuardUntilRef = useRef(0);
  const activePollingRef = useRef<string | null>(null);

  const isAuthenticated = Boolean(wallet);
  const walletUid = wallet?.uid ?? null;

  // Admin-only visibility (verified Fils Tanety Google account)
  const isAdminAccount =
    isAuthenticated &&
    Boolean(auth.currentUser?.emailVerified) &&
    (auth.currentUser?.email ?? '').toLowerCase() === ADMIN_EMAIL;

  const stopAnimationFrame = () => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopAnimationFrame();
    };
  }, []);

  useEffect(() => {
    if (walletUid) {
      setErrorMessage((prev) =>
        prev === "Connecte-toi d'abord pour acheter un tour." ? null : prev
      );
    } else {
      setShowAccountMenu(false);
      setShowWithdrawalsModal(false);
      setShowLogoutConfirm(false);
    }
  }, [walletUid]);

  const handleConfirmSignOut = async () => {
    setIsSigningOut(true);
    try {
      await onSignOut();
      setShowLogoutConfirm(false);
      setShowAccountMenu(false);
      setShowWithdrawalsModal(false);
      setLandedOutcome(null);
      setPaymentMessage(null);
      setErrorMessage(null);
    } finally {
      setIsSigningOut(false);
    }
  };

  const accountContact =
    wallet?.email || auth.currentUser?.email || wallet?.phoneNumber || '';

  // Poll SasPay payment confirmation automatically on return (every 3s for up to 2 minutes)
  useEffect(() => {
    if (!walletUid) return;

    const urlParams = new URLSearchParams(window.location.search);
    const urlRef = urlParams.get('payment_ref')?.trim() || '';
    const storageKey = getPendingStorageKey(walletUid);
    const storedRef = (() => {
      try {
        return window.localStorage.getItem(storageKey)?.trim() || '';
      } catch {
        return '';
      }
    })();

    const candidateRef = activePaymentRef || urlRef || storedRef;
    if (!candidateRef || !BLUEPRINT_CONSTRAINTS.REFERENCE_PATTERN.test(candidateRef)) {
      return;
    }
    if (activePollingRef.current === candidateRef) {
      return;
    }

    activePollingRef.current = candidateRef;
    let cancelled = false;
    let timeoutId: number | null = null;
    const deadline = Date.now() + POLL_TIMEOUT_MS;

    const cleanupPendingRef = () => {
      clearPaymentRefFromUrl();
      setPendingCheckoutUrl(null);
      setActivePaymentRef(null);
      try {
        window.localStorage.removeItem(storageKey);
      } catch {
        // Ignore storage restrictions
      }
    };

    const failAndStop = async () => {
      await markSasPayPaymentFailed(walletUid, candidateRef);
      if (cancelled) return;
      cleanupPendingRef();
      setIsConfirmingPayment(false);
      setPaymentMessage(null);
      setErrorMessage('Paiement non confirmé.');
      activePollingRef.current = null;
    };

    let resolvedSessionId: string | undefined;

    const pollStatus = async () => {
      if (cancelled) return;

      try {
        const statusRes = await checkSasPayPaymentStatus(candidateRef, resolvedSessionId);
        if (cancelled) return;

        if (statusRes.status === 'SUCCESS') {
          stopAnimationFrame();
          paymentGuardUntilRef.current = Date.now() + POST_PAYMENT_GUARD_MS;

          const creditRes = await creditVerifiedSasPayPayment(walletUid, candidateRef);
          await markServerPaymentClaimed(candidateRef);
          if (cancelled) return;

          cleanupPendingRef();
          onWalletUpdated(creditRes.updatedWallet);
          paymentGuardUntilRef.current = Date.now() + POST_PAYMENT_GUARD_MS;
          setIsConfirmingPayment(false);
          setErrorMessage(null);
          setLandedOutcome(null);

          if (!creditRes.alreadyCredited || Boolean(urlRef)) {
            if (creditRes.wasNegative) {
              if (creditRes.updatedWallet.toursDisponibles === 0) {
                setPaymentMessage('Remboursement confirmé. Paie un tour pour jouer.');
              } else {
                setPaymentMessage('Remboursement confirmé.');
              }
            } else {
              setPaymentMessage('Paiement confirmé, +1 tour.');
            }
          }
          activePollingRef.current = null;
          return;
        }

        if (statusRes.status === 'FAILED') {
          await failAndStop();
          return;
        }
      } catch (error) {
        if (
          error instanceof Error &&
          (error.message.includes('Transaction introuvable') ||
            error.message.includes('Session de paiement introuvable'))
        ) {
          if (cancelled) return;
          cleanupPendingRef();
          setIsConfirmingPayment(false);
          setPaymentMessage(null);
          setErrorMessage(urlRef ? 'Paiement non confirmé.' : null);
          activePollingRef.current = null;
          return;
        }
        // Transient network error: keep polling until deadline
      }

      if (Date.now() >= deadline) {
        await failAndStop();
        return;
      }

      timeoutId = window.setTimeout(pollStatus, POLL_INTERVAL_MS);
    };

    const startVerification = async () => {
      const record = await fetchPaymentRecord(walletUid, candidateRef);
      if (cancelled) return;

      // If no Firestore record exists or it was already resolved, clean up silently
      if (!record || record.credited || record.status !== 'PENDING') {
        cleanupPendingRef();
        activePollingRef.current = null;
        return;
      }

      resolvedSessionId = record.sessionId;
      setIsConfirmingPayment(true);
      setErrorMessage(null);
      setLandedOutcome(null);
      setPaymentMessage('Confirmation du paiement en cours...');
      void pollStatus();
    };

    void startVerification();

    return () => {
      cancelled = true;
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
      if (activePollingRef.current === candidateRef) {
        activePollingRef.current = null;
      }
    };
  }, [walletUid, onWalletUpdated, activePaymentRef]);

  // Freeze displayed money/points during the spin so rewards reveal on landing
  const activeWallet = isSpinning && frozenWallet ? frozenWallet : wallet;
  const toursRestants = activeWallet?.toursDisponibles ?? 0;
  const pointsFils = activeWallet?.pointsFils ?? 0;
  const isPaidMode = activeWallet?.hasPaidMode === true;
  const isNegative = isAuthenticated && toursRestants < 0;
  const toursToRepay = isNegative ? Math.abs(toursRestants) : 0;
  const isBusy = isSpinning || isSubmitting || isPaying || isConfirmingPayment;

  const handleRunSimulation = () => {
    if (!isAdminAccount) return;
    setSimCounts(simulateSpins(100));
  };

  const handleOpenWebhookModal = async () => {
    if (!isAdminAccount) return;
    setShowWebhookModal(true);
    setCopiedWebhook(false);
    try {
      const cfg = await fetchPaymentConfig();
      setPaymentConfig(cfg);
    } catch {
      setPaymentConfig(null);
    }
  };

  const handleCopyWebhookUrl = async () => {
    if (!paymentConfig?.webhookUrl) return;
    try {
      await navigator.clipboard.writeText(paymentConfig.webhookUrl);
      setCopiedWebhook(true);
      window.setTimeout(() => setCopiedWebhook(false), 2000);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  const handleSpin = async (event: MouseEvent<HTMLButtonElement>) => {
    if (!event.isTrusted) return;
    if (!wallet) {
      onRequestAuth("Connecte-toi d'abord pour tourner la roue.");
      return;
    }
    if (Date.now() < paymentGuardUntilRef.current) return;
    if (isBusy || toursRestants <= 0) return;

    stopAnimationFrame();
    setErrorMessage(null);
    setPaymentMessage(null);
    setLandedOutcome(null);
    setIsSubmitting(true);

    try {
      // Step 1: Pick result FIRST using exact weighted probabilities (sum = 1000)
      const selectedIndex = pickWeightedSliceIndex();
      const selectedSlice = WHEEL_SLICES[selectedIndex];

      // Persist spin outcome and history atomically before animating
      const result = await executeWheelSpin(wallet.uid, selectedSlice);

      // Freeze money & points during spin while showing 1 spin immediately consumed
      setFrozenWallet({
        ...wallet,
        toursDisponibles: wallet.toursDisponibles - 1,
      });

      // Step 2: Calculate exact target rotation landing cleanly inside the slice
      const startRotation = rotationRef.current;
      const jitter = randomUnit() * 18 - 9;
      const desiredMod =
        (360 - (selectedIndex * SLICE_ANGLE + SLICE_ANGLE / 2) + jitter + 360) % 360;
      const currentMod = ((startRotation % 360) + 360) % 360;
      const delta = (desiredMod - currentMod + 360) % 360;
      const extraFullSpins = 4 + Math.floor(randomUnit() * 2); // 4 or 5 crisp full turns
      const totalDelta = extraFullSpins * 360 + delta;
      const targetRotation = startRotation + totalDelta;

      setIsSubmitting(false);
      setIsSpinning(true);

      // Strict clock-driven rAF animation: guaranteed <= 4.2s with crisp net stop
      const startTime = performance.now();

      const step = (now: number) => {
        const elapsed = now - startTime;
        const progress = Math.min(elapsed / SPIN_DURATION_MS, 1);
        const eased = easeOutQuart(progress);
        const currentAngle = startRotation + totalDelta * eased;

        rotationRef.current = currentAngle;
        if (wheelSvgRef.current) {
          wheelSvgRef.current.style.transform = `rotate(${currentAngle.toFixed(3)}deg)`;
        }

        if (progress < 1) {
          rafRef.current = window.requestAnimationFrame(step);
        } else {
          rotationRef.current = targetRotation;
          if (wheelSvgRef.current) {
            wheelSvgRef.current.style.transform = `rotate(${targetRotation.toFixed(3)}deg)`;
          }
          rafRef.current = null;
          setIsSpinning(false);
          setFrozenWallet(null);
          onWalletUpdated(result.updatedWallet);
          setLandedOutcome({
            slice: selectedSlice,
            mode: result.mode,
            creditSummary: result.creditSummary,
          });
        }
      };

      rafRef.current = window.requestAnimationFrame(step);
    } catch (error) {
      stopAnimationFrame();
      setIsSubmitting(false);
      setIsSpinning(false);
      setFrozenWallet(null);
      if (error instanceof Error && error.message.includes('Aucun tour disponible')) {
        setErrorMessage('Aucun tour disponible.');
      } else {
        setErrorMessage('Impossible de lancer le tour pour le moment. Réessaie dans un instant.');
      }
    }
  };

  const handleSasPayPayment = async (event: MouseEvent<HTMLButtonElement>) => {
    if (!event.isTrusted) return;
    if (!wallet) {
      setErrorMessage("Connecte-toi d'abord pour acheter un tour.");
      onRequestAuth("Connecte-toi d'abord pour payer ton tour par Mobile Money et jouer.");
      return;
    }
    if (isBusy || wallet.toursDisponibles > 0) return;

    stopAnimationFrame();
    paymentGuardUntilRef.current = Date.now() + POST_PAYMENT_GUARD_MS;

    const motif = wallet.toursDisponibles < 0 ? 'remboursement' : 'achat_tour';
    setErrorMessage(null);
    setPaymentMessage(null);
    setLandedOutcome(null);
    setIsPaying(true);

    try {
      const session = await createSasPayCheckoutSession(motif);
      await createPendingPaymentDoc(wallet.uid, session);

      try {
        window.localStorage.setItem(getPendingStorageKey(wallet.uid), session.reference);
      } catch {
        // URL query param return_url still handles polling
      }

      // Detect if running inside an iframe (e.g. AI Studio preview)
      // Navigating an iframe to SasPay causes a white page due to X-Frame-Options/CSP.
      const isEmbedded = (() => {
        try {
          return window.self !== window.top;
        } catch {
          return true;
        }
      })();

      if (isEmbedded) {
        setPendingCheckoutUrl(session.checkoutUrl);
        setActivePaymentRef(session.reference);
        setIsPaying(false);
        return;
      }

      // Standalone browser tab: redirect directly to SasPay checkout session page
      window.location.assign(session.checkoutUrl);
    } catch (error) {
      setIsPaying(false);
      setPendingCheckoutUrl(null);
      setActivePaymentRef(null);
      if (error instanceof Error && error.message) {
        setErrorMessage(error.message);
      } else {
        setErrorMessage('Impossible de lancer le paiement SasPay pour le moment.');
      }
    }
  };

  return (
    <div className="min-h-[100dvh] w-full bg-[#F8FAFC] text-[#070E24] overflow-x-hidden">
      {/* FIRST SCREEN: Entirely visible without scrolling on mobile */}
      <section className="min-h-[100dvh] w-full flex flex-col justify-between">
        {/* 1. Compact Top Bar */}
        <header className="w-full bg-white border-b border-slate-200 shrink-0">
          <div className="max-w-3xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 whitespace-nowrap shrink-0">
              <SpinFilsLogo size={28} variant="light" />
              <span className="font-display text-base font-bold tracking-tight text-[#070E24]">
                Spin Fils
              </span>
            </div>

            {isAuthenticated ? (
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex items-center gap-2 text-xs sm:text-sm tabular-nums text-slate-600 whitespace-nowrap">
                  <span>
                    <strong className="font-semibold text-[#070E24]">
                      {pointsFils.toLocaleString('fr-FR')}
                    </strong>{' '}
                    pts
                  </span>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span className={isNegative ? 'text-red-600 font-semibold' : ''}>
                    <strong
                      className={`font-semibold ${isNegative ? 'text-red-600' : 'text-[#070E24]'}`}
                    >
                      {toursRestants.toLocaleString('fr-FR')}
                    </strong>{' '}
                    {Math.abs(toursRestants) <= 1 ? 'tour' : 'tours'}
                  </span>
                </div>

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setShowAccountMenu((prev) => !prev)}
                    aria-label="Ouvrir le menu compte"
                    aria-expanded={showAccountMenu}
                    aria-haspopup="menu"
                    className="w-10 h-10 rounded-full bg-[#070E24] text-[#FACC15] flex items-center justify-center hover:bg-[#0E1A3D] shrink-0 cursor-pointer ring-2 ring-[#FACC15]/40"
                  >
                    <UserRound className="w-5 h-5" aria-hidden="true" />
                  </button>

                  {showAccountMenu && wallet && (
                    <>
                      <div
                        className="fixed inset-0 z-40"
                        onClick={() => setShowAccountMenu(false)}
                        aria-hidden="true"
                      />
                      <div
                        role="menu"
                        aria-label="Menu compte"
                        className="fixed sm:absolute right-4 sm:right-0 top-16 sm:top-12 z-50 w-[min(92vw,300px)] bg-white border border-slate-200 rounded-3xl shadow-xl p-5 flex flex-col gap-4"
                      >
                        <div className="border-b border-slate-100 pb-3.5">
                          <p className="font-display text-base font-bold text-[#070E24] truncate">
                            {wallet.displayName}
                          </p>
                          {accountContact && (
                            <p className="text-xs text-slate-500 truncate mt-0.5">
                              {accountContact}
                            </p>
                          )}
                        </div>

                        <div className="space-y-2.5 text-sm border-b border-slate-100 pb-3.5">
                          <div className="flex items-center justify-between">
                            <span className="text-slate-500">Solde FCFA</span>
                            <span className="font-semibold text-[#070E24] tabular-nums">
                              {wallet.argentGagne.toLocaleString('fr-FR')} FCFA
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-slate-500">Points Fils</span>
                            <span className="font-semibold text-[#070E24] tabular-nums">
                              {wallet.pointsFils.toLocaleString('fr-FR')}
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-slate-500">Tours restants</span>
                            <span
                              className={`font-semibold tabular-nums ${
                                isNegative ? 'text-red-600' : 'text-[#070E24]'
                              }`}
                            >
                              {wallet.toursDisponibles.toLocaleString('fr-FR')}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-col gap-1.5">
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setShowAccountMenu(false);
                              setShowWithdrawalsModal(true);
                            }}
                            className="w-full min-h-[44px] px-3.5 rounded-2xl text-sm font-medium text-[#070E24] hover:bg-slate-100 flex items-center gap-2.5 text-left cursor-pointer"
                          >
                            <Banknote className="w-4 h-4 text-slate-600 shrink-0" aria-hidden="true" />
                            <span>Mes demandes de retrait</span>
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            disabled={isBusy}
                            onClick={() => {
                              setShowAccountMenu(false);
                              onOpenWallet();
                            }}
                            className="w-full min-h-[44px] px-3.5 rounded-2xl text-sm font-medium text-[#070E24] hover:bg-slate-100 flex items-center gap-2.5 text-left disabled:opacity-40 cursor-pointer"
                          >
                            <Wallet className="w-4 h-4 text-slate-600 shrink-0" aria-hidden="true" />
                            <span>Mon portefeuille</span>
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setShowAccountMenu(false);
                              setShowLogoutConfirm(true);
                            }}
                            className="w-full min-h-[44px] px-3.5 rounded-2xl bg-red-600 text-white text-sm font-semibold hover:bg-red-700 flex items-center justify-center gap-2 mt-1.5 cursor-pointer"
                          >
                            <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
                            <span>Se déconnecter</span>
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => onRequestAuth()}
                className="min-h-[38px] px-4 rounded-full bg-[#070E24] text-white text-xs sm:text-sm font-semibold hover:bg-[#0E1A3D] whitespace-nowrap shrink-0 cursor-pointer"
              >
                Se connecter
              </button>
            )}
          </div>
        </header>

        {/* Main above-the-fold arena */}
        <main className="flex-1 w-full max-w-3xl mx-auto px-4 pt-3 pb-4 sm:py-5 flex flex-col items-center justify-between gap-2 sm:gap-4">
          {/* 2. Short, clear title */}
          <h1 className="font-display text-lg sm:text-2xl font-bold tracking-tight text-[#070E24] text-center leading-snug max-w-md text-balance shrink-0">
            Tourne la roue, gagne des points, retire ton argent
          </h1>

          {/* 3. Large centered wheel — fully visible on small phones without scrolling */}
          <div className="flex-1 flex items-center justify-center w-full py-1">
            <div
              className={`relative w-[min(86vw,370px,49dvh)] h-[min(86vw,370px,49dvh)] flex items-center justify-center ${
                !isSpinning && !isSubmitting ? 'animate-wheel-idle' : ''
              }`}
            >
              {/* Fixed Top Pointer Arrow */}
              <div
                aria-hidden="true"
                className="absolute -top-2.5 left-1/2 -translate-x-1/2 z-20"
              >
                <svg width="34" height="30" viewBox="0 0 36 32" fill="none">
                  <path
                    d="M18 30L3.5 5C2.8 3.9 3.6 2.5 4.9 2.5H31.1C32.4 2.5 33.2 3.9 32.5 5L18 30Z"
                    fill="#FACC15"
                    stroke="#070E24"
                    strokeWidth="3"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>

              {/* Rotating Wheel SVG (no CSS transition; driven exclusively by rAF on click) */}
              <svg
                ref={wheelSvgRef}
                viewBox="0 0 420 420"
                className="w-full h-full select-none"
                style={{ transform: `rotate(${rotationRef.current.toFixed(3)}deg)` }}
                aria-label="Roue Spin Fils à 9 cases"
              >
                <circle cx={WHEEL_CENTER} cy={WHEEL_CENTER} r={WHEEL_RADIUS + 10} fill="#070E24" />
                <circle cx={WHEEL_CENTER} cy={WHEEL_CENTER} r={WHEEL_RADIUS + 3} fill="#FACC15" />

                {WHEEL_SLICES.map((slice, index) => {
                  const midDeg = index * SLICE_ANGLE + SLICE_ANGLE / 2;
                  const isLeftHalf = midDeg > 180;
                  const textTransform = isLeftHalf
                    ? `rotate(${midDeg - 270} ${WHEEL_CENTER} ${WHEEL_CENTER})`
                    : `rotate(${midDeg - 90} ${WHEEL_CENTER} ${WHEEL_CENTER})`;
                  const textX = isLeftHalf
                    ? WHEEL_CENTER - TEXT_RADIUS
                    : WHEEL_CENTER + TEXT_RADIUS;
                  const isTwoLines = slice.lines.length === 2;

                  return (
                    <g key={slice.id}>
                      <path
                        d={describeSlicePath(index)}
                        fill={slice.bg}
                        stroke="#070E24"
                        strokeWidth="1.5"
                      />
                      {isTwoLines ? (
                        <text
                          fill={slice.textColor}
                          fontSize="13.5"
                          fontWeight="700"
                          fontFamily="Plus Jakarta Sans, DM Sans, sans-serif"
                          textAnchor="middle"
                          transform={textTransform}
                        >
                          <tspan x={textX} y={WHEEL_CENTER - 4}>
                            {slice.lines[0]}
                          </tspan>
                          <tspan x={textX} y={WHEEL_CENTER + 13}>
                            {slice.lines[1]}
                          </tspan>
                        </text>
                      ) : (
                        <text
                          x={textX}
                          y={WHEEL_CENTER + 5}
                          fill={slice.textColor}
                          fontSize="14.5"
                          fontWeight="700"
                          fontFamily="Plus Jakarta Sans, DM Sans, sans-serif"
                          textAnchor="middle"
                          transform={textTransform}
                        >
                          {slice.lines[0]}
                        </text>
                      )}
                    </g>
                  );
                })}

                <circle
                  cx={WHEEL_CENTER}
                  cy={WHEEL_CENTER}
                  r="28"
                  fill="#070E24"
                  stroke="#FACC15"
                  strokeWidth="4"
                />
                <circle cx={WHEEL_CENTER} cy={WHEEL_CENTER} r="8" fill="#FACC15" />
              </svg>
            </div>
          </div>

          {/* 4 & 5. Action button + reassuring line */}
          <div className="w-full max-w-md flex flex-col items-center text-center gap-2.5 shrink-0">
            {errorMessage && (
              <div
                role="alert"
                className="w-full rounded-2xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700"
              >
                {errorMessage}
              </div>
            )}

            {pendingCheckoutUrl && isConfirmingPayment && (
              <div className="w-full rounded-2xl border border-[#070E24]/20 bg-white p-3.5 flex flex-col gap-2.5">
                <p className="text-xs sm:text-sm text-[#070E24] leading-snug">
                  Ouvre la page sécurisée SasPay pour finaliser ton paiement (1 tour : 311 FCFA, frais inclus). Cette fenêtre détectera automatiquement la confirmation.
                </p>
                <a
                  href={pendingCheckoutUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full min-h-[46px] px-6 rounded-full bg-[#FACC15] text-[#000000] font-display text-sm font-bold flex items-center justify-center hover:bg-[#EAB308]"
                >
                  Ouvrir le paiement SasPay
                </a>
              </div>
            )}

            {paymentMessage && !isSpinning && !landedOutcome && (
              <div
                role="status"
                className={`w-full rounded-2xl border px-4 py-2 text-sm font-semibold ${
                  isConfirmingPayment
                    ? 'border-[#070E24]/20 bg-white text-[#070E24]'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                }`}
              >
                {paymentMessage}
              </div>
            )}

            {isNegative && !isSpinning && (
              <div
                role="alert"
                className="w-full rounded-2xl border border-red-300 bg-red-50 px-4 py-2 text-sm font-semibold text-red-700 tabular-nums"
              >
                Il te reste {toursToRepay} tour{toursToRepay > 1 ? 's' : ''} à rembourser.
              </div>
            )}

            {landedOutcome && !isSpinning && (
              <div
                aria-live="polite"
                className="w-full bg-white border border-slate-200 rounded-2xl px-4 py-3"
              >
                <p className="font-display text-lg sm:text-xl font-bold tracking-tight text-[#070E24] leading-snug">
                  Tu tombes sur {landedOutcome.slice.label}
                </p>
                {landedOutcome.mode === 'demo' ? (
                  <p className="text-xs text-slate-500 mt-0.5">
                    Tour d&apos;essai, gain non crédité.
                  </p>
                ) : (
                  <p
                    className={`text-sm font-semibold mt-0.5 tabular-nums ${
                      landedOutcome.slice.toursRewardDelta < 0
                        ? 'text-red-600'
                        : landedOutcome.slice.moneyDelta > 0 ||
                            landedOutcome.slice.pointsDelta > 0 ||
                            landedOutcome.slice.toursRewardDelta > 0
                          ? 'text-emerald-700'
                          : 'text-slate-600'
                    }`}
                  >
                    {landedOutcome.creditSummary}
                  </p>
                )}
              </div>
            )}

            {/* Single Action Button */}
            {isConfirmingPayment ? (
              <button
                key="btn-confirming"
                type="button"
                disabled
                className="w-full min-h-[54px] px-6 rounded-full bg-[#070E24] text-white font-display text-[15px] font-bold opacity-70 cursor-not-allowed"
              >
                Confirmation...
              </button>
            ) : isSpinning || isSubmitting ? (
              <button
                key="btn-spinning"
                type="button"
                disabled
                className="w-full min-h-[54px] px-6 rounded-full bg-[#FACC15] text-[#000000] font-display text-base font-bold opacity-70 cursor-not-allowed"
              >
                {isSpinning ? 'La roue tourne...' : 'Préparation...'}
              </button>
            ) : isAuthenticated && toursRestants > 0 ? (
              <button
                key="btn-spin"
                type="button"
                onClick={handleSpin}
                className="w-full min-h-[56px] px-6 rounded-full bg-[#FACC15] text-[#000000] font-display text-base font-extrabold tracking-wide flex flex-col items-center justify-center leading-tight hover:bg-[#EAB308] active:scale-[0.99] cursor-pointer"
              >
                <span>TOURNER</span>
                <span className="text-[11px] font-semibold text-[#070E24] tracking-normal mt-0.5">
                  {isPaidMode ? 'Tour payant' : 'Tour gratuit démo'}
                </span>
              </button>
            ) : isAuthenticated && toursRestants < 0 ? (
              <button
                key="btn-pay-repay"
                type="button"
                onClick={handleSasPayPayment}
                disabled={isPaying}
                className="w-full min-h-[56px] px-5 rounded-full bg-[#070E24] text-white font-display text-sm sm:text-[15px] font-bold hover:bg-[#0E1A3D] disabled:opacity-60 cursor-pointer leading-snug"
              >
                {isPaying
                  ? 'Redirection vers SasPay...'
                  : 'Payer 311 FCFA, frais inclus, pour rembourser'}
              </button>
            ) : (
              <button
                key="btn-pay-zero"
                type="button"
                onClick={handleSasPayPayment}
                disabled={isPaying}
                className="w-full min-h-[56px] px-5 rounded-full bg-[#070E24] text-white font-display text-sm sm:text-[15px] font-bold hover:bg-[#0E1A3D] disabled:opacity-60 cursor-pointer leading-snug"
              >
                {isPaying
                  ? 'Redirection vers SasPay...'
                  : 'Payer 311 FCFA, frais inclus, pour 1 tour'}
              </button>
            )}

            {/* 5. Reassuring line */}
            <p className="text-xs text-slate-500 leading-snug tabular-nums">
              Paiement Airtel et MTN MoMo, retrait dès 2 000 FCFA
            </p>
          </div>
        </main>
      </section>

      {/* BELOW THE FOLD: Visible only when scrolling */}
      <div className="w-full bg-white border-t border-slate-200">
        <div className="max-w-3xl mx-auto px-6 py-12 sm:py-16 flex flex-col gap-12">
          {/* How it works — 3 simple steps */}
          <section aria-labelledby="how-it-works-title">
            <h2
              id="how-it-works-title"
              className="font-display text-xl sm:text-2xl font-bold tracking-tight text-[#070E24] mb-6"
            >
              Comment ça marche
            </h2>
            <ol className="divide-y divide-slate-100 border-t border-b border-slate-100">
              <li className="py-4 flex items-baseline gap-4">
                <span className="font-display text-lg font-extrabold text-[#FACC15] bg-[#070E24] w-8 h-8 rounded-full inline-flex items-center justify-center shrink-0 tabular-nums">
                  1
                </span>
                <p className="text-[15px] font-medium text-[#070E24]">
                  Paie ton tour par MoMo
                </p>
              </li>
              <li className="py-4 flex items-baseline gap-4">
                <span className="font-display text-lg font-extrabold text-[#FACC15] bg-[#070E24] w-8 h-8 rounded-full inline-flex items-center justify-center shrink-0 tabular-nums">
                  2
                </span>
                <p className="text-[15px] font-medium text-[#070E24]">
                  Tourne la roue et gagne des points
                </p>
              </li>
              <li className="py-4 flex items-baseline gap-4">
                <span className="font-display text-lg font-extrabold text-[#FACC15] bg-[#070E24] w-8 h-8 rounded-full inline-flex items-center justify-center shrink-0 tabular-nums">
                  3
                </span>
                <p className="text-[15px] font-medium text-[#070E24]">
                  Retire ton argent dès 2 000 FCFA
                </p>
              </li>
            </ol>
          </section>

          {/* Prize table of every slice */}
          <section aria-labelledby="prizes-table-title">
            <h2
              id="prizes-table-title"
              className="font-display text-xl sm:text-2xl font-bold tracking-tight text-[#070E24] mb-6"
            >
              Gains possibles sur la roue
            </h2>
            <div className="border border-slate-200 rounded-3xl overflow-hidden">
              <table className="w-full text-left border-collapse">
                <thead className="bg-[#F8FAFC] border-b border-slate-200">
                  <tr>
                    <th className="px-4 sm:px-6 py-3 text-xs font-semibold text-slate-500">
                      Case
                    </th>
                    <th className="px-4 sm:px-6 py-3 text-xs font-semibold text-slate-500">
                      Effet / Gain
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {WHEEL_SLICES.map((slice) => (
                    <tr key={slice.id}>
                      <td className="px-4 sm:px-6 py-3.5 text-sm font-semibold text-[#070E24]">
                        <span className="inline-flex items-center gap-2.5">
                          <span
                            className="w-3 h-3 rounded-full shrink-0 border border-[#070E24]/30"
                            style={{ backgroundColor: slice.bg }}
                            aria-hidden="true"
                          />
                          <span>{slice.label}</span>
                        </span>
                      </td>
                      <td
                        className={`px-4 sm:px-6 py-3.5 text-sm tabular-nums ${
                          slice.toursRewardDelta < 0
                            ? 'text-red-600 font-medium'
                            : slice.moneyDelta > 0 ||
                                slice.pointsDelta > 0 ||
                                slice.toursRewardDelta > 0
                              ? 'text-emerald-700 font-medium'
                              : 'text-slate-500'
                        }`}
                      >
                        {getSliceEffectDescription(slice)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Install PWA CTA (auto-hides when installed) */}
          <div className="max-w-xs">
            <PWAInstallButton />
          </div>

          {/* Admin-only controls (Fils Tanety only) */}
          {isAdminAccount && (
            <div className="flex items-center gap-5 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={handleRunSimulation}
                className="text-xs font-medium text-slate-500 hover:text-[#070E24] underline underline-offset-2 cursor-pointer"
              >
                Simuler 100 tours
              </button>
              <button
                type="button"
                onClick={handleOpenWebhookModal}
                className="text-xs font-medium text-slate-500 hover:text-[#070E24] underline underline-offset-2 cursor-pointer"
              >
                Webhook SasPay
              </button>
            </div>
          )}

          <footer className="text-xs text-slate-400 flex items-center gap-2">
            <span>par Filsproduction</span>
            <span aria-hidden="true">·</span>
            <span>Fils TSIBA</span>
          </footer>
        </div>
      </div>

      {/* Admin 100-Spin Simulation Modal (purely in-memory, zero balance change) */}
      {isAdminAccount && simCounts && (
        <div
          className="fixed inset-0 z-50 bg-[#070E24]/50 flex items-end sm:items-center justify-center p-0 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sim-title"
        >
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-6 border border-slate-200 max-h-[85dvh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 id="sim-title" className="font-display text-lg font-bold text-[#070E24]">
                Simulation admin · 100 tours
              </h2>
              <button
                type="button"
                onClick={() => setSimCounts(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-[#070E24] cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-500 mb-4">
              Test local sans modification des soldes ni de l&apos;historique.
            </p>

            <div className="divide-y divide-slate-100 border border-slate-200 rounded-2xl overflow-hidden mb-5">
              {WHEEL_SLICES.map((slice) => (
                <div
                  key={slice.id}
                  className="px-4 py-2.5 flex items-center justify-between text-sm"
                >
                  <span className="font-medium text-[#070E24]">
                    {slice.label}
                  </span>
                  <span className="tabular-nums text-slate-600">
                    <span className="font-bold text-[#070E24]">
                      {simCounts[slice.id] ?? 0}
                    </span>{' '}
                    / 100 · {String(slice.weight).replace('.', ',')}%
                  </span>
                </div>
              ))}
            </div>

            <div className="flex gap-3">
              <button
                type="button"
                onClick={handleRunSimulation}
                className="flex-1 min-h-[46px] rounded-full bg-[#FACC15] text-[#000000] text-sm font-bold hover:bg-[#EAB308] cursor-pointer"
              >
                Relancer
              </button>
              <button
                type="button"
                onClick={() => setSimCounts(null)}
                className="flex-1 min-h-[46px] rounded-full bg-[#070E24] text-white text-sm font-semibold hover:bg-[#0E1A3D] cursor-pointer"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin-only SasPay Webhook Modal */}
      {isAdminAccount && showWebhookModal && (
        <div
          className="fixed inset-0 z-50 bg-[#070E24]/50 flex items-end sm:items-center justify-center p-0 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="webhook-title"
        >
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-6 border border-slate-200">
            <div className="flex items-center justify-between mb-4">
              <h2 id="webhook-title" className="font-display text-lg font-bold text-[#070E24]">
                Webhook SasPay (Admin)
              </h2>
              <button
                type="button"
                onClick={() => setShowWebhookModal(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-[#070E24] cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-500 mb-3">
              Copie cette URL dans la configuration des webhooks de ton compte SasPay :
            </p>

            <div className="bg-[#F8FAFC] border border-slate-200 rounded-2xl p-3 mb-4 break-all text-xs font-mono text-[#070E24]">
              {paymentConfig?.webhookUrl || 'Chargement...'}
            </div>

            <div className="flex gap-3">
              <button
                type="button"
                onClick={handleCopyWebhookUrl}
                disabled={!paymentConfig?.webhookUrl}
                className="flex-1 min-h-[46px] rounded-full bg-[#FACC15] text-[#000000] text-sm font-bold inline-flex items-center justify-center gap-2 hover:bg-[#EAB308] disabled:opacity-50 cursor-pointer"
              >
                {copiedWebhook ? (
                  <>
                    <Check className="w-4 h-4" aria-hidden="true" />
                    <span>Copié</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" aria-hidden="true" />
                    <span>Copier l&apos;URL</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setShowWebhookModal(false)}
                className="flex-1 min-h-[46px] rounded-full bg-[#070E24] text-white text-sm font-semibold hover:bg-[#0E1A3D] cursor-pointer"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mes demandes de retrait Modal */}
      {isAuthenticated && wallet && showWithdrawalsModal && (
        <div
          className="fixed inset-0 z-50 bg-[#070E24]/50 flex items-end sm:items-center justify-center p-0 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="withdrawals-title"
        >
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-6 sm:p-8 border border-slate-200">
            <div className="flex items-center justify-between mb-4">
              <h2 id="withdrawals-title" className="font-display text-lg font-bold text-[#070E24]">
                Mes demandes de retrait
              </h2>
              <button
                type="button"
                onClick={() => setShowWithdrawalsModal(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-[#070E24] cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2 text-sm border-b border-slate-100 pb-4 mb-4">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Solde actuel</span>
                <span className="font-bold text-[#070E24] tabular-nums">
                  {wallet.argentGagne.toLocaleString('fr-FR')} FCFA
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Seuil minimum</span>
                <span className="font-medium text-slate-700 tabular-nums">2 000 FCFA</span>
              </div>
            </div>

            <p className="text-sm text-slate-500 text-center py-4 mb-4">
              Aucune demande de retrait pour le moment.
            </p>

            <button
              type="button"
              onClick={() => setShowWithdrawalsModal(false)}
              className="w-full min-h-[48px] rounded-full bg-[#070E24] text-white text-sm font-semibold hover:bg-[#0E1A3D] cursor-pointer"
            >
              Fermer
            </button>
          </div>
        </div>
      )}

      {/* Logout Confirmation Modal */}
      {isAuthenticated && showLogoutConfirm && (
        <div
          className="fixed inset-0 z-50 bg-[#070E24]/50 flex items-end sm:items-center justify-center p-0 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="logout-confirm-title"
        >
          <div className="w-full sm:max-w-sm bg-white rounded-t-3xl sm:rounded-3xl p-6 sm:p-7 border border-slate-200">
            <h2 id="logout-confirm-title" className="font-display text-lg font-bold text-[#070E24] mb-2">
              Tu veux vraiment te déconnecter ?
            </h2>
            <p className="text-sm text-slate-500 leading-relaxed mb-6">
              Tes soldes, points et tours restent enregistrés sur ton compte.
            </p>

            <div className="flex gap-3">
              <button
                type="button"
                disabled={isSigningOut}
                onClick={() => setShowLogoutConfirm(false)}
                className="flex-1 min-h-[48px] rounded-full border border-slate-200 bg-white text-[#070E24] text-sm font-semibold hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={isSigningOut}
                onClick={() => void handleConfirmSignOut()}
                className="flex-1 min-h-[48px] rounded-full bg-red-600 text-white text-sm font-semibold hover:bg-red-700 disabled:opacity-60 cursor-pointer"
              >
                {isSigningOut ? 'Déconnexion...' : 'Se déconnecter'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
