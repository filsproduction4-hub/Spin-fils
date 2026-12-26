import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Ban,
  Check,
  Copy,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { auth, db } from '../firebase';
import { executeAdminAction, fetchAdminOverview } from '../services/adminService';
import { fetchPaymentConfig, PaymentConfigResponse } from '../services/walletService';
import { AdminOverviewResponse, PaymentStatus, UserWallet } from '../types';
import { simulateSpins, WHEEL_SLICES } from '../wheelConfig';

type AdminTab = 'dashboard' | 'players' | 'payments' | 'withdrawals';

function formatFcfa(amount: number): string {
  return String(Math.round(amount)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function formatDate(raw: unknown): string {
  if (!raw || typeof raw !== 'string') return '—';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

interface AdminPanelProps {
  adminEmail: string;
  onClose: () => void;
  onWalletPossiblyChanged: () => void;
}

export function AdminPanel({
  adminEmail,
  onClose,
  onWalletPossiblyChanged,
}: AdminPanelProps) {
  const [tab, setTab] = useState<AdminTab>('dashboard');
  const [data, setData] = useState<AdminOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Players tab state
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [adjustField, setAdjustField] = useState<'toursDisponibles' | 'argentGagne' | 'pointsFils'>('toursDisponibles');
  const [adjustDelta, setAdjustDelta] = useState('');
  const [adjustMotif, setAdjustMotif] = useState('');
  const [blockMotif, setBlockMotif] = useState('');

  // Payments tab state
  const [paymentFilter, setPaymentFilter] = useState<'ALL' | PaymentStatus>('ALL');

  // Withdrawals tab state
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectMotif, setRejectMotif] = useState('');

  // Utility tools inside Dashboard
  const [simCounts, setSimCounts] = useState<Record<string, number> | null>(null);
  const [webhookConfig, setWebhookConfig] = useState<PaymentConfigResponse | null>(null);
  const [showWebhookBox, setShowWebhookBox] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  const loadOverview = async () => {
    setLoading(true);
    setError(null);
    try {
      const overview = await fetchAdminOverview();
      setData(overview);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Impossible de charger les données administrateur.'
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, []);

  const filteredUsers = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return data.users;
    return data.users.filter((u) => {
      return (
        (u.displayName || '').toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q) ||
        (u.phoneNumber || '').toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q)
      );
    });
  }, [data, searchQuery]);

  const selectedPlayer: UserWallet | null = useMemo(() => {
    if (!data || !selectedUid) return null;
    return data.users.find((u) => u.uid === selectedUid) || null;
  }, [data, selectedUid]);

  const selectedPlayerHistory = useMemo(() => {
    if (!data || !selectedPlayer) return [];
    return data.history.filter((h) => h.userId === selectedPlayer.uid);
  }, [data, selectedPlayer]);

  const selectedPlayerPayments = useMemo(() => {
    if (!data || !selectedPlayer) return [];
    return data.payments.filter((p) => p.userId === selectedPlayer.uid);
  }, [data, selectedPlayer]);

  const filteredPayments = useMemo(() => {
    if (!data) return [];
    if (paymentFilter === 'ALL') return data.payments;
    return data.payments.filter((p) => p.status === paymentFilter);
  }, [data, paymentFilter]);

  const pendingWithdrawals = useMemo(
    () => (data ? data.withdrawals.filter((w) => w.status === 'PENDING') : []),
    [data]
  );

  const approvedWithdrawals = useMemo(
    () => (data ? data.withdrawals.filter((w) => w.status === 'APPROVED') : []),
    [data]
  );

  const historyWithdrawals = useMemo(
    () =>
      data
        ? data.withdrawals.filter((w) => w.status === 'PAID' || w.status === 'REJECTED')
        : [],
    [data]
  );

  const runActionAndRefresh = async (
    executor: () => Promise<{ ok: boolean; message?: string }>,
    fallbackSuccess: string
  ) => {
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await executor();
      setNotice(result.message || fallbackSuccess);
      await loadOverview();
      onWalletPossiblyChanged();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action impossible.');
      return false;
    } finally {
      setActionBusy(false);
    }
  };

  const handleAdjustBalance = async () => {
    if (!selectedPlayer) return;
    const parsedDelta = Number(adjustDelta);
    if (!Number.isInteger(parsedDelta) || parsedDelta === 0) {
      setError('Saisis un nombre entier non nul (ex : 1, -1, 500, -500).');
      return;
    }
    if (adjustMotif.trim().length < 3) {
      setError('Le motif est obligatoire (minimum 3 caractères).');
      return;
    }
    const ok = await runActionAndRefresh(
      () =>
        executeAdminAction({
          action: 'adjust_balance',
          targetUid: selectedPlayer.uid,
          field: adjustField,
          delta: parsedDelta,
          motif: adjustMotif.trim(),
        }),
      'Solde mis à jour et consigné dans le journal.'
    );
    if (ok) {
      setAdjustDelta('');
      setAdjustMotif('');
    }
  };

  const handleToggleBlock = async (blockTarget: boolean) => {
    if (!selectedPlayer) return;
    if (blockMotif.trim().length < 3) {
      setError('Le motif est obligatoire pour bloquer ou débloquer ce compte.');
      return;
    }
    const ok = await runActionAndRefresh(
      () =>
        executeAdminAction({
          action: 'toggle_block',
          targetUid: selectedPlayer.uid,
          blocked: blockTarget,
          motif: blockMotif.trim(),
        }),
      blockTarget ? 'Compte joueur bloqué.' : 'Compte joueur débloqué.'
    );
    if (ok) {
      setBlockMotif('');
    }
  };

  const handleCreditPayment = async (targetUid: string, reference: string) => {
    await runActionAndRefresh(
      () =>
        executeAdminAction({
          action: 'credit_payment',
          targetUid,
          reference,
        }),
      `Tour crédité pour le paiement ${reference}.`
    );
  };

  const handleApproveWithdrawal = async (withdrawalId: string) => {
    await runActionAndRefresh(
      () =>
        executeAdminAction({
          action: 'approve_withdrawal',
          withdrawalId,
        }),
      'Retrait validé et solde FCFA déduit.'
    );
  };

  const handleMarkWithdrawalPaid = async (withdrawalId: string) => {
    await runActionAndRefresh(
      () =>
        executeAdminAction({
          action: 'mark_withdrawal_paid',
          withdrawalId,
        }),
      'Retrait marqué comme envoyé (Payée).'
    );
  };

  const handleRejectWithdrawal = async (withdrawalId: string) => {
    if (rejectMotif.trim().length < 3) {
      setError('Le motif de refus est obligatoire (minimum 3 caractères).');
      return;
    }
    const ok = await runActionAndRefresh(
      () =>
        executeAdminAction({
          action: 'reject_withdrawal',
          withdrawalId,
          motif: rejectMotif.trim(),
        }),
      'Demande refusée. Le solde du joueur reste inchangé.'
    );
    if (ok) {
      setRejectingId(null);
      setRejectMotif('');
    }
  };

  const handleOpenWebhook = async () => {
    setShowWebhookBox((prev) => !prev);
    if (!webhookConfig) {
      try {
        const cfg = await fetchPaymentConfig();
        setWebhookConfig(cfg);
      } catch {
        setWebhookConfig(null);
      }
    }
  };

  const handleCopyWebhook = async () => {
    if (!webhookConfig?.webhookUrl) return;
    try {
      await navigator.clipboard.writeText(webhookConfig.webhookUrl);
      setCopiedWebhook(true);
      window.setTimeout(() => setCopiedWebhook(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#F8FAFC] flex flex-col"
      role="dialog"
      aria-modal="true"
      aria-label="Panneau administrateur Spin Fils"
    >
      {/* Top Bar */}
      <header className="bg-[#070E24] text-white shrink-0 border-b border-white/10">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <ShieldCheck className="w-5 h-5 text-[#FACC15] shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-display text-sm sm:text-base font-bold leading-tight truncate">
                Administration Spin Fils
              </p>
              <p className="text-[11px] text-white/65 truncate">{adminEmail}</p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadOverview()}
              disabled={loading || actionBusy}
              className="min-h-[38px] min-w-[38px] rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center cursor-pointer disabled:opacity-50"
              aria-label="Actualiser"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[38px] px-3.5 rounded-full bg-[#FACC15] text-[#000000] text-xs font-bold hover:bg-[#EAB308] flex items-center gap-1 cursor-pointer"
            >
              <X className="w-4 h-4" />
              <span>Fermer</span>
            </button>
          </div>
        </div>

        {/* 4 Tabs */}
        <nav className="max-w-5xl mx-auto px-2 sm:px-6 flex gap-1 overflow-x-auto" role="tablist">
          {(
            [
              { id: 'dashboard', label: 'Tableau de bord' },
              { id: 'players', label: 'Joueurs' },
              { id: 'payments', label: 'Paiements' },
              {
                id: 'withdrawals',
                label:
                  pendingWithdrawals.length > 0
                    ? `Retraits (${pendingWithdrawals.length})`
                    : 'Retraits',
              },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => {
                setTab(item.id);
                setError(null);
                setNotice(null);
              }}
              className={`px-3.5 py-2.5 text-xs sm:text-sm font-semibold whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                tab === item.id
                  ? 'border-[#FACC15] text-[#FACC15]'
                  : 'border-transparent text-white/70 hover:text-white'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      {/* Body */}
      <main className="flex-1 overflow-y-auto">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-5 space-y-5">
          {(() => {
            const dbInternals = db as unknown as {
              _databaseId?: { projectId?: string; database?: string };
              app?: { options?: { projectId?: string } };
              toJSON?: () => { projectId?: string; databaseId?: string };
            };
            const dbJson = typeof dbInternals.toJSON === 'function' ? dbInternals.toJSON() : undefined;
            const liveUid = auth.currentUser?.uid || 'non connecté';
            const liveEmail = auth.currentUser?.email || 'aucun';
            const liveProjectId =
              dbInternals._databaseId?.projectId ||
              dbJson?.projectId ||
              dbInternals.app?.options?.projectId ||
              'inconnu';
            const liveDatabaseId =
              dbInternals._databaseId?.database ||
              dbJson?.databaseId ||
              'inconnu';
            const authAppProjectId = auth.app.options.projectId || 'inconnu';
            const dbAppProjectId = db.app.options.projectId || 'inconnu';
            const sameAppInstance = auth.app === db.app;

            return (
              <div className="rounded-2xl border border-slate-300 bg-slate-100 px-4 py-3 text-xs font-mono text-[#070E24] space-y-1 break-all">
                <p>
                  <span className="font-semibold">uid:</span> {liveUid}
                </p>
                <p>
                  <span className="font-semibold">email:</span> {liveEmail}
                </p>
                <p>
                  <span className="font-semibold">projectId:</span> {liveProjectId}
                </p>
                <p>
                  <span className="font-semibold">databaseId (instance db):</span> {liveDatabaseId}
                </p>
                <p>
                  <span className="font-semibold">auth.app.options.projectId:</span> {authAppProjectId}
                </p>
                <p>
                  <span className="font-semibold">db.app.options.projectId:</span> {dbAppProjectId}
                </p>
                <p>
                  <span className="font-semibold">auth.app === db.app:</span>{' '}
                  {sameAppInstance ? 'vrai (true)' : 'faux (false)'}
                </p>
              </div>
            );
          })()}

          {error && (
            <div
              role="alert"
              className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
            >
              {error}
            </div>
          )}

          {notice && (
            <div
              role="status"
              className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800"
            >
              {notice}
            </div>
          )}

          {loading && !data ? (
            <div className="py-16 text-center text-sm text-slate-500">
              Chargement des données...
            </div>
          ) : !data ? null : (
            <>
              {/* TAB 1: TABLEAU DE BORD */}
              {tab === 'dashboard' && (
                <div className="space-y-6">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                    <div className="bg-white border border-slate-200 rounded-2xl p-4">
                      <p className="text-xs text-slate-500">Joueurs inscrits</p>
                      <p className="font-display text-2xl font-bold text-[#070E24] tabular-nums mt-1">
                        {data.kpis.totalPlayers}
                      </p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-2xl p-4">
                      <p className="text-xs text-slate-500">Paiements du jour</p>
                      <p className="font-display text-2xl font-bold text-[#070E24] tabular-nums mt-1">
                        {formatFcfa(data.kpis.todayPaymentsAmount)} F
                      </p>
                      <p className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                        {data.kpis.todayPaymentsCount} paiement(s)
                      </p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-2xl p-4">
                      <p className="text-xs text-slate-500">Total encaissé</p>
                      <p className="font-display text-2xl font-bold text-emerald-700 tabular-nums mt-1">
                        {formatFcfa(data.kpis.totalCollectedAmount)} F
                      </p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-2xl p-4">
                      <p className="text-xs text-slate-500">Tours vendus / joués</p>
                      <p className="font-display text-2xl font-bold text-[#070E24] tabular-nums mt-1">
                        {data.kpis.spinsSold} / {data.kpis.spinsPlayed}
                      </p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-2xl p-4">
                      <p className="text-xs text-slate-500">Total soldes FCFA</p>
                      <p className="font-display text-xl sm:text-2xl font-bold text-[#070E24] tabular-nums mt-1">
                        {formatFcfa(data.kpis.totalPlayerFcfaBalance)} F
                      </p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-2xl p-4">
                      <p className="text-xs text-slate-500">Points Fils en circulation</p>
                      <p className="font-display text-2xl font-bold text-[#070E24] tabular-nums mt-1">
                        {formatFcfa(data.kpis.totalPointsFils)}
                      </p>
                    </div>
                    <div className="bg-white border border-amber-200 rounded-2xl p-4 col-span-2">
                      <p className="text-xs text-amber-800">Retraits en attente</p>
                      <p className="font-display text-2xl font-bold text-[#070E24] tabular-nums mt-1">
                        {data.kpis.pendingWithdrawalsCount} demande(s) ·{' '}
                        {formatFcfa(data.kpis.pendingWithdrawalsAmount)} FCFA
                      </p>
                      {data.kpis.approvedWithdrawalsCount > 0 && (
                        <p className="text-[11px] text-blue-700 mt-1 tabular-nums">
                          {data.kpis.approvedWithdrawalsCount} validé(s) à envoyer manuellement ({formatFcfa(data.kpis.approvedWithdrawalsAmount)} FCFA)
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Admin Tools */}
                  <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3">
                    <h3 className="font-display text-sm font-bold text-[#070E24]">
                      Outils techniques
                    </h3>
                    <div className="flex flex-wrap gap-2.5">
                      <button
                        type="button"
                        onClick={() => setSimCounts(simulateSpins(100))}
                        className="min-h-[40px] px-4 rounded-full border border-slate-200 text-xs font-semibold text-[#070E24] hover:bg-slate-50 cursor-pointer"
                      >
                        Simuler 100 tours
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleOpenWebhook()}
                        className="min-h-[40px] px-4 rounded-full border border-slate-200 text-xs font-semibold text-[#070E24] hover:bg-slate-50 cursor-pointer"
                      >
                        URL Webhook SasPay
                      </button>
                    </div>

                    {showWebhookBox && (
                      <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-3 space-y-2">
                        <p className="text-xs font-mono break-all text-[#070E24]">
                          {webhookConfig?.webhookUrl || 'Chargement...'}
                        </p>
                        <button
                          type="button"
                          onClick={() => void handleCopyWebhook()}
                          disabled={!webhookConfig?.webhookUrl}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#070E24] hover:underline cursor-pointer"
                        >
                          {copiedWebhook ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedWebhook ? 'Copié' : "Copier l'URL"}</span>
                        </button>
                      </div>
                    )}

                    {simCounts && (
                      <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-3 grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                        {WHEEL_SLICES.map((s) => (
                          <div key={s.id} className="flex justify-between gap-2 bg-white px-2.5 py-1.5 rounded-lg border border-slate-100">
                            <span className="truncate font-medium">{s.label}</span>
                            <span className="tabular-nums font-bold">{simCounts[s.id] ?? 0}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  {/* Activity Log */}
                  <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                    <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
                      <h3 className="font-display text-sm font-bold text-[#070E24]">
                        Journal d&apos;activité ({data.adminLogs.length})
                      </h3>
                    </div>
                    {data.adminLogs.length === 0 ? (
                      <p className="p-5 text-sm text-slate-500 text-center">
                        Aucune action enregistrée pour le moment.
                      </p>
                    ) : (
                      <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
                        {data.adminLogs.map((log) => (
                          <div key={log.id} className="px-4 sm:px-5 py-3 text-xs space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-[#070E24]">
                                {log.action} · {log.targetName}
                              </span>
                              <span className="text-slate-400 tabular-nums">
                                {formatDate(log.createdAt)}
                              </span>
                            </div>
                            <p className="text-slate-700">{log.details}</p>
                            <p className="text-slate-500">
                              Par {log.adminEmail} · Motif : {log.motif}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {/* TAB 2: JOUEURS */}
              {tab === 'players' && (
                <div>
                  {!selectedPlayer ? (
                    <div className="space-y-4">
                      <div className="relative">
                        <Search className="w-4 h-4 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2" />
                        <input
                          type="search"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="Rechercher par nom, email ou numéro..."
                          className="w-full min-h-[46px] pl-11 pr-4 rounded-2xl border border-slate-200 bg-white text-sm text-[#070E24] focus:outline-none focus:ring-2 focus:ring-[#070E24]"
                        />
                      </div>

                      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden divide-y divide-slate-100">
                        {filteredUsers.length === 0 ? (
                          <p className="p-6 text-sm text-slate-500 text-center">
                            Aucun joueur trouvé.
                          </p>
                        ) : (
                          filteredUsers.map((player) => (
                            <button
                              key={player.uid}
                              type="button"
                              onClick={() => {
                                setSelectedUid(player.uid);
                                setError(null);
                                setNotice(null);
                              }}
                              className="w-full text-left px-4 sm:px-5 py-3.5 hover:bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="font-semibold text-sm text-[#070E24] truncate">
                                    {player.displayName}
                                  </span>
                                  {player.blocked && (
                                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200">
                                      Bloqué
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-slate-500 truncate mt-0.5">
                                  {player.email || player.phoneNumber || player.uid}
                                </p>
                              </div>
                              <div className="flex items-center gap-4 text-xs tabular-nums shrink-0">
                                <span>
                                  <strong className="text-[#070E24]">
                                    {formatFcfa(player.argentGagne)}
                                  </strong>{' '}
                                  F
                                </span>
                                <span>
                                  <strong className="text-[#070E24]">{player.pointsFils}</strong> pts
                                </span>
                                <span>
                                  <strong
                                    className={
                                      player.toursDisponibles < 0
                                        ? 'text-red-600'
                                        : 'text-[#070E24]'
                                    }
                                  >
                                    {player.toursDisponibles}
                                  </strong>{' '}
                                  tours
                                </span>
                              </div>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  ) : (
                    /* Player Detail Sheet */
                    <div className="space-y-5">
                      <button
                        type="button"
                        onClick={() => setSelectedUid(null)}
                        className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#070E24] hover:underline cursor-pointer"
                      >
                        <ArrowLeft className="w-4 h-4" />
                        <span>Retour à la liste</span>
                      </button>

                      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <h3 className="font-display text-xl font-bold text-[#070E24]">
                              {selectedPlayer.displayName}
                            </h3>
                            <p className="text-xs text-slate-500 mt-0.5">
                              {selectedPlayer.email || selectedPlayer.phoneNumber || selectedPlayer.uid}
                            </p>
                          </div>
                          {selectedPlayer.blocked ? (
                            <span className="text-xs font-semibold px-3 py-1 rounded-full bg-red-50 text-red-700 border border-red-200">
                              Compte bloqué
                            </span>
                          ) : (
                            <span className="text-xs font-semibold px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                              Actif
                            </span>
                          )}
                        </div>

                        <div className="grid grid-cols-3 gap-3 text-center">
                          <div className="rounded-xl bg-[#F8FAFC] border border-slate-100 p-3">
                            <p className="text-[11px] text-slate-500">Solde FCFA</p>
                            <p className="font-display text-lg font-bold text-[#070E24] tabular-nums">
                              {formatFcfa(selectedPlayer.argentGagne)} F
                            </p>
                          </div>
                          <div className="rounded-xl bg-[#F8FAFC] border border-slate-100 p-3">
                            <p className="text-[11px] text-slate-500">Points Fils</p>
                            <p className="font-display text-lg font-bold text-[#070E24] tabular-nums">
                              {selectedPlayer.pointsFils}
                            </p>
                          </div>
                          <div className="rounded-xl bg-[#F8FAFC] border border-slate-100 p-3">
                            <p className="text-[11px] text-slate-500">Tours</p>
                            <p className="font-display text-lg font-bold text-[#070E24] tabular-nums">
                              {selectedPlayer.toursDisponibles}
                            </p>
                          </div>
                        </div>
                      </div>

                      {/* Manual Balance Adjustment */}
                      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
                        <h4 className="font-display text-sm font-bold text-[#070E24]">
                          Ajuster un solde manuellement
                        </h4>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <select
                            value={adjustField}
                            onChange={(e) =>
                              setAdjustField(
                                e.target.value as 'toursDisponibles' | 'argentGagne' | 'pointsFils'
                              )
                            }
                            className="min-h-[44px] px-3 rounded-xl border border-slate-200 text-sm bg-white"
                          >
                            <option value="toursDisponibles">Tours restants</option>
                            <option value="argentGagne">Solde FCFA</option>
                            <option value="pointsFils">Points Fils</option>
                          </select>
                          <input
                            type="number"
                            value={adjustDelta}
                            onChange={(e) => setAdjustDelta(e.target.value)}
                            placeholder="Ex : +1 ou -500"
                            className="min-h-[44px] px-3 rounded-xl border border-slate-200 text-sm tabular-nums"
                          />
                          <input
                            type="text"
                            value={adjustMotif}
                            onChange={(e) => setAdjustMotif(e.target.value)}
                            placeholder="Motif obligatoire"
                            className="min-h-[44px] px-3 rounded-xl border border-slate-200 text-sm"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleAdjustBalance()}
                          className="min-h-[44px] px-5 rounded-full bg-[#070E24] text-white text-sm font-semibold hover:bg-[#0E1A3D] disabled:opacity-50 cursor-pointer"
                        >
                          Appliquer l&apos;ajustement
                        </button>
                      </div>

                      {/* Block / Unblock */}
                      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
                        <h4 className="font-display text-sm font-bold text-[#070E24] flex items-center gap-2">
                          <Ban className="w-4 h-4 text-red-600" />
                          <span>{selectedPlayer.blocked ? 'Débloquer le compte' : 'Bloquer le compte'}</span>
                        </h4>
                        {selectedPlayer.blocked && selectedPlayer.blockedReason && (
                          <p className="text-xs text-red-700">
                            Motif actuel : {selectedPlayer.blockedReason}
                          </p>
                        )}
                        <input
                          type="text"
                          value={blockMotif}
                          onChange={(e) => setBlockMotif(e.target.value)}
                          placeholder="Motif obligatoire"
                          className="w-full min-h-[44px] px-3 rounded-xl border border-slate-200 text-sm"
                        />
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleToggleBlock(!selectedPlayer.blocked)}
                          className={`min-h-[44px] px-5 rounded-full text-sm font-semibold disabled:opacity-50 cursor-pointer ${
                            selectedPlayer.blocked
                              ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                              : 'bg-red-600 text-white hover:bg-red-700'
                          }`}
                        >
                          {selectedPlayer.blocked ? 'Débloquer ce joueur' : 'Bloquer ce joueur'}
                        </button>
                      </div>

                      {/* Player History & Payments */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                          <div className="px-4 py-3 border-b border-slate-100 text-sm font-bold text-[#070E24]">
                            Historique des parties ({selectedPlayerHistory.length})
                          </div>
                          <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                            {selectedPlayerHistory.length === 0 ? (
                              <p className="p-4 text-xs text-slate-500 text-center">Aucune partie.</p>
                            ) : (
                              selectedPlayerHistory.map((h) => (
                                <div key={h.id} className="px-4 py-2.5 text-xs flex justify-between gap-2">
                                  <div>
                                    <p className="font-semibold text-[#070E24]">{h.resultLabel}</p>
                                    <p className="text-slate-500">{h.creditSummary} · {h.mode}</p>
                                  </div>
                                  <span className="text-slate-400 tabular-nums shrink-0">
                                    {formatDate(h.createdAt)}
                                  </span>
                                </div>
                              ))
                            )}
                          </div>
                        </div>

                        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                          <div className="px-4 py-3 border-b border-slate-100 text-sm font-bold text-[#070E24]">
                            Paiements ({selectedPlayerPayments.length})
                          </div>
                          <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                            {selectedPlayerPayments.length === 0 ? (
                              <p className="p-4 text-xs text-slate-500 text-center">Aucun paiement.</p>
                            ) : (
                              selectedPlayerPayments.map((p) => (
                                <div key={p.reference} className="px-4 py-2.5 text-xs space-y-1">
                                  <div className="flex justify-between gap-2">
                                    <span className="font-mono text-[#070E24] truncate">{p.reference}</span>
                                    <span className="font-semibold">{p.status}</span>
                                  </div>
                                  <div className="flex justify-between text-slate-500">
                                    <span>{p.amount} {p.currency} · {p.credited ? 'Crédité' : 'Non crédité'}</span>
                                    <span>{formatDate(p.createdAt)}</span>
                                  </div>
                                </div>
                              ))
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: PAIEMENTS */}
              {tab === 'payments' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap gap-2">
                    {(['ALL', 'SUCCESS', 'PENDING', 'FAILED'] as const).map((status) => (
                      <button
                        key={status}
                        type="button"
                        onClick={() => setPaymentFilter(status)}
                        className={`min-h-[36px] px-3.5 rounded-full text-xs font-semibold border cursor-pointer ${
                          paymentFilter === status
                            ? 'bg-[#070E24] text-[#FACC15] border-[#070E24]'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {status === 'ALL' ? 'Tous' : status}
                      </button>
                    ))}
                  </div>

                  <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden divide-y divide-slate-100">
                    {filteredPayments.length === 0 ? (
                      <p className="p-6 text-sm text-slate-500 text-center">
                        Aucun paiement pour ce filtre.
                      </p>
                    ) : (
                      filteredPayments.map((payment) => (
                        <div
                          key={`${payment.userId}_${payment.reference}`}
                          className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                        >
                          <div className="space-y-1 min-w-0">
                            <p className="font-semibold text-sm text-[#070E24] truncate">
                              {payment.userName} · {payment.amount} {payment.currency}
                            </p>
                            <p className="font-mono text-slate-500 truncate">{payment.reference}</p>
                            <p className="text-slate-400">
                              {formatDate(payment.createdAt)} ·{' '}
                              {payment.credited ? 'Tour crédité' : 'Tour non crédité'}
                            </p>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className={`px-2.5 py-1 rounded-full font-semibold border ${
                                payment.status === 'SUCCESS'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : payment.status === 'FAILED'
                                    ? 'bg-red-50 text-red-700 border-red-200'
                                    : 'bg-amber-50 text-amber-800 border-amber-200'
                              }`}
                            >
                              {payment.status}
                            </span>

                            {payment.status === 'SUCCESS' && !payment.credited && (
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() =>
                                  void handleCreditPayment(payment.userId, payment.reference)
                                }
                                className="min-h-[34px] px-3.5 rounded-full bg-[#FACC15] text-[#000000] font-bold hover:bg-[#EAB308] disabled:opacity-50 cursor-pointer"
                              >
                                Créditer le tour
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* TAB 4: RETRAITS */}
              {tab === 'withdrawals' && (
                <div className="space-y-6">
                  {/* Pending Withdrawals */}
                  <section className="space-y-3">
                    <h3 className="font-display text-base font-bold text-[#070E24]">
                      En attente ({pendingWithdrawals.length})
                    </h3>
                    {pendingWithdrawals.length === 0 ? (
                      <div className="bg-white border border-slate-200 rounded-2xl p-5 text-sm text-slate-500 text-center">
                        Aucune demande en attente.
                      </div>
                    ) : (
                      pendingWithdrawals.map((wd) => (
                        <div
                          key={wd.id}
                          className="bg-white border border-amber-200 rounded-2xl p-4 sm:p-5 space-y-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <p className="font-display text-base font-bold text-[#070E24]">
                                {wd.userName} · {formatFcfa(wd.amount)} FCFA
                              </p>
                              <p className="text-sm text-slate-600">
                                {wd.operator} · {wd.phoneNumber}
                              </p>
                              <p className="text-xs text-slate-400 mt-0.5">
                                {formatDate(wd.createdAt)}
                              </p>
                            </div>
                            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                              En attente
                            </span>
                          </div>

                          <div className="flex flex-wrap gap-2.5">
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => void handleApproveWithdrawal(wd.id)}
                              className="min-h-[42px] px-5 rounded-full bg-[#FACC15] text-[#000000] text-sm font-bold hover:bg-[#EAB308] disabled:opacity-50 cursor-pointer"
                            >
                              Valider
                            </button>
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => {
                                setRejectingId(rejectingId === wd.id ? null : wd.id);
                                setRejectMotif('');
                              }}
                              className="min-h-[42px] px-5 rounded-full bg-red-600 text-white text-sm font-semibold hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                            >
                              Refuser
                            </button>
                          </div>

                          {rejectingId === wd.id && (
                            <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row gap-2">
                              <input
                                type="text"
                                value={rejectMotif}
                                onChange={(e) => setRejectMotif(e.target.value)}
                                placeholder="Motif obligatoire du refus..."
                                className="flex-1 min-h-[42px] px-3 rounded-xl border border-slate-200 text-sm"
                              />
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void handleRejectWithdrawal(wd.id)}
                                className="min-h-[42px] px-4 rounded-xl bg-red-700 text-white text-xs font-bold hover:bg-red-800 disabled:opacity-50 cursor-pointer"
                              >
                                Confirmer le refus
                              </button>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </section>

                  {/* Approved awaiting manual MoMo transfer */}
                  {approvedWithdrawals.length > 0 && (
                    <section className="space-y-3">
                      <h3 className="font-display text-base font-bold text-[#070E24]">
                        Validés — à envoyer manuellement ({approvedWithdrawals.length})
                      </h3>
                      {approvedWithdrawals.map((wd) => (
                        <div
                          key={wd.id}
                          className="bg-white border border-blue-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div>
                            <p className="font-display text-base font-bold text-[#070E24]">
                              {wd.userName} · {formatFcfa(wd.amount)} FCFA
                            </p>
                            <p className="text-sm text-slate-600">
                              {wd.operator} · {wd.phoneNumber}
                            </p>
                            <p className="text-xs text-slate-400 mt-0.5">
                              Validé le {formatDate(wd.updatedAt)}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => void handleMarkWithdrawalPaid(wd.id)}
                            className="min-h-[42px] px-5 rounded-full bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 disabled:opacity-50 shrink-0 cursor-pointer"
                          >
                            Marquer comme envoyé
                          </button>
                        </div>
                      ))}
                    </section>
                  )}

                  {/* History of PAID & REJECTED */}
                  <section className="space-y-3">
                    <h3 className="font-display text-base font-bold text-[#070E24]">
                      Historique ({historyWithdrawals.length})
                    </h3>
                    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden divide-y divide-slate-100">
                      {historyWithdrawals.length === 0 ? (
                        <p className="p-5 text-sm text-slate-500 text-center">
                          Aucun retrait payé ou refusé pour le moment.
                        </p>
                      ) : (
                        historyWithdrawals.map((wd) => (
                          <div key={wd.id} className="p-4 flex flex-wrap items-start justify-between gap-3 text-xs">
                            <div className="space-y-0.5">
                              <p className="font-semibold text-sm text-[#070E24]">
                                {wd.userName} · {formatFcfa(wd.amount)} FCFA
                              </p>
                              <p className="text-slate-500">
                                {wd.operator} · {wd.phoneNumber} · {formatDate(wd.updatedAt)}
                              </p>
                              {wd.rejectionReason && (
                                <p className="text-red-700">Motif : {wd.rejectionReason}</p>
                              )}
                            </div>
                            <span
                              className={`px-2.5 py-1 rounded-full font-semibold border ${
                                wd.status === 'PAID'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-red-50 text-red-700 border-red-200'
                              }`}
                            >
                              {wd.status === 'PAID' ? 'Payée' : 'Refusée'}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  </section>
                </div>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
