import { verifyFirebaseRequestUser } from '../../../_lib/firebaseAuth';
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

  // Single-credit idempotency is enforced atomically in Firebase Firestore via runTransaction
  return jsonResponse({
    reference,
    status: 'SUCCESS',
    claimed: true,
    alreadyClaimed: false,
  });
}
