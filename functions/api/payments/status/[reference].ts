import { verifyFirebaseRequestUser } from '../../../_lib/firebaseAuth';
import {
  fetchSasPaySessionStatus,
  getSasPayApiKey,
  jsonResponse,
  PAYMENT_CURRENCY,
  PAYMENT_OFFERS,
  REFERENCE_PATTERN,
  resolveOfferFromRecord,
} from '../../../_lib/saspay';
import { CfEventContext, PaymentMotif } from '../../../_lib/types';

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

  const url = new URL(context.request.url);
  const sessionId = (url.searchParams.get('session_id') || '').trim().slice(0, 128);
  if (!sessionId) {
    return jsonResponse({ error: 'Session de paiement introuvable.' }, 404);
  }

  if (!getSasPayApiKey(context.env)) {
    return jsonResponse(
      { error: 'Le paiement SasPay n’est pas encore configuré (clé SASPAY_API_KEY manquante).' },
      503
    );
  }

  const verified = await fetchSasPaySessionStatus(sessionId, context.env);

  // Verify session ownership and reference against SasPay metadata when provided
  if (verified.metadataUid && verified.metadataUid !== user.uid) {
    return jsonResponse({ error: 'Accès refusé à cette transaction.' }, 403);
  }
  if (verified.metadataReference && verified.metadataReference !== reference) {
    return jsonResponse({ error: 'Référence de paiement incohérente.' }, 403);
  }

  const resolvedOffer = resolveOfferFromRecord({
    packId: verified.metadataPackId ?? verified.packId,
    amount: verified.amount,
    tours: verified.tours,
  });

  let status = verified.status;
  if ((!verified.amountOk || !resolvedOffer) && status === 'SUCCESS') {
    console.warn(`SasPay status offer/amount mismatch for reference ${reference}`);
    status = 'PENDING';
  }

  const finalOffer = resolvedOffer ?? PAYMENT_OFFERS.single;
  const motif: PaymentMotif =
    verified.metadataMotif === 'remboursement' ? 'remboursement' : 'achat_tour';

  return jsonResponse({
    reference,
    sessionId,
    motif,
    packId: finalOffer.packId,
    tours: finalOffer.tours,
    amount: finalOffer.amount,
    currency: PAYMENT_CURRENCY,
    status,
    claimed: false,
  });
}
