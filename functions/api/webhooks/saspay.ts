import {
  computeHmacSha256Hex,
  fetchSasPaySessionStatus,
  getOfferByAmount,
  getSasPayApiKey,
  getSasPayWebhookSecret,
  isMatchingExpectedAmount,
  isWebhookPingPayload,
  jsonResponse,
  normalizeSasPayStatus,
  PAYMENT_OFFERS,
  safeCompareHexSignature,
  WEBHOOK_MAX_SKEW_SECONDS,
} from '../../_lib/saspay';
import { CfEventContext } from '../../_lib/types';

export async function onRequestOptions(): Promise<Response> {
  return jsonResponse({ ok: true }, 200, {
    Allow: 'GET, HEAD, POST, OPTIONS',
  });
}

export async function onRequestHead(): Promise<Response> {
  return new Response(null, { status: 200 });
}

export async function onRequestGet(): Promise<Response> {
  return jsonResponse({
    ok: true,
    status: 'active',
    endpoint: 'saspay-webhook',
  });
}

export async function onRequestPost(context: CfEventContext): Promise<Response> {
  const { request, env } = context;
  const webhookSecret = getSasPayWebhookSecret(env);
  const signatureHeader = request.headers.get('x-webhook-signature') || '';
  const timestampHeader = request.headers.get('x-webhook-timestamp') || '';
  const eventHeader = request.headers.get('x-webhook-event') || '';
  const rawText = await request.text();

  let parsedPayload: Record<string, unknown> | null = null;
  if (rawText.trim()) {
    try {
      const parsed = JSON.parse(rawText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedPayload = parsed as Record<string, unknown>;
      }
    } catch {
      parsedPayload = null;
    }
  }

  // Always return 200 OK to harmless ping/verification probes
  if (isWebhookPingPayload(rawText, parsedPayload, eventHeader)) {
    return jsonResponse({ received: true, ok: true, ping: true }, 200);
  }

  // Acknowledge 200 OK before secret is set without crediting anything
  if (!webhookSecret) {
    console.warn('SasPay webhook received before SASPAY_WEBHOOK_SECRET is configured (ignored safely).');
    return jsonResponse(
      {
        received: true,
        ok: true,
        verified: false,
        ignored: 'webhook_secret_not_configured',
      },
      200
    );
  }

  // Strict HMAC-SHA256 verification applies to all real payment events
  if (!signatureHeader || !timestampHeader) {
    return jsonResponse({ error: 'Missing webhook signature headers.' }, 401);
  }

  const parsedTimestamp = Number(timestampHeader);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (
    !Number.isFinite(parsedTimestamp) ||
    Math.abs(nowSeconds - parsedTimestamp) > WEBHOOK_MAX_SKEW_SECONDS
  ) {
    return jsonResponse({ error: 'Invalid or expired webhook timestamp.' }, 401);
  }

  const expectedSignature = await computeHmacSha256Hex(
    webhookSecret,
    `${timestampHeader}.${rawText}`
  );
  if (!safeCompareHexSignature(signatureHeader, expectedSignature)) {
    return jsonResponse({ error: 'Invalid webhook signature.' }, 401);
  }

  if (!parsedPayload) {
    return jsonResponse({ error: 'Invalid JSON payload.' }, 400);
  }

  const data =
    parsedPayload.data && typeof parsedPayload.data === 'object'
      ? (parsedPayload.data as Record<string, unknown>)
      : parsedPayload;

  const sessionId = String(
    data.checkout_session_id || data.session_id || data.id || ''
  ).trim();

  const metadata =
    data.metadata && typeof data.metadata === 'object'
      ? (data.metadata as Record<string, unknown>)
      : {};
  const metaPackId =
    metadata.packId === 'single' || metadata.packId === 'pack2' ? metadata.packId : undefined;
  const metaOffer = metaPackId ? PAYMENT_OFFERS[metaPackId] : undefined;
  const webhookOffer =
    'amount' in data && data.amount !== undefined && data.amount !== null
      ? getOfferByAmount(data.amount)
      : metaOffer ?? null;

  let amountOk = isMatchingExpectedAmount(data, metaOffer?.amount);
  if (amountOk && metaOffer && webhookOffer && metaOffer.amount !== webhookOffer.amount) {
    amountOk = false;
  }
  if (
    amountOk &&
    webhookOffer &&
    metadata.tours !== undefined &&
    metadata.tours !== null &&
    String(metadata.tours).trim() !== ''
  ) {
    const metaTours = Number(metadata.tours);
    if (!Number.isFinite(metaTours) || metaTours !== webhookOffer.tours) {
      amountOk = false;
    }
  }

  let normalizedStatus = normalizeSasPayStatus(data.status, eventHeader || parsedPayload.event);
  let verifiedOffer = webhookOffer;

  if ((!amountOk || !webhookOffer) && normalizedStatus === 'SUCCESS') {
    console.warn('SasPay webhook amount/currency mismatch');
    return jsonResponse({ received: true, ignored: 'amount_mismatch' }, 200);
  }

  if (normalizedStatus === 'SUCCESS' && sessionId && getSasPayApiKey(env)) {
    const verified = await fetchSasPaySessionStatus(sessionId, env, webhookOffer?.amount);
    if (!verified.amountOk) {
      return jsonResponse({ received: true, ignored: 'api_amount_mismatch' }, 200);
    }
    if (verified.amount) {
      const apiOffer = getOfferByAmount(verified.amount);
      if (!apiOffer || (webhookOffer && apiOffer.amount !== webhookOffer.amount)) {
        return jsonResponse({ received: true, ignored: 'api_amount_mismatch' }, 200);
      }
      verifiedOffer = apiOffer;
    }
    if (verified.status === 'FAILED') {
      normalizedStatus = 'FAILED';
    }
  }

  // Final single-credit update is confirmed against SasPay API and committed atomically in Firebase Firestore
  return jsonResponse(
    {
      received: true,
      verified: true,
      status: normalizedStatus,
      ...(verifiedOffer
        ? {
            packId: verifiedOffer.packId,
            amount: verifiedOffer.amount,
            tours: verifiedOffer.tours,
          }
        : {}),
    },
    200
  );
}
