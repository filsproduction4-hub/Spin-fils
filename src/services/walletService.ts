import { User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import {
  AuthProviderType,
  BLUEPRINT_CONSTRAINTS,
  PaymentMotif,
  PaymentPackId,
  PaymentRecord,
  PaymentStatus,
  SpinMode,
  UserWallet,
  WithdrawalOperator,
  WithdrawalRequest,
} from '../types';
import { WheelSlice } from '../wheelConfig';

const inFlightWalletRequests = new Map<string, Promise<UserWallet>>();

export function sanitizeDisplayName(rawName: string | null | undefined, fallback = 'Membre'): string {
  const cleaned = (rawName ?? '').trim().replace(/\s+/g, ' ');
  if (!cleaned) {
    return fallback;
  }
  return cleaned.slice(0, BLUEPRINT_CONSTRAINTS.DISPLAY_NAME_MAX_LENGTH);
}

export function derivePhoneKey(e164Phone: string): string {
  if (!BLUEPRINT_CONSTRAINTS.PHONE_PATTERN.test(e164Phone)) {
    throw new Error('Numéro de téléphone invalide.');
  }
  return `p_${e164Phone.slice(1)}`;
}

export async function fetchUserWallet(uid: string): Promise<UserWallet | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) {
      return null;
    }
    return snap.data() as UserWallet;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

