import { verifyFirebaseRequestUser } from './firebaseAuth';
import {
  commitWrites,
  encodeFields,
  FirestoreRestError,
  FirestoreWrite,
  getDocument,
  getFirestoreDocumentName,
  listAllDocuments,
  runCollectionGroupQuery,
} from './firestoreRest';
import { jsonResponse, resolveOfferFromRecord } from './saspay';
import { CloudflareEnv, PaymentPackId, VerifiedFirebaseUser } from './types';

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

interface AdminAuthResult {
  ok: true;
  user: VerifiedFirebaseUser;
  idToken: string;
  adminEmail: string;
}

interface AdminAuthError {
  ok: false;
  response: Response;
}

interface WalletDocData {
  uid: string;
  displayName: string;
  authProvider: 'google' | 'phone';
  phoneNumber?: string;
  email?: string;
  argentGagne: number;
  pointsFils: number;
  toursDisponibles: number;
  demoSpinsGranted: boolean;
  hasPaidMode?: boolean;
  lastPaymentRef?: string;
  blocked?: boolean;
  blockedReason?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface PaymentDocData {
  reference: string;
  userId: string;
  sessionId: string;
  amount: number;
  currency: 'XAF';
  motif: 'achat_tour' | 'remboursement';
  packId?: PaymentPackId;
  tours?: number;
  status: 'PENDING' | 'SUCCESS' | 'FAILED';
  credited: boolean;
  createdAt?: string;
  updatedAt?: string;
}

interface HistoryDocData {
  userId: string;
  mode: 'demo' | 'paid_test' | 'paid';
  resultLabel: string;
  creditSummary: string;
  createdAt?: string;
}

interface WithdrawalDocData {
  id: string;
  userId: string;
  userName: string;
  userEmail?: string;
  amount: number;
  operator: 'Airtel' | 'MTN';
  phoneNumber: string;
  status: 'PENDING' | 'APPROVED' | 'PAID' | 'REJECTED';
  message?: string;
  rejectionReason?: string;
  processedBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface AdminLogDocData {
  id: string;
  adminUid: string;
  adminEmail: string;
  action: string;
  targetUid: string;
  targetName: string;
  details: string;
  motif: string;
  createdAt?: string;
}

function formatFcfa(amount: number): string {
  return String(Math.round(amount)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('authorization') || '';
  if (!header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}

function generateLogId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join('');
  return `log_${Date.now()}_${suffix}`;
}

function buildAdminLogWrite(
  env: CloudflareEnv,
  admin: AdminAuthResult,
  params: {
    action: string;
    targetUid: string;
    targetName: string;
    details: string;
    motif: string;
  }
): FirestoreWrite {
  const id = generateLogId();
  return {
    update: {
      name: getFirestoreDocumentName(env, `adminLogs/${id}`),
      fields: encodeFields({
        id,
        adminUid: admin.user.uid,
        adminEmail: admin.adminEmail.slice(0, 150),
        action: params.action.slice(0, 60),
        targetUid: params.targetUid.slice(0, 128),
        targetName: (params.targetName || 'Joueur').slice(0, 120),
        details: params.details.slice(0, 400),
        motif: params.motif.slice(0, 300),
      }),
    },
    updateTransforms: [{ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' }],
    currentDocument: { exists: false },
  };
}

export async function requireAdmin(
  request: Request,
  env: CloudflareEnv
): Promise<AdminAuthResult | AdminAuthError> {
  const idToken = extractBearerToken(request);
  if (!idToken) {
    return { ok: false, response: jsonResponse({ error: 'Authentification requise.' }, 401) };
  }

  const { user, error } = await verifyFirebaseRequestUser(request, env);
  if (!user) {
    return {
      ok: false,
      response: jsonResponse({ error: error || 'Session expirée ou invalide.' }, 401),
    };
  }

  const configuredAdminEmail = (env.ADMIN_EMAIL || '').trim().toLowerCase();
  if (!configuredAdminEmail) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "Variable serveur ADMIN_EMAIL non configurée." },
        503
      ),
    };
  }

  const userEmail = (user.email || '').trim().toLowerCase();
  if (!user.emailVerified || !userEmail || userEmail !== configuredAdminEmail) {
    return {
      ok: false,
      response: jsonResponse(
        { error: "Accès refusé. Ce compte n'est pas administrateur." },
        403
      ),
    };
  }

