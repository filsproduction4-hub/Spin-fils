import { FormEvent, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { fetchUserWithdrawals, submitWithdrawalRequest } from '../services/walletService';
import { BLUEPRINT_CONSTRAINTS, UserWallet, WithdrawalOperator, WithdrawalRequest } from '../types';

function formatFcfa(amount: number): string {
  return String(Math.round(amount)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function formatDate(raw: unknown): string {
  if (!raw) return '';
  let date: Date | null = null;
  if (typeof raw === 'string') {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) date = parsed;
  } else if (
    typeof raw === 'object' &&
    raw !== null &&
    'toDate' in raw &&
    typeof (raw as { toDate: unknown }).toDate === 'function'
  ) {
    date = (raw as { toDate: () => Date }).toDate();
  }
  if (!date) return '';
  return date.toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusBadge(status: WithdrawalRequest['status']): { label: string; className: string } {
  switch (status) {
    case 'APPROVED':
      return {
        label: 'Validée',
        className: 'bg-blue-50 text-blue-800 border-blue-200',
      };
    case 'PAID':
      return {
        label: 'Payée',
        className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      };
    case 'REJECTED':
      return {
        label: 'Refusée',
        className: 'bg-red-50 text-red-700 border-red-200',
      };
    default:
      return {
        label: 'En attente',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
      };
  }
}

interface WithdrawalsModalProps {
  wallet: UserWallet;
  initialMode: 'request' | 'list';
  onClose: () => void;
}

export function WithdrawalsModal({ wallet, initialMode, onClose }: WithdrawalsModalProps) {
  const [mode, setMode] = useState<'request' | 'list'>(initialMode);
  const [items, setItems] = useState<WithdrawalRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [amountInput, setAmountInput] = useState(
    wallet.argentGagne >= BLUEPRINT_CONSTRAINTS.MIN_WITHDRAWAL_FCFA
      ? String(wallet.argentGagne)
      : ''
  );
  const [phoneInput, setPhoneInput] = useState(wallet.phoneNumber || '');
  const [operator, setOperator] = useState<WithdrawalOperator>('Airtel');
  const [submitting, setSubmitting] = useState(false);

  const canWithdraw = wallet.argentGagne >= BLUEPRINT_CONSTRAINTS.MIN_WITHDRAWAL_FCFA && !wallet.blocked;

  const loadList = async () => {
    setLoading(true);
    try {
      const data = await fetchUserWithdrawals(wallet.uid);
      setItems(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Impossible de charger tes demandes de retrait.'
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallet.uid]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canWithdraw || submitting) return;

    setError(null);
    setSuccessMessage(null);
    const parsedAmount = Math.floor(Number(amountInput));
    if (!Number.isFinite(parsedAmount) || parsedAmount < BLUEPRINT_CONSTRAINTS.MIN_WITHDRAWAL_FCFA) {
      setError('Minimum 2 000 FCFA pour retirer.');
      return;
    }
    if (parsedAmount > wallet.argentGagne) {
      setError('Le montant dépasse ton solde FCFA disponible.');
      return;
    }
    if (!phoneInput.trim()) {
      setError('Saisis ton numéro Mobile Money de réception.');
      return;
    }

    setSubmitting(true);
    try {
      await submitWithdrawalRequest(wallet, {
        amount: parsedAmount,
        phoneNumber: phoneInput,
        operator,
      });
      setSuccessMessage(
        "Demande envoyée en statut « En attente ». Ton solde FCFA reste intact jusqu'à validation."
      );
      setAmountInput('');
      await loadList();
      setMode('list');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Impossible d'envoyer la demande."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#070E24]/55 flex items-end sm:items-center justify-center p-0 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="withdrawals-modal-title"
    >
      <div className="w-full sm:max-w-lg bg-white rounded-t-3xl sm:rounded-3xl p-6 border border-slate-200 max-h-[90dvh] flex flex-col">
        <div className="flex items-center justify-between gap-3 mb-4 shrink-0">
          <h2 id="withdrawals-modal-title" className="font-display text-lg font-bold text-[#070E24]">
            {mode === 'request' ? 'Retirer mon argent' : 'Mes demandes de retrait'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-[#070E24] cursor-pointer"
            aria-label="Fermer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Balance summary */}
        <div className="rounded-2xl bg-[#F8FAFC] border border-slate-200 px-4 py-3 mb-4 flex items-center justify-between text-sm shrink-0">
          <span className="text-slate-600">Solde FCFA retirable</span>
          <span className="font-display font-bold text-[#070E24] tabular-nums">
            {formatFcfa(wallet.argentGagne)} FCFA
          </span>
        </div>

        {/* Clean underline tabs */}
        <div className="flex border-b border-slate-200 mb-4 shrink-0" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'request'}
            onClick={() => {
              setMode('request');
              setError(null);
            }}
            className={`flex-1 pb-2.5 text-sm font-semibold border-b-2 transition-colors cursor-pointer ${
              mode === 'request'
                ? 'border-[#070E24] text-[#070E24]'
                : 'border-transparent text-slate-500 hover:text-[#070E24]'
            }`}
          >
            Nouvelle demande
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'list'}
            onClick={() => {
              setMode('list');
              setError(null);
            }}
            className={`flex-1 pb-2.5 text-sm font-semibold border-b-2 transition-colors cursor-pointer ${
              mode === 'list'
                ? 'border-[#070E24] text-[#070E24]'
                : 'border-transparent text-slate-500 hover:text-[#070E24]'
            }`}
          >
            Mes demandes ({items.length})
          </button>
        </div>

        <div className="overflow-y-auto flex-1 pr-0.5">
          {error && (
            <div
              role="alert"
              className="mb-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
            >
              {error}
            </div>
          )}

          {successMessage && (
            <div
              role="status"
              className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800"
            >
              {successMessage}
            </div>
          )}

          {mode === 'request' ? (
            <form onSubmit={handleSubmit} className="space-y-4">
              {wallet.blocked && (
                <div
                  role="alert"
                  className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700"
                >
                  Ton compte est temporairement bloqué.
                  {wallet.blockedReason ? ` Motif : ${wallet.blockedReason}` : ''}
                </div>
              )}

              <div>
                <label
                  htmlFor="wd-amount"
                  className="block text-xs font-semibold text-slate-600 mb-1.5"
                >
                  Montant demandé (FCFA)
                </label>
                <input
                  id="wd-amount"
                  type="number"
                  min={BLUEPRINT_CONSTRAINTS.MIN_WITHDRAWAL_FCFA}
                  max={wallet.argentGagne}
                  step={1}
                  inputMode="numeric"
                  disabled={!canWithdraw || submitting}
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                  placeholder="Ex : 2000"
                  className="w-full min-h-[48px] px-4 rounded-2xl border border-slate-200 text-sm text-[#070E24] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#070E24] disabled:bg-slate-50 disabled:text-slate-400"
                />
              </div>

              <div>
                <label
                  htmlFor="wd-phone"
                  className="block text-xs font-semibold text-slate-600 mb-1.5"
                >
                  Numéro MoMo de réception
                </label>
                <input
                  id="wd-phone"
                  type="tel"
                  disabled={!canWithdraw || submitting}
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="Ex : 06 123 45 67"
                  className="w-full min-h-[48px] px-4 rounded-2xl border border-slate-200 text-sm text-[#070E24] focus:outline-none focus:ring-2 focus:ring-[#070E24] disabled:bg-slate-50 disabled:text-slate-400"
                />
              </div>

              <div>
                <span className="block text-xs font-semibold text-slate-600 mb-1.5">
                  Opérateur Mobile Money
                </span>
                <div className="grid grid-cols-2 gap-3">
                  {(['Airtel', 'MTN'] as const).map((op) => (
                    <button
                      key={op}
                      type="button"
                      disabled={!canWithdraw || submitting}
                      onClick={() => setOperator(op)}
                      className={`min-h-[46px] rounded-2xl border text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                        operator === op
                          ? 'bg-[#070E24] text-[#FACC15] border-[#070E24]'
                          : 'bg-white text-[#070E24] border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {op}
                    </button>
                  ))}
                </div>
              </div>

              {wallet.argentGagne < BLUEPRINT_CONSTRAINTS.MIN_WITHDRAWAL_FCFA ? (
                <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-800 text-center">
                  Minimum 2 000 FCFA pour retirer
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  À l&apos;envoi, ton solde FCFA ne diminue pas. Il est débité uniquement lorsque l&apos;administrateur valide ta demande.
                </p>
              )}

              <button
                type="submit"
                disabled={!canWithdraw || submitting}
                className="w-full min-h-[50px] rounded-full bg-[#FACC15] text-[#000000] font-display text-sm font-bold hover:bg-[#EAB308] disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed cursor-pointer"
              >
                {submitting ? 'Envoi en cours...' : 'Envoyer ma demande de retrait'}
              </button>
            </form>
          ) : loading ? (
            <p className="text-sm text-slate-500 text-center py-8">Chargement...</p>
          ) : items.length === 0 ? (
            <p className="text-sm text-slate-500 text-center py-8">
              Aucune demande de retrait pour le moment.
            </p>
          ) : (
            <div className="space-y-3">
              {items.map((item) => {
                const badge = statusBadge(item.status);
                return (
                  <div
                    key={item.id}
                    className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="font-display text-base font-bold text-[#070E24] tabular-nums">
                          {formatFcfa(item.amount)} FCFA
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {item.operator} · {item.phoneNumber}
                        </p>
                      </div>
                      <span
                        className={`text-xs font-semibold px-2.5 py-1 rounded-full border shrink-0 ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </div>

                    {item.message && (item.status === 'APPROVED' || item.status === 'PAID') && (
                      <p className="text-xs text-blue-800 bg-blue-50 border border-blue-100 rounded-xl px-3 py-2 leading-relaxed">
                        {item.message}
                      </p>
                    )}

                    {item.rejectionReason && item.status === 'REJECTED' && (
                      <p className="text-xs text-red-700 bg-red-50 border border-red-100 rounded-xl px-3 py-2 leading-relaxed">
                        Motif du refus : {item.rejectionReason}
                      </p>
                    )}

                    <p className="text-[11px] text-slate-400">
                      {formatDate(item.createdAt)}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
