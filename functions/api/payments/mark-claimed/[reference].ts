import { verifyFirebaseRequestUser } from '../../../_lib/firebaseAuth';
import { getLedgerEntry, markLedgerClaimedAtomic, requireDatabase } from '../../../_lib/ledger';
import { jsonResponse, REFERENCE_PATTERN } from '../../../_lib/saspay';
import { CfEventContext } from '../../../_lib/types';

export async function onRequestPost(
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

  const entry = await getLedgerEntry(db, reference);
  if (!entry) {
    return jsonResponse({ error: 'Transaction introuvable.' }, 404);
  }

  if (entry.uid !== user.uid) {
    return jsonResponse({ error: 'Accès refusé à cette transaction.' }, 403);
  }

  if (entry.status !== 'SUCCESS') {
    return jsonResponse({ error: 'Paiement non confirmé.' }, 409);
  }

  const { alreadyClaimed } = await markLedgerClaimedAtomic(db, reference);

  return jsonResponse({
    reference: entry.reference,
    status: entry.status,
    claimed: true,
    alreadyClaimed,
  });
}
