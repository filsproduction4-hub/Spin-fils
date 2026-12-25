import {
  findLedgerEntryBySessionId,
  getLedgerEntry,
  requireDatabase,
  updateLedgerStatus,
} from '../../_lib/ledger';
import {
  computeHmacSha256Hex,
  fetchSasPaySessionStatus,
  getSasPayApiKey,
  getSasPayWebhookSecret,
  isMatchingExpectedAmount,
  isWebhookPingPayload,
  jsonResponse,
  normalizeSasPayStatus,
  REFERENCE_PATTERN,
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

  // Always return 200 OK to harmless ping/verification probes without modifying any payment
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

  const db = requireDatabase(env);
  if (!db) {
    console.error('SasPay webhook verified but D1 binding DB is missing.');
    return jsonResponse({ error: 'Database binding not configured.' }, 503);
  }

  const data =
    parsedPayload.data && typeof parsedPayload.data === 'object'
      ? (parsedPayload.data as Record<string, unknown>)
      : parsedPayload;
  const metadata =
    data.metadata && typeof data.metadata === 'object'
      ? (data.metadata as Record<string, unknown>)
      : {};

  const candidateReference = String(
    metadata.reference || data.external_reference || data.reference || ''
  ).trim();
  const candidateSessionId = String(
    data.checkout_session_id || data.session_id || data.id || ''
  ).trim();

  let entry = null;
  if (candidateReference && REFERENCE_PATTERN.test(candidateReference)) {
    entry = await getLedgerEntry(db, candidateReference);
  }
  if (!entry && candidateSessionId) {
    entry = await findLedgerEntryBySessionId(db, candidateSessionId);
  }

  if (!entry) {
    return jsonResponse({ received: true, matched: false }, 200);
  }

  const amountOk = isMatchingExpectedAmount(data);
  let normalizedStatus = normalizeSasPayStatus(data.status, eventHeader || parsedPayload.event);

  if (!amountOk && normalizedStatus === 'SUCCESS') {
    console.warn(`SasPay webhook amount/currency mismatch for reference ${entry.reference}`);
    return jsonResponse({ received: true, matched: true, ignored: 'amount_mismatch' }, 200);
  }

  // Double-check live status from SasPay API before confirming SUCCESS
  if (normalizedStatus === 'SUCCESS' && getSasPayApiKey(env)) {
    const verified = await fetchSasPaySessionStatus(entry.sessionId, env);
    if (!verified.amountOk) {
      console.warn(`SasPay API amount/currency mismatch for reference ${entry.reference}`);
      return jsonResponse({ received: true, matched: true, ignored: 'api_amount_mismatch' }, 200);
    }
    if (verified.status === 'FAILED') {
      normalizedStatus = 'FAILED';
    }
  }

  await updateLedgerStatus(db, entry, normalizedStatus, {
    webhookEvent: eventHeader || String(parsedPayload.event || ''),
    webhookReceivedAt: new Date().toISOString(),
  });

  return jsonResponse({ received: true, matched: true }, 200);
}