  return {
    ok: true,
    user,
    idToken,
    adminEmail: userEmail,
  };
}

function formatFirestoreErrorLine(error: FirestoreRestError): string {
  return `${error.code} (HTTP ${error.status}) sur « ${error.collection} » : ${error.message}`;
}

function handleFirestoreFailure(error: unknown): Response {
  if (error instanceof FirestoreRestError) {
    if (error.status === 409 || error.status === 412) {
      return jsonResponse(
        {
          error: `Conflit [${error.code}] sur « ${error.collection} » : cette donnée vient d'être modifiée. Actualise puis réessaie.`,
          code: error.code,
          collection: error.collection,
          httpStatus: error.status,
        },
        409
      );
    }
    if (error.status === 403) {
      return jsonResponse(
        {
          error: `Accès Firestore refusé [${formatFirestoreErrorLine(error)}]`,
          code: error.code,
          collection: error.collection,
          httpStatus: error.status,
        },
        403
      );
    }
    return jsonResponse(
      {
        error: `Erreur Firestore [${formatFirestoreErrorLine(error)}]`,
        code: error.code,
        collection: error.collection,
        httpStatus: error.status,
      },
      502
    );
  }
  const message = error instanceof Error ? error.message : 'Erreur interne.';
  return jsonResponse({ error: message }, 500);
}

function toTimestampMs(value: unknown): number {
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : 0;
  }
  return 0;
}

export async function handleAdminAccessGet(request: Request, env: CloudflareEnv): Promise<Response> {
  const auth = await requireAdmin(request, env);
  if (!auth.ok) {
    return auth.response;
  }
  return jsonResponse({ ok: true, isAdmin: true, email: auth.adminEmail });
}

