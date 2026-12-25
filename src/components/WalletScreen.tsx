import { useEffect, useState } from 'react';
import {
  collection,
  limit,
  onSnapshot,
  query,
  Timestamp,
  where,
} from 'firebase/firestore';
import { LogOut, X } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { SpinHistoryEntry, UserWallet } from '../types';
import { SpinFilsLogo } from './SpinFilsLogo';

interface WalletScreenProps {
  wallet: UserWallet;
  onSignOut: () => Promise<void>;
  onOpenWheel: () => void;
}

function getCreatedAtMillis(value: unknown): number {
  if (value instanceof Timestamp) {
    return value.toMillis();
  }
  if (value && typeof value === 'object' && 'seconds' in value) {
    const sec = Number((value as { seconds: unknown }).seconds);
    const nano =
      'nanoseconds' in value ? Number((value as { nanoseconds: unknown }).nanoseconds) : 0;
    if (Number.isFinite(sec)) {
      return sec * 1000 + Math.floor(nano / 1e6);
    }
  }
  return 0;
}

function formatHistoryDate(value: unknown): string {
  const millis = getCreatedAtMillis(value);
  if (!millis) {
    return 'À l’instant';
  }
  const date = new Date(millis);
  return new Intl.DateTimeFormat('fr-FR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function WalletScreen({ wallet, onSignOut, onOpenWheel }: WalletScreenProps) {
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [history, setHistory] = useState<SpinHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);

  useEffect(() => {
    const uid = wallet.uid;
    if (!uid) return;

    const historyPath = `users/${uid}/history`;
    const historyQuery = query(
      collection(db, 'users', uid, 'history'),
      where('userId', '==', uid),
      limit(100)
    );

    const unsubscribe = onSnapshot(
      historyQuery,
      (snapshot) => {
        const entries: SpinHistoryEntry[] = snapshot.docs.map((docSnap) => {
          const raw = docSnap.data() as Omit<SpinHistoryEntry, 'id'>;
          return {
            id: docSnap.id,
            ...raw,
          };
        });
        entries.sort(
          (a, b) => getCreatedAtMillis(b.createdAt) - getCreatedAtMillis(a.createdAt)
        );
        setHistory(entries);
        setHistoryLoading(false);
      },
      (error) => {
        setHistoryLoading(false);
        handleFirestoreError(error, OperationType.LIST, historyPath);
      }
    );

    return unsubscribe;
  }, [wallet.uid]);

  const handleLogout = async () => {
    setIsSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setIsSigningOut(false);
    }
  };

  const formattedMoney = `${wallet.argentGagne.toLocaleString('fr-FR')} FCFA`;
  const formattedPoints =
    wallet.pointsFils === 1
      ? '1 point'
      : `${wallet.pointsFils.toLocaleString('fr-FR')} points`;

  const isNegative = wallet.toursDisponibles < 0;
  const toursToRepay = isNegative ? Math.abs(wallet.toursDisponibles) : 0;
  const isPaidMode = wallet.hasPaidMode === true;

  const formattedSpins = isNegative
    ? `${wallet.toursDisponibles.toLocaleString('fr-FR')} tour${toursToRepay > 1 ? 's' : ''}`
    : !isPaidMode && wallet.toursDisponibles === 2
      ? '2 tours gratuits démo'
      : !isPaidMode && wallet.toursDisponibles === 1
        ? '1 tour gratuit démo'
        : wallet.toursDisponibles === 0
          ? '0 tour disponible'
          : wallet.toursDisponibles === 1
            ? '1 tour disponible'
            : `${wallet.toursDisponibles.toLocaleString('fr-FR')} tours`;

  return (
    <div className="min-h-screen w-full bg-[#F8FAFC] text-[#070E24] flex flex-col overflow-x-hidden">
      {/* Static single-row Meta-style Top Bar */}
      <header className="w-full bg-white border-b border-slate-200">
        <div className="max-w-4xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <SpinFilsLogo size={32} variant="light" />
            <span className="font-display text-base font-bold tracking-tight text-[#070E24] whitespace-nowrap shrink-0">
              Spin Fils
            </span>
          </div>

          <button
            type="button"
            onClick={handleLogout}
            disabled={isSigningOut}
            className="inline-flex items-center gap-2 px-4 min-h-[44px] rounded-full text-sm font-medium text-slate-600 hover:text-[#070E24] hover:bg-slate-100 whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
            <span>{isSigningOut ? 'Déconnexion...' : 'Déconnexion'}</span>
          </button>
        </div>
      </header>

      {/* Main spacious Wallet Canvas */}
      <main className="flex-1 w-full max-w-4xl mx-auto px-6 py-10 sm:py-14 flex flex-col gap-12 bg-[#F8FAFC]">
        <div>
          {/* Top greeting */}
          <div className="mb-10">
            <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#070E24] leading-tight break-words">
              Bonjour {wallet.displayName}
            </h1>
          </div>

          {/* 3 Wallet Cards (each balance displayed exactly once) */}
          <section
            aria-label="Aperçu du portefeuille"
            className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-8"
          >
            {/* Carte 1 : Argent gagné */}
            <div className="bg-white border border-slate-200 rounded-3xl p-6 sm:p-7 flex flex-col justify-between">
              <div>
                <p className="text-sm font-medium text-slate-500 mb-3">
                  Argent gagné
                </p>
                <p className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#070E24] tabular-nums">
                  {formattedMoney}
                </p>
              </div>
            </div>

            {/* Carte 2 : Points Fils */}
            <div className="bg-white border border-slate-200 rounded-3xl p-6 sm:p-7 flex flex-col justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-slate-500 mb-3">
                  Points Fils
                </p>
                <p className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#070E24] tabular-nums">
                  {formattedPoints}
                </p>
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                Conserve tes points Fils. Ils te serviront bientôt dans l&apos;univers Filsproduction.
              </p>
            </div>

            {/* Carte 3 : Tours disponibles */}
            <div
              className={`rounded-3xl p-6 sm:p-7 flex flex-col justify-between gap-3 ${
                isNegative
                  ? 'bg-red-50 border border-red-300 text-red-700'
                  : 'bg-[#070E24] text-white'
              }`}
            >
              <div>
                <p
                  className={`text-sm font-medium mb-3 ${
                    isNegative ? 'text-red-600' : 'text-slate-300'
                  }`}
                >
                  Tours disponibles
                </p>
                <p
                  className={`font-display text-2xl sm:text-[26px] font-bold tracking-tight tabular-nums leading-snug ${
                    isNegative ? 'text-red-600' : 'text-[#FACC15]'
                  }`}
                >
                  {formattedSpins}
                </p>
              </div>
              {isNegative && (
                <p className="text-xs font-semibold text-red-700 tabular-nums">
                  Il te reste {toursToRepay} tour{toursToRepay > 1 ? 's' : ''} à rembourser.
                </p>
              )}
            </div>
          </section>

          {/* Demo info text when not yet in paid mode */}
          {!isPaidMode && (
            <p className="text-sm text-slate-600 leading-relaxed max-w-2xl mb-8">
              Tes 2 premiers tours sont des essais gratuits pour découvrir la roue. Les gains en démo ne sont pas retirables.
            </p>
          )}

          {/* Primary Action Area */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-5">
            <button
              type="button"
              onClick={onOpenWheel}
              className="w-full sm:w-auto sm:min-w-[260px] min-h-[54px] px-8 rounded-full bg-[#FACC15] text-[#000000] font-display text-[15px] font-bold flex items-center justify-center hover:bg-[#EAB308] cursor-pointer whitespace-nowrap"
            >
              Découvrir la roue
            </button>

            <button
              type="button"
              onClick={() => setShowRulesModal(true)}
              className="min-h-[44px] px-2 text-sm font-semibold text-[#070E24] underline underline-offset-4 decoration-slate-300 hover:decoration-[#070E24] self-start sm:self-auto cursor-pointer whitespace-nowrap"
            >
              Règles du jeu
            </button>
          </div>
        </div>

        {/* History Section */}
        <section aria-label="Historique des tours" className="pt-2">
          <h2 className="font-display text-xl font-bold tracking-tight text-[#070E24] mb-4">
            Historique
          </h2>

          <div className="bg-white border border-slate-200 rounded-3xl overflow-hidden">
            {historyLoading ? (
              <p className="px-6 py-8 text-sm text-slate-500 text-center">
                Chargement de l&apos;historique...
              </p>
            ) : history.length === 0 ? (
              <p className="px-6 py-8 text-sm text-slate-500 text-center">
                Aucun tour enregistré pour le moment.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {history.map((entry) => {
                  const isDemo = entry.mode === 'demo';
                  const isPenalty = entry.creditSummary.startsWith('-');
                  const isGain = entry.creditSummary.startsWith('+');

                  return (
                    <div
                      key={entry.id}
                      className="px-5 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-4"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#070E24]">
                          {entry.resultLabel}
                        </p>
                        <p className="text-xs text-slate-500 tabular-nums mt-0.5">
                          {formatHistoryDate(entry.createdAt)} ·{' '}
                          {isDemo ? 'Démo' : entry.mode === 'paid' ? 'Payant' : 'Payant test'}
                        </p>
                      </div>

                      <p
                        className={`text-sm font-semibold tabular-nums shrink-0 ${
                          isPenalty
                            ? 'text-red-600'
                            : isGain
                              ? 'text-emerald-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {entry.creditSummary}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        <footer className="pb-4">
          <p className="text-xs text-slate-400">
            par Filsproduction
          </p>
        </footer>
      </main>

      {/* Règles du jeu Modal */}
      {showRulesModal && (
        <div
          className="fixed inset-0 z-50 bg-[#070E24]/50 flex items-end sm:items-center justify-center p-0 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rules-title"
        >
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-6 sm:p-8 border border-slate-200">
            <div className="flex items-center justify-between mb-5">
              <h2 id="rules-title" className="font-display text-xl font-bold text-[#070E24]">
                Règles du jeu
              </h2>
              <button
                type="button"
                onClick={() => setShowRulesModal(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-[#070E24] cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-[15px] text-slate-700 leading-relaxed mb-8 tabular-nums">
              1 tour : 311 FCFA, frais inclus, après la démo. La roue peut donner des tours en plus ou en retirer. Si ton solde de tours devient négatif, tu dois le rembourser avant de pouvoir tourner à nouveau.
            </p>

            <button
              type="button"
              onClick={() => setShowRulesModal(false)}
              className="w-full min-h-[48px] rounded-full bg-[#070E24] text-white text-sm font-semibold hover:bg-[#0E1A3D] cursor-pointer"
            >
              Fermer
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
