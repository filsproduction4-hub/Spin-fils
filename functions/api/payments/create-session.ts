import { verifyFirebaseRequestUser } from '../../_lib/firebaseAuth';
import {
  generatePaymentReference,
  getSasPayApiKey,
  getSasPayBaseUrl,
  jsonResponse,
  PAYMENT_CURRENCY,
  resolveAppUrl,
  resolvePaymentOffer,
  sanitizeExternalErrorText,
} from '../../_lib/saspay';
import { CfEventContext, PaymentMotif } from '../../_lib/types';

export async function onRequestPost(context: CfEventContext): Promise<Response> {
  const { user, error } = await verifyFirebaseRequestUser(context.request, context.env);
  if (!user) {
    return jsonResponse({ error: error || 'Authentification requise.' }, 401);
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await context.request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Requête JSON invalide.' }, 400);
  }

  const motifRaw = body.motif;
  if (motifRaw !== 'achat_tour' && motifRaw !== 'remboursement') {
    return jsonResponse({ error: 'Motif de paiement invalide.' }, 400);
  }
  const motif: PaymentMotif = motifRaw;

  const offer = resolvePaymentOffer(body.packId);
  if (!offer) {
    return jsonResponse({ error: 'Offre de paiement invalide.' }, 400);
  }

  const apiKey = getSasPayApiKey(context.env);
  if (!apiKey) {
    return jsonResponse(
      { error: 'Le paiement SasPay n’est pas encore configuré (clé SASPAY_API_KEY manquante).' },
      503
    );
  }

  const reference = generatePaymentReference();
  const appUrl = resolveAppUrl(context.request, context.env);
  const returnUrl = `${appUrl}/?payment_ref=${encodeURIComponent(reference)}`;
  const baseUrl = getSasPayBaseUrl(context.env);

  const description =
    motif === 'remboursement'
      ? offer.tours === 2
        ? 'Spin Fils - Remboursement 2 tours (311 FCFA)'
        : 'Spin Fils - Remboursement tour (200 FCFA)'
      : offer.tours === 2
        ? 'Spin Fils - Pack 2 tours (311 FCFA)'
        : 'Spin Fils - Achat 1 tour (200 FCFA)';

  const sasPayPayload: Record<string, unknown> = {
    amount: offer.amountFormatted,
    currency: PAYMENT_CURRENCY,
    fee_charge_mode: offer.feeChargeMode,
    description,
    return_url: returnUrl,
    metadata: {
      reference,
      uid: user.uid,
      motif,
      packId: offer.packId,
      tours: String(offer.tours),
      expectedAmount: String(offer.amount),
      feeChargeMode: offer.feeChargeMode,
    },
  };

  if (user.email) {
    sasPayPayload.customer_email = user.email;
  }
  if (user.name) {
    sasPayPayload.customer_name = user.name;
  }

  try {
    const response = await fetch(`${baseUrl}/api/v1/checkout-sessions/`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(sasPayPayload),
      signal: AbortSignal.timeout(15000),
    });

    const rawText = await response.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      parsed = {};
    }

    if (!response.ok) {
      const detailCandidate =
        typeof parsed.message === 'string'
          ? parsed.message
          : typeof parsed.detail === 'string'
            ? parsed.detail
            : typeof parsed.error === 'string'
              ? parsed.error
              : rawText;
      const safeDetail = sanitizeExternalErrorText(detailCandidate || 'Erreur inconnue');
      console.error(`SasPay checkout creation failed (HTTP ${response.status}) at ${baseUrl}: ${safeDetail}`);
      return jsonResponse(
        { error: `Impossible de créer la session SasPay (HTTP ${response.status}) : ${safeDetail}` },
        502
      );
    }

    const data =
      parsed && typeof parsed.data === 'object' && parsed.data !== null
        ? (parsed.data as Record<string, unknown>)
        : parsed;

    const sessionId = String(data.id || '').trim().slice(0, 128);
    const checkoutUrl = String(data.checkout_url || '').trim();

    let parsedCheckoutUrl: URL;
    try {
      parsedCheckoutUrl = new URL(checkoutUrl);
    } catch {
      return jsonResponse({ error: 'Lien de paiement SasPay invalide.' }, 502);
    }

    if (!sessionId || parsedCheckoutUrl.protocol !== 'https:') {
      return jsonResponse({ error: 'Réponse de session SasPay incomplète.' }, 502);
    }

    // Pending transaction is persisted directly in Firebase Firestore by the client
    return jsonResponse(
      {
        reference,
        sessionId,
        checkoutUrl: parsedCheckoutUrl.toString(),
        motif,
        packId: offer.packId,
        tours: offer.tours,
        amount: offer.amount,
        currency: PAYMENT_CURRENCY,
        status: 'PENDING',
      },
      201
    );
  } catch (err) {
    const safeErr = sanitizeExternalErrorText(err instanceof Error ? err.message : String(err));
    console.error(`SasPay session request error: ${safeErr}`);
    return jsonResponse({ error: `Erreur de connexion avec SasPay : ${safeErr}` }, 502);
  }
}