async function createOrFetchWalletInternal(
  user: User,
  provider: AuthProviderType,
  providedName?: string
): Promise<UserWallet> {
  const existing = await fetchUserWallet(user.uid);
  if (existing) {
    // Reconnection: never re-grant the 2 demo spins
    return existing;
  }

  const fallbackName =
    provider === 'google' && user.email
      ? user.email.split('@')[0]
      : 'Membre';
  const displayName = sanitizeDisplayName(
    providedName || user.displayName,
    fallbackName
  );

  const basePayload: Record<string, unknown> = {
    uid: user.uid,
    displayName,
    authProvider: provider,
    argentGagne: 0,
    pointsFils: 0,
    toursDisponibles: 2,
    demoSpinsGranted: true,
    hasPaidMode: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (provider === 'google' && user.email) {
    basePayload.email = user.email.slice(0, BLUEPRINT_CONSTRAINTS.EMAIL_MAX_LENGTH);
  }

  if (provider === 'phone') {
    const phone = user.phoneNumber;
    if (!phone || !BLUEPRINT_CONSTRAINTS.PHONE_PATTERN.test(phone)) {
      throw new Error('Numéro de téléphone vérifié requis.');
    }
    basePayload.phoneNumber = phone;

    const phoneKey = derivePhoneKey(phone);
    const userRef = doc(db, 'users', user.uid);
    const phoneLockRef = doc(db, 'phoneAccounts', phoneKey);

    try {
      const batch = writeBatch(db);
      batch.set(userRef, basePayload);
      batch.set(phoneLockRef, {
        uid: user.uid,
        phoneNumber: phone,
        createdAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `users/${user.uid}`);
    }
  } else {
    const userRef = doc(db, 'users', user.uid);
    try {
      await setDoc(userRef, basePayload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `users/${user.uid}`);
    }
  }

  const created = await fetchUserWallet(user.uid);
  if (!created) {
    throw new Error('Impossible de charger le portefeuille après création.');
  }
  return created;
}

export function ensureUserWalletOnSignIn(
  user: User,
  provider: AuthProviderType,
  providedName?: string
): Promise<UserWallet> {
  const existingPromise = inFlightWalletRequests.get(user.uid);
  if (existingPromise) {
    return existingPromise;
  }

  const request = createOrFetchWalletInternal(user, provider, providedName).finally(() => {
    inFlightWalletRequests.delete(user.uid);
  });
  inFlightWalletRequests.set(user.uid, request);
  return request;
}

export interface SpinExecutionResult {
  updatedWallet: UserWallet;
  mode: SpinMode;
  creditSummary: string;
}

export async function executeWheelSpin(
  uid: string,
  slice: WheelSlice
): Promise<SpinExecutionResult> {
  const userRef = doc(db, 'users', uid);
  const historyRef = doc(collection(db, 'users', uid, 'history'));

  try {
    return await runTransaction(db, async (transaction) => {
      const snap = await transaction.get(userRef);
      if (!snap.exists()) {
        throw new Error('Portefeuille introuvable.');
      }

      const data = snap.data() as UserWallet;
      if (data.blocked) {
        throw new Error('Ton compte est temporairement bloqué.');
      }
      if (data.toursDisponibles <= 0) {
        throw new Error('Aucun tour disponible.');
      }

      const isPaidMode = data.hasPaidMode === true;
      const mode: SpinMode = isPaidMode ? 'paid' : 'demo';

      if (!isPaidMode) {
        // Demo spin: only decrement toursDisponibles, no rewards credited
        const nextTours = data.toursDisponibles - 1;
        const creditSummary = 'Non crédité';

        transaction.update(userRef, {
          toursDisponibles: nextTours,
          updatedAt: serverTimestamp(),
        });
        transaction.set(historyRef, {
          userId: uid,
          mode,
          resultLabel: slice.label.slice(0, BLUEPRINT_CONSTRAINTS.RESULT_LABEL_MAX_LENGTH),
          creditSummary,
          createdAt: serverTimestamp(),
        });

        return {
          updatedWallet: {
            ...data,
            toursDisponibles: nextTours,
          },
          mode,
          creditSummary,
        };
      }

      // Paid spin: consume 1 tour and credit exact slice outcome
      const nextMoney = data.argentGagne + slice.moneyDelta;
      const nextPoints = data.pointsFils + slice.pointsDelta;
      const nextTours = data.toursDisponibles - 1 + slice.toursRewardDelta;
      const creditSummary = slice.creditLabel.slice(0, BLUEPRINT_CONSTRAINTS.CREDIT_SUMMARY_MAX_LENGTH);

      transaction.update(userRef, {
        argentGagne: nextMoney,
        pointsFils: nextPoints,
        toursDisponibles: nextTours,
        updatedAt: serverTimestamp(),
      });
      transaction.set(historyRef, {
        userId: uid,
        mode,
        resultLabel: slice.label.slice(0, BLUEPRINT_CONSTRAINTS.RESULT_LABEL_MAX_LENGTH),
        creditSummary,
        createdAt: serverTimestamp(),
      });

      return {
        updatedWallet: {
          ...data,
          argentGagne: nextMoney,
          pointsFils: nextPoints,
          toursDisponibles: nextTours,
        },
        mode,
        creditSummary,
      };
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('Aucun tour disponible') ||
        error.message.includes('temporairement bloqué'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Session utilisateur expirée. Reconnecte-toi.');
  }
  const token = await currentUser.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

export interface PaymentConfigResponse {
  webhookUrl: string;
  configured: boolean;
  webhookSecretConfigured: boolean;
}

export async function fetchPaymentConfig(): Promise<PaymentConfigResponse> {
  const headers = await getAuthHeaders();
  const response = await fetch('/api/payments/config', {
    method: 'GET',
    headers,
  });
  if (!response.ok) {
    throw new Error('Impossible de charger la configuration de paiement.');
  }
  return (await response.json()) as PaymentConfigResponse;
}

export interface SasPayCheckoutSession {
  reference: string;
  sessionId: string;
  checkoutUrl: string;
  motif: PaymentMotif;
  packId: PaymentPackId;
  tours: number;
  amount: number;
  currency: 'XAF';
  status: PaymentStatus;
}

function resolveOfferFromRecord(record: {
  packId?: unknown;
  amount?: unknown;
  tours?: unknown;
}): { packId: PaymentPackId; amount: number; tours: number } {
  if (record.packId === 'single' || record.packId === 'pack2') {
    const tours = record.packId === 'pack2' ? 3 : 1;
    const expectedAmount = record.packId === 'pack2' ? 311 : 200;
    if (record.tours !== undefined && record.tours !== null) {
      const parsedTours = Number(record.tours);
      if (!Number.isFinite(parsedTours) || parsedTours !== tours) {
        throw new Error('Offre de paiement invalide.');
      }
    }
    return { packId: record.packId, amount: expectedAmount, tours };
  }
  const cents = Math.round(Number(record.amount) * 100);
  if (cents === 20000) return { packId: 'single', amount: 200, tours: 1 };
  if (cents === 31100) return { packId: 'pack2', amount: 311, tours: 3 };
  throw new Error('Montant de paiement invalide.');
}

export async function createSasPayCheckoutSession(
  motif: PaymentMotif,
  packId: PaymentPackId = 'single'
): Promise<SasPayCheckoutSession> {
  const headers = await getAuthHeaders();
  const response = await fetch('/api/payments/create-session', {
    method: 'POST',
    headers,
    body: JSON.stringify({ motif, packId }),
  });

  const data = (await response.json().catch(() => ({}))) as Partial<SasPayCheckoutSession> & {
    error?: string;
  };

  if (!response.ok) {
    throw new Error(data.error || 'Impossible de lancer le paiement SasPay.');
  }

  if (
    !data.reference ||
    !data.sessionId ||
    !data.checkoutUrl ||
    !BLUEPRINT_CONSTRAINTS.REFERENCE_PATTERN.test(data.reference)
  ) {
    throw new Error('Réponse de paiement invalide.');
  }

  const offer = resolveOfferFromRecord({
    packId: data.packId ?? packId,
    amount: data.amount,
    tours: data.tours,
  });

  return {
    ...(data as SasPayCheckoutSession),
    amount: offer.amount,
    tours: offer.tours,
    packId: offer.packId,
  };
}

export async function createPendingPaymentDoc(
  uid: string,
  session: SasPayCheckoutSession
): Promise<void> {
  const path = `users/${uid}/payments/${session.reference}`;
  const offer = resolveOfferFromRecord({
    packId: session.packId,
    amount: session.amount,
    tours: session.tours,
  });
  try {
    await setDoc(doc(db, 'users', uid, 'payments', session.reference), {
      reference: session.reference.slice(0, BLUEPRINT_CONSTRAINTS.REFERENCE_MAX_LENGTH),
      userId: uid,
      sessionId: session.sessionId.slice(0, BLUEPRINT_CONSTRAINTS.SESSION_ID_MAX_LENGTH),
      amount: offer.amount,
      currency: 'XAF',
      motif: session.motif,
      packId: offer.packId,
      tours: offer.tours,
      status: 'PENDING',
      credited: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export interface SasPayStatusResponse {
  reference: string;
  sessionId: string;
  motif: PaymentMotif;
  packId?: PaymentPackId;
  tours?: number;
  amount: number;
  currency: 'XAF';
  status: PaymentStatus;
  claimed: boolean;
}

export async function fetchPaymentRecord(
  uid: string,
  reference: string
): Promise<PaymentRecord | null> {
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'payments', reference));
    if (!snap.exists()) {
      return null;
    }
    return snap.data() as PaymentRecord;
  } catch {
    return null;
  }
}

export async function checkSasPayPaymentStatus(
  reference: string,
  sessionId?: string
): Promise<SasPayStatusResponse> {
  const headers = await getAuthHeaders();
  const query = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : '';
  const response = await fetch(`/api/payments/status/${encodeURIComponent(reference)}${query}`, {
    method: 'GET',
    headers,
  });

  const data = (await response.json().catch(() => ({}))) as Partial<SasPayStatusResponse> & {
    error?: string;
  };

  if (!response.ok) {
    throw new Error(data.error || 'Paiement non confirmé.');
  }

  return data as SasPayStatusResponse;
}

export async function markServerPaymentClaimed(reference: string): Promise<void> {
  try {
    const headers = await getAuthHeaders();
    await fetch(`/api/payments/mark-claimed/${encodeURIComponent(reference)}`, {
      method: 'POST',
      headers,
    });
  } catch {
    // Non-fatal: Firestore transaction already prevents double crediting
  }
}

export interface CreditPaymentResult {
  updatedWallet: UserWallet;
  alreadyCredited: boolean;
  wasNegative: boolean;
  toursCredited: number;
}

export async function creditVerifiedSasPayPayment(
  uid: string,
  reference: string,
  verified?: { amount?: number; packId?: PaymentPackId }
): Promise<CreditPaymentResult> {
  const userRef = doc(db, 'users', uid);
  const paymentRef = doc(db, 'users', uid, 'payments', reference);

  try {
    return await runTransaction(db, async (transaction) => {
      const [userSnap, paymentSnap] = await Promise.all([
        transaction.get(userRef),
        transaction.get(paymentRef),
      ]);

      if (!userSnap.exists()) {
        throw new Error('Portefeuille introuvable.');
      }
      const userData = userSnap.data() as UserWallet;

      if (!paymentSnap.exists()) {
        throw new Error('Transaction introuvable.');
      }
      const paymentData = paymentSnap.data() as PaymentRecord;
      const recordedOffer = resolveOfferFromRecord({
        packId: paymentData.packId,
        amount: paymentData.amount,
        tours: paymentData.tours,
      });

      if (verified?.packId && verified.packId !== recordedOffer.packId) {
        throw new Error('Offre de paiement incohérente.');
      }
      if (
        !verified?.packId &&
        verified?.amount !== undefined &&
        Number(verified.amount) !== recordedOffer.amount
      ) {
        throw new Error('Montant de paiement incohérent.');
      }

      // Single-credit guarantee: if already credited, return current wallet untouched
      if (paymentData.credited || paymentData.status === 'SUCCESS') {
        return {
          updatedWallet: userData,
          alreadyCredited: true,
          wasNegative: paymentData.motif === 'remboursement',
          toursCredited: recordedOffer.tours,
        };
      }

      if (paymentData.status === 'FAILED') {
        throw new Error('Paiement non confirmé.');
      }

      const wasNegative = userData.toursDisponibles < 0;
      const nextTours = userData.toursDisponibles + recordedOffer.tours;

      transaction.update(paymentRef, {
        status: 'SUCCESS',
        credited: true,
        updatedAt: serverTimestamp(),
      });
      transaction.update(userRef, {
        toursDisponibles: nextTours,
        hasPaidMode: true,
        lastPaymentRef: reference,
        updatedAt: serverTimestamp(),
      });

      return {
        updatedWallet: {
          ...userData,
          toursDisponibles: nextTours,
          hasPaidMode: true,
          lastPaymentRef: reference,
        },
        alreadyCredited: false,
        wasNegative,
        toursCredited: recordedOffer.tours,
      };
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('Paiement non confirmé') ||
        error.message.includes('Montant de paiement') ||
        error.message.includes('Offre de paiement'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}/payments/${reference}`);
  }
}

export async function markSasPayPaymentFailed(
  uid: string,
  reference: string
): Promise<void> {
  const paymentRef = doc(db, 'users', uid, 'payments', reference);
  try {
    await runTransaction(db, async (transaction) => {
      const snap = await transaction.get(paymentRef);
      if (!snap.exists()) {
        return;
      }
      const data = snap.data() as PaymentRecord;
      if (data.status === 'PENDING' && !data.credited) {
        transaction.update(paymentRef, {
          status: 'FAILED',
          credited: false,
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch {
    // Non-fatal: server ledger already tracks failed status
  }
}

function generateWithdrawalId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join('');
  return `wd_${Date.now()}_${suffix}`;
}

export async function submitWithdrawalRequest(
  wallet: UserWallet,
  input: {
    amount: number;
    phoneNumber: string;
    operator: WithdrawalOperator;
  }
): Promise<WithdrawalRequest> {
  if (wallet.blocked) {
    throw new Error('Ton compte est temporairement bloqué.');
  }

  const amount = Math.floor(Number(input.amount));
  if (!Number.isFinite(amount) || amount < BLUEPRINT_CONSTRAINTS.MIN_WITHDRAWAL_FCFA) {
    throw new Error('Minimum 2 000 FCFA pour retirer.');
  }
  if (amount > wallet.argentGagne) {
    throw new Error('Montant supérieur à ton solde FCFA disponible.');
  }

  const cleanedPhone = input.phoneNumber.trim().replace(/\s+/g, ' ');
  if (!BLUEPRINT_CONSTRAINTS.MOMO_PHONE_PATTERN.test(cleanedPhone) || cleanedPhone.length < 6 || cleanedPhone.length > 25) {
    throw new Error('Numéro Mobile Money invalide.');
  }

  const operator: WithdrawalOperator = input.operator === 'MTN' ? 'MTN' : 'Airtel';
  const id = generateWithdrawalId();
  const payload: Record<string, unknown> = {
    id,
    userId: wallet.uid,
    userName: sanitizeDisplayName(wallet.displayName),
    amount,
    operator,
    phoneNumber: cleanedPhone,
    status: 'PENDING',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (wallet.email) {
    payload.userEmail = wallet.email.slice(0, BLUEPRINT_CONSTRAINTS.EMAIL_MAX_LENGTH);
  }

  const path = `withdrawals/${id}`;
  try {
    await setDoc(doc(db, 'withdrawals', id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  return {
    id,
    userId: wallet.uid,
    userName: sanitizeDisplayName(wallet.displayName),
    userEmail: wallet.email,
    amount,
    operator,
    phoneNumber: cleanedPhone,
    status: 'PENDING',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function extractCreatedMs(raw: unknown): number {
  if (!raw) return 0;
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof raw === 'object' && raw !== null && 'toMillis' in raw && typeof (raw as { toMillis: unknown }).toMillis === 'function') {
    return (raw as { toMillis: () => number }).toMillis();
  }
  return 0;
}

export async function fetchUserWithdrawals(uid: string): Promise<WithdrawalRequest[]> {
  const path = 'withdrawals';
  try {
    const q = query(collection(db, 'withdrawals'), where('userId', '==', uid));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => ({
      ...(d.data() as WithdrawalRequest),
      id: d.id,
    }));
    return items.sort((a, b) => extractCreatedMs(b.createdAt) - extractCreatedMs(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