export async function handleAdminOverviewGet(
  request: Request,
  env: CloudflareEnv
): Promise<Response> {
  const auth = await requireAdmin(request, env);
  if (!auth.ok) {
    return auth.response;
  }

  try {
    const settled = await Promise.allSettled([
      listAllDocuments<WalletDocData>(auth.idToken, 'users', env, 1000),
      runCollectionGroupQuery<PaymentDocData>(auth.idToken, 'payments', env, 1500),
      runCollectionGroupQuery<HistoryDocData>(auth.idToken, 'history', env, 2000),
      listAllDocuments<WithdrawalDocData>(auth.idToken, 'withdrawals', env, 1000),
      listAllDocuments<AdminLogDocData>(auth.idToken, 'adminLogs', env, 300),
    ]);

    const labels = [
      'users',
      'payments (collectionGroup)',
      'history (collectionGroup)',
      'withdrawals',
      'adminLogs',
    ] as const;

    const failures: Array<{ label: string; code: string; status: number; message: string }> = [];
    settled.forEach((result, idx) => {
      if (result.status === 'rejected') {
        const err = result.reason;
        if (err instanceof FirestoreRestError) {
          failures.push({
            label: err.collection || labels[idx],
            code: err.code,
            status: err.status,
            message: err.message,
          });
        } else {
          failures.push({
            label: labels[idx],
            code: 'UNKNOWN',
            status: 500,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    });

    if (failures.length > 0) {
      const hasForbidden = failures.some((f) => f.status === 403);
      const summary = failures
        .map((f) => `${f.code} sur « ${f.label} » (${f.message})`)
        .join(' ; ');
      return jsonResponse(
        {
          error: hasForbidden
            ? `Accès Firestore refusé : ${summary}`
            : `Erreur Firestore : ${summary}`,
          failures,
        },
        hasForbidden ? 403 : 502
      );
    }

    const usersDocs = settled[0].status === 'fulfilled' ? settled[0].value : [];
    const paymentsDocs = settled[1].status === 'fulfilled' ? settled[1].value : [];
    const historyDocs = settled[2].status === 'fulfilled' ? settled[2].value : [];
    const withdrawalsDocs = settled[3].status === 'fulfilled' ? settled[3].value : [];
    const logsDocs = settled[4].status === 'fulfilled' ? settled[4].value : [];

    const userMap = new Map<string, WalletDocData>();
    const users = usersDocs
      .map((doc) => {
        const wallet: WalletDocData = {
          uid: doc.data.uid || doc.id,
          displayName: doc.data.displayName || 'Joueur',
          authProvider: doc.data.authProvider === 'phone' ? 'phone' : 'google',
          phoneNumber: doc.data.phoneNumber,
          email: doc.data.email,
          argentGagne: Number(doc.data.argentGagne) || 0,
          pointsFils: Number(doc.data.pointsFils) || 0,
          toursDisponibles: Number(doc.data.toursDisponibles) || 0,
          demoSpinsGranted: Boolean(doc.data.demoSpinsGranted),
          hasPaidMode: Boolean(doc.data.hasPaidMode),
          lastPaymentRef: doc.data.lastPaymentRef,
          blocked: Boolean(doc.data.blocked),
          blockedReason: doc.data.blockedReason,
          createdAt: doc.data.createdAt,
          updatedAt: doc.data.updatedAt,
        };
        userMap.set(wallet.uid, wallet);
        return wallet;
      })
      .sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));

    const todayPrefix = new Date().toISOString().slice(0, 10);
    let todayPaymentsCount = 0;
    let todayPaymentsAmount = 0;
    let totalCollectedAmount = 0;
    let spinsSold = 0;

    const payments = paymentsDocs
      .map((doc) => {
        const owner = userMap.get(doc.data.userId);
        const amount = Number(doc.data.amount) || 200;
        const matchedOffer = resolveOfferFromRecord({
          packId: doc.data.packId,
          amount,
          tours: doc.data.tours,
        });
        const tours = matchedOffer ? matchedOffer.tours : 1;
        const packId: PaymentPackId = matchedOffer ? matchedOffer.packId : 'single';
        const status = doc.data.status || 'PENDING';
        const createdAt = doc.data.createdAt;
        if (status === 'SUCCESS') {
          totalCollectedAmount += amount;
          if (doc.data.motif !== 'remboursement') {
            spinsSold += tours;
          }
          if (typeof createdAt === 'string' && createdAt.slice(0, 10) === todayPrefix) {
            todayPaymentsCount += 1;
            todayPaymentsAmount += amount;
          }
        }
        return {
          reference: doc.data.reference || doc.id,
          userId: doc.data.userId,
          userName: owner?.displayName || 'Joueur',
          userEmail: owner?.email || owner?.phoneNumber || '',
          sessionId: doc.data.sessionId,
          amount,
          currency: doc.data.currency || 'XAF',
          motif: doc.data.motif || 'achat_tour',
          packId,
          tours,
          status,
          credited: Boolean(doc.data.credited),
          createdAt,
          updatedAt: doc.data.updatedAt,
        };
      })
      .sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));

    const history = historyDocs
      .map((doc) => ({
        id: doc.id,
        userId: doc.data.userId,
        mode: doc.data.mode || 'demo',
        resultLabel: doc.data.resultLabel || '',
        creditSummary: doc.data.creditSummary || '',
        createdAt: doc.data.createdAt,
      }))
      .sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));

    let pendingWithdrawalsCount = 0;
    let pendingWithdrawalsAmount = 0;
    let approvedWithdrawalsCount = 0;
    let approvedWithdrawalsAmount = 0;

    const withdrawals = withdrawalsDocs
      .map((doc) => {
        const amount = Number(doc.data.amount) || 0;
        const status = doc.data.status || 'PENDING';
        if (status === 'PENDING') {
          pendingWithdrawalsCount += 1;
          pendingWithdrawalsAmount += amount;
        } else if (status === 'APPROVED') {
          approvedWithdrawalsCount += 1;
          approvedWithdrawalsAmount += amount;
        }
        return {
          id: doc.data.id || doc.id,
          userId: doc.data.userId,
          userName: doc.data.userName || userMap.get(doc.data.userId)?.displayName || 'Joueur',
          userEmail: doc.data.userEmail || userMap.get(doc.data.userId)?.email || '',
          amount,
          operator: doc.data.operator === 'MTN' ? 'MTN' : 'Airtel',
          phoneNumber: doc.data.phoneNumber || '',
          status,
          message: doc.data.message,
          rejectionReason: doc.data.rejectionReason,
          processedBy: doc.data.processedBy,
          createdAt: doc.data.createdAt,
          updatedAt: doc.data.updatedAt,
        };
      })
      .sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));

    const adminLogs = logsDocs
      .map((doc) => ({
        id: doc.data.id || doc.id,
        adminUid: doc.data.adminUid,
        adminEmail: doc.data.adminEmail,
        action: doc.data.action,
        targetUid: doc.data.targetUid,
        targetName: doc.data.targetName,
        details: doc.data.details,
        motif: doc.data.motif,
        createdAt: doc.data.createdAt,
      }))
      .sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));

    const totalPlayerFcfaBalance = users.reduce((sum, u) => sum + u.argentGagne, 0);
    const totalPointsFils = users.reduce((sum, u) => sum + u.pointsFils, 0);

    return jsonResponse({
      kpis: {
        totalPlayers: users.length,
        todayPaymentsCount,
        todayPaymentsAmount,
        totalCollectedAmount,
        spinsSold,
        spinsPlayed: history.length,
        totalPlayerFcfaBalance,
        totalPointsFils,
        pendingWithdrawalsCount,
        pendingWithdrawalsAmount,
        approvedWithdrawalsCount,
        approvedWithdrawalsAmount,
      },
      users,
      payments,
      history,
      withdrawals,
      adminLogs,
    });
  } catch (error) {
    return handleFirestoreFailure(error);
  }
}

