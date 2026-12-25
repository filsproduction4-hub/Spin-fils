import { verifyFirebaseRequestUser } from '../../../_lib/firebaseAuth';
import { getLedgerEntry, requireDatabase, updateLedgerStatus } from '../../../_lib/ledger';
import {
  fetchSasPaySessionStatus,
  getSasPayApiKey,
  jsonResponse,
  REFERENCE_PATTERN,
} from '../../../_lib/saspay';
import { CfEventContext } from '../../../_lib/types';

export async function onRequestGet(
  context: CfEventContext<{ reference: string }>
): Promise<Response> {
  const { user, error } = await verifyFirebaseRequestUser(context.request, context.env);
  if (!user) {
    return jsonResponse({ error: error || 'Authentification requise.' }, 401);
  }

  const reference = String(context.params.reference || '').trim();
  if (!REFERENCE_PATTERN.test(reference)) {
    return jsonResponse({ error: 'Référence de paiement invalide.' }, 400);
  }

  const db = requireDatabase(context.env);
  if (!db) {
    return jsonResponse({ error: 'Base Cloudflare D1 (binding DB) non configurée.' }, 503);
  }

  let entry = await getLedgerEntry(db, reference);
  if (!entry) {
    return jsonResponse({ error: 'Transaction introuvable.' }, 404);
  }

  if (entry.uid !== user.uid) {
    return jsonResponse({ error: 'Accès refusé à cette transaction.' }, 403);
  }

  if (entry.status === 'PENDING' && getSasPayApiKey(context.env)) {
    const verified = await fetchSasPaySessionStatus(entry.sessionId, context.env);
    if (!verified.amountOk && verified.status === 'SUCCESS') {
      console.warn(`SasPay status amount/currency mismatch for reference ${entry.reference}`);
    } else if (verified.status !== 'PENDING') {
      entry = await updateLedgerStatus(db, entry, verified.status);
    }
  }

  return jsonResponse({
    reference: entry.reference,
    sessionId: entry.sessionId,
    motif: entry.motif,
    amount: entry.amount,
    currency: entry.currency,
    status: entry.status,
    claimed: entry.claimed,
  });
}