export async function handleAdminActionPost(
  request: Request,
  env: CloudflareEnv
): Promise<Response> {
  const auth = await requireAdmin(request, env);
  if (!auth.ok) {
    return auth.response;
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Requête JSON invalide.' }, 400);
  }

  const action = typeof body.action === 'string' ? body.action.trim() : '';

  try {
    if (action === 'adjust_balance') {
      const targetUid = typeof body.targetUid === 'string' ? body.targetUid.trim() : '';
      const field = typeof body.field === 'string' ? body.field.trim() : '';
      const delta = Number(body.delta);
      const motif = typeof body.motif === 'string' ? body.motif.trim().slice(0, 300) : '';

      if (!ID_PATTERN.test(targetUid)) {
        return jsonResponse({ error: 'Identifiant joueur invalide.' }, 400);
      }
      if (field !== 'toursDisponibles' && field !== 'argentGagne' && field !== 'pointsFils') {
        return jsonResponse({ error: 'Champ de solde invalide.' }, 400);
      }
      if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 1000000) {
        return jsonResponse({ error: 'Montant d’ajustement invalide.' }, 400);
      }
      if (motif.length < 3) {
        return jsonResponse({ error: 'Le motif est obligatoire (minimum 3 caractères).' }, 400);
      }

      const userDoc = await getDocument<WalletDocData>(auth.idToken, `users/${targetUid}`, env);
      if (!userDoc) {
        return jsonResponse({ error: 'Joueur introuvable.' }, 404);
      }

      const currentVal = Number(userDoc.data[field]) || 0;
      const nextVal = currentVal + delta;
      if ((field === 'argentGagne' || field === 'pointsFils') && nextVal < 0) {
        return jsonResponse({ error: 'Impossible de passer ce solde en négatif.' }, 400);
      }
      if (field === 'toursDisponibles' && (nextVal < -10000 || nextVal > 1000000)) {
        return jsonResponse({ error: 'Nombre de tours hors limites autorisées.' }, 400);
      }

      const fieldLabel =
        field === 'argentGagne'
          ? 'Solde FCFA'
          : field === 'pointsFils'
            ? 'Points Fils'
            : 'Tours';
      const sign = delta > 0 ? '+' : '';

      const writes: FirestoreWrite[] = [
        {
          update: {
            name: userDoc.name,
            fields: encodeFields({ [field]: nextVal }),
          },
          updateMask: { fieldPaths: [field] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: userDoc.updateTime ? { updateTime: userDoc.updateTime } : { exists: true },
        },
        buildAdminLogWrite(env, auth, {
          action: 'ajustement_solde',
          targetUid,
          targetName: userDoc.data.displayName || 'Joueur',
          details: `${fieldLabel} : ${sign}${delta} (${currentVal} → ${nextVal})`,
          motif,
        }),
      ];

      await commitWrites(auth.idToken, writes, env, `users/${targetUid} + adminLogs`);
      return jsonResponse({ ok: true, targetUid, field, previous: currentVal, next: nextVal });
    }

    if (action === 'toggle_block') {
      const targetUid = typeof body.targetUid === 'string' ? body.targetUid.trim() : '';
      const blocked = body.blocked === true;
      const motif = typeof body.motif === 'string' ? body.motif.trim().slice(0, 300) : '';

      if (!ID_PATTERN.test(targetUid)) {
        return jsonResponse({ error: 'Identifiant joueur invalide.' }, 400);
      }
      if (motif.length < 3) {
        return jsonResponse({ error: 'Le motif est obligatoire (minimum 3 caractères).' }, 400);
      }

      const userDoc = await getDocument<WalletDocData>(auth.idToken, `users/${targetUid}`, env);
      if (!userDoc) {
        return jsonResponse({ error: 'Joueur introuvable.' }, 404);
      }

      const writes: FirestoreWrite[] = [
        {
          update: {
            name: userDoc.name,
            fields: encodeFields({
              blocked,
              blockedReason: blocked ? motif : '',
            }),
          },
          updateMask: { fieldPaths: ['blocked', 'blockedReason'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: userDoc.updateTime ? { updateTime: userDoc.updateTime } : { exists: true },
        },
        buildAdminLogWrite(env, auth, {
          action: blocked ? 'blocage_compte' : 'deblocage_compte',
          targetUid,
          targetName: userDoc.data.displayName || 'Joueur',
          details: blocked ? 'Compte bloqué' : 'Compte débloqué',
          motif,
        }),
      ];

      await commitWrites(auth.idToken, writes, env, `users/${targetUid} + adminLogs`);
      return jsonResponse({ ok: true, targetUid, blocked });
    }

    if (action === 'credit_payment') {
      const targetUid = typeof body.targetUid === 'string' ? body.targetUid.trim() : '';
      const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
      const motifInput = typeof body.motif === 'string' ? body.motif.trim().slice(0, 300) : '';
      const motif =
        motifInput.length >= 3 ? motifInput : 'Crédit manuel d’un paiement SasPay réussi non crédité';

      if (!ID_PATTERN.test(targetUid) || !ID_PATTERN.test(reference) || reference.length > 64) {
        return jsonResponse({ error: 'Paramètres de paiement invalides.' }, 400);
      }

      const [userDoc, paymentDoc] = await Promise.all([
        getDocument<WalletDocData>(auth.idToken, `users/${targetUid}`, env),
        getDocument<PaymentDocData>(auth.idToken, `users/${targetUid}/payments/${reference}`, env),
      ]);

      if (!userDoc) {
        return jsonResponse({ error: 'Joueur introuvable.' }, 404);
      }
      if (!paymentDoc) {
        return jsonResponse({ error: 'Paiement introuvable.' }, 404);
      }
      if (paymentDoc.data.credited) {
        return jsonResponse({ error: 'Ce paiement a déjà été crédité.' }, 409);
      }
      if (paymentDoc.data.status !== 'SUCCESS') {
        return jsonResponse(
          { error: 'Seul un paiement au statut SUCCESS peut être crédité.' },
          409
        );
      }

      const paymentAmount = Number(paymentDoc.data.amount);
      const offer = resolveOfferFromRecord({
        packId: paymentDoc.data.packId,
        amount: paymentAmount,
        tours: paymentDoc.data.tours,
      });
      if (!offer) {
        return jsonResponse(
          { error: `Offre de paiement non reconnue (${paymentAmount} FCFA).` },
          400
        );
      }
      const toursToCredit = offer.tours;
      const currentTours = Number(userDoc.data.toursDisponibles) || 0;
      const nextTours = currentTours + toursToCredit;

      const writes: FirestoreWrite[] = [
        {
          update: {
            name: paymentDoc.name,
            fields: encodeFields({
              status: 'SUCCESS',
              credited: true,
            }),
          },
          updateMask: { fieldPaths: ['status', 'credited'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: paymentDoc.updateTime
            ? { updateTime: paymentDoc.updateTime }
            : { exists: true },
        },
        {
          update: {
            name: userDoc.name,
            fields: encodeFields({
              toursDisponibles: nextTours,
              hasPaidMode: true,
              lastPaymentRef: reference,
            }),
          },
          updateMask: { fieldPaths: ['toursDisponibles', 'hasPaidMode', 'lastPaymentRef'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: userDoc.updateTime ? { updateTime: userDoc.updateTime } : { exists: true },
        },
        buildAdminLogWrite(env, auth, {
          action: 'credit_paiement',
          targetUid,
          targetName: userDoc.data.displayName || 'Joueur',
          details: `${toursToCredit} tour${toursToCredit > 1 ? 's' : ''} crédité${toursToCredit > 1 ? 's' : ''} (+${toursToCredit}) pour paiement ${reference} (${offer.amount} FCFA, ${currentTours} → ${nextTours})`,
          motif,
        }),
      ];

      await commitWrites(
        auth.idToken,
        writes,
        env,
        `users/${targetUid} + users/${targetUid}/payments/${reference} + adminLogs`
      );
      return jsonResponse({
        ok: true,
        reference,
        targetUid,
        toursDisponibles: nextTours,
        toursCredited: toursToCredit,
      });
    }

    if (action === 'approve_withdrawal') {
      const withdrawalId = typeof body.withdrawalId === 'string' ? body.withdrawalId.trim() : '';
      if (!ID_PATTERN.test(withdrawalId) || withdrawalId.length > 64) {
        return jsonResponse({ error: 'Identifiant de retrait invalide.' }, 400);
      }

      const wdDoc = await getDocument<WithdrawalDocData>(
        auth.idToken,
        `withdrawals/${withdrawalId}`,
        env
      );
      if (!wdDoc) {
        return jsonResponse({ error: 'Demande de retrait introuvable.' }, 404);
      }
      if (wdDoc.data.status !== 'PENDING') {
        return jsonResponse(
          { error: 'Cette demande a déjà été traitée et ne peut pas être validée deux fois.' },
          409
        );
      }

      const userDoc = await getDocument<WalletDocData>(
        auth.idToken,
        `users/${wdDoc.data.userId}`,
        env
      );
      if (!userDoc) {
        return jsonResponse({ error: 'Compte joueur introuvable.' }, 404);
      }

      const amount = Number(wdDoc.data.amount) || 0;
      const currentBalance = Number(userDoc.data.argentGagne) || 0;
      if (amount < 2000 || amount > currentBalance) {
        return jsonResponse(
          {
            error: `Solde FCFA insuffisant (${formatFcfa(currentBalance)} FCFA disponibles pour ${formatFcfa(amount)} FCFA demandés).`,
          },
          409
        );
      }

      const nextBalance = currentBalance - amount;
      const playerMessage = `Votre demande est en cours de retrait, vous recevrez un dépôt de ${formatFcfa(amount)} FCFA de Fils TANETY.`;

      const writes: FirestoreWrite[] = [
        {
          update: {
            name: userDoc.name,
            fields: encodeFields({ argentGagne: nextBalance }),
          },
          updateMask: { fieldPaths: ['argentGagne'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: userDoc.updateTime ? { updateTime: userDoc.updateTime } : { exists: true },
        },
        {
          update: {
            name: wdDoc.name,
            fields: encodeFields({
              status: 'APPROVED',
              message: playerMessage,
              processedBy: auth.adminEmail,
            }),
          },
          updateMask: { fieldPaths: ['status', 'message', 'processedBy'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: wdDoc.updateTime ? { updateTime: wdDoc.updateTime } : { exists: true },
        },
        buildAdminLogWrite(env, auth, {
          action: 'validation_retrait',
          targetUid: wdDoc.data.userId,
          targetName: wdDoc.data.userName || userDoc.data.displayName || 'Joueur',
          details: `Retrait ${withdrawalId} validé : -${formatFcfa(amount)} FCFA (${wdDoc.data.operator} ${wdDoc.data.phoneNumber}), solde ${formatFcfa(currentBalance)} → ${formatFcfa(nextBalance)} FCFA`,
          motif: `Validation demande de retrait ${withdrawalId}`,
        }),
      ];

      await commitWrites(
        auth.idToken,
        writes,
        env,
        `users/${wdDoc.data.userId} + withdrawals/${withdrawalId} + adminLogs`
      );
      return jsonResponse({
        ok: true,
        withdrawalId,
        status: 'APPROVED',
        message: playerMessage,
        nextBalance,
      });
    }

    if (action === 'mark_withdrawal_paid') {
      const withdrawalId = typeof body.withdrawalId === 'string' ? body.withdrawalId.trim() : '';
      if (!ID_PATTERN.test(withdrawalId) || withdrawalId.length > 64) {
        return jsonResponse({ error: 'Identifiant de retrait invalide.' }, 400);
      }

      const wdDoc = await getDocument<WithdrawalDocData>(
        auth.idToken,
        `withdrawals/${withdrawalId}`,
        env
      );
      if (!wdDoc) {
        return jsonResponse({ error: 'Demande de retrait introuvable.' }, 404);
      }
      if (wdDoc.data.status !== 'APPROVED') {
        return jsonResponse(
          { error: 'Seule une demande validée peut être marquée comme envoyée.' },
          409
        );
      }

      const writes: FirestoreWrite[] = [
        {
          update: {
            name: wdDoc.name,
            fields: encodeFields({
              status: 'PAID',
              processedBy: auth.adminEmail,
            }),
          },
          updateMask: { fieldPaths: ['status', 'processedBy'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: wdDoc.updateTime ? { updateTime: wdDoc.updateTime } : { exists: true },
        },
        buildAdminLogWrite(env, auth, {
          action: 'retrait_paye',
          targetUid: wdDoc.data.userId,
          targetName: wdDoc.data.userName || 'Joueur',
          details: `Retrait ${withdrawalId} marqué comme envoyé (${formatFcfa(wdDoc.data.amount)} FCFA via ${wdDoc.data.operator} ${wdDoc.data.phoneNumber})`,
          motif: `Envoi manuel MoMo confirmé pour ${withdrawalId}`,
        }),
      ];

      await commitWrites(auth.idToken, writes, env, `withdrawals/${withdrawalId} + adminLogs`);
      return jsonResponse({ ok: true, withdrawalId, status: 'PAID' });
    }

    if (action === 'reject_withdrawal') {
      const withdrawalId = typeof body.withdrawalId === 'string' ? body.withdrawalId.trim() : '';
      const motif = typeof body.motif === 'string' ? body.motif.trim().slice(0, 300) : '';

      if (!ID_PATTERN.test(withdrawalId) || withdrawalId.length > 64) {
        return jsonResponse({ error: 'Identifiant de retrait invalide.' }, 400);
      }
      if (motif.length < 3) {
        return jsonResponse({ error: 'Le motif de refus est obligatoire (minimum 3 caractères).' }, 400);
      }

      const wdDoc = await getDocument<WithdrawalDocData>(
        auth.idToken,
        `withdrawals/${withdrawalId}`,
        env
      );
      if (!wdDoc) {
        return jsonResponse({ error: 'Demande de retrait introuvable.' }, 404);
      }
      if (wdDoc.data.status !== 'PENDING') {
        return jsonResponse(
          { error: 'Cette demande a déjà été traitée.' },
          409
        );
      }

      const writes: FirestoreWrite[] = [
        {
          update: {
            name: wdDoc.name,
            fields: encodeFields({
              status: 'REJECTED',
              rejectionReason: motif,
              processedBy: auth.adminEmail,
            }),
          },
          updateMask: { fieldPaths: ['status', 'rejectionReason', 'processedBy'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
          currentDocument: wdDoc.updateTime ? { updateTime: wdDoc.updateTime } : { exists: true },
        },
        buildAdminLogWrite(env, auth, {
          action: 'refus_retrait',
          targetUid: wdDoc.data.userId,
          targetName: wdDoc.data.userName || 'Joueur',
          details: `Retrait ${withdrawalId} refusé (${formatFcfa(wdDoc.data.amount)} FCFA) — solde joueur inchangé`,
          motif,
        }),
      ];

      await commitWrites(auth.idToken, writes, env, `withdrawals/${withdrawalId} + adminLogs`);
      return jsonResponse({ ok: true, withdrawalId, status: 'REJECTED' });
    }

    return jsonResponse({ error: 'Action administrateur inconnue.' }, 400);
  } catch (error) {
    return handleFirestoreFailure(error);
  }
}
