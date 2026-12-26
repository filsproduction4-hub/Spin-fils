import { CloudflareEnv, PaymentPackId, PaymentStatus } from './types';

export interface PaymentOffer {
  packId: PaymentPackId;
  amount: number;
  amountFormatted: string;
  tours: number;
  feeChargeMode: 'DEDUCTED';
}

export const PAYMENT_OFFERS: Record<PaymentPackId, PaymentOffer> = {
  single: {
    packId: 'single',
    amount: 200,
    amountFormatted: '200.00',
    tours: 1,
    feeChargeMode: 'DEDUCTED',
  },
  pack2: {
    packId: 'pack2',
    amount: 311,
    amountFormatted: '311.00',
    tours: 2,
    feeChargeMode: 'DEDUCTED',
  },
};

export const PAYMENT_AMOUNT_XAF = PAYMENT_OFFERS.single.amount;
export const PAYMENT_CURRENCY = 'XAF' as const;
export const WEBHOOK_MAX_SKEW_SECONDS = 300;
export const REFERENCE_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

export function resolvePaymentOffer(rawPackId: unknown): PaymentOffer | null {
  if (rawPackId === undefined || rawPackId === null || rawPackId === '') {
    return PAYMENT_OFFERS.single;
  }
  if (rawPackId === 'single' || rawPackId === 'pack2') {
    return PAYMENT_OFFERS[rawPackId];
  }
  return null;
}

export function getOfferByAmount(amount: unknown): PaymentOffer | null {
  const parsed = Number(amount);
  if (!Number.isFinite(parsed)) {
    return null;
  }
  const cents = Math.round(parsed * 100);
  if (cents === PAYMENT_OFFERS.single.amount * 100) {
    return PAYMENT_OFFERS.single;
  }
  if (cents === PAYMENT_OFFERS.pack2.amount * 100) {
    return PAYMENT_OFFERS.pack2;
  }
  return null;
}

/**
 * Resolves the authoritative offer primarily from the packId recorded at payment creation,
 * falling back strictly to amount only for legacy payments created without packId.
 */
export function resolveOfferFromRecord(record: {
  packId?: unknown;
  amount?: unknown;
  tours?: unknown;
}): PaymentOffer | null {
  if (record.packId !== undefined && record.packId !== null && record.packId !== '') {
    if (record.packId !== 'single' && record.packId !== 'pack2') {
      return null;
    }
    const offer = PAYMENT_OFFERS[record.packId];
    if (record.tours !== undefined && record.tours !== null && String(record.tours).trim() !== '') {
      const parsedTours = Number(record.tours);
      if (!Number.isFinite(parsedTours) || parsedTours !== offer.tours) {
        return null;
      }
    }
    return offer;
  }
  return getOfferByAmount(record.amount);
}

export function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(extraHeaders ?? {}),
    },
  });
}

export function getSasPayApiKey(env: CloudflareEnv): string {
  return (env.SASPAY_API_KEY || '').trim();
}

export function getSasPayWebhookSecret(env: CloudflareEnv): string {
  return (env.SASPAY_WEBHOOK_SECRET || '').trim();
}

export function getSasPayBaseUrl(env: CloudflareEnv): string {
  const configured = (env.SASPAY_BASE_URL || 'https://api.saspay.me').trim();
  return configured.replace(/\/+$/, '');
}

export function resolveAppUrl(request: Request, env: CloudflareEnv): string {
  const envUrl = (env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl && envUrl !== 'MY_APP_URL' && /^https?:\/\//i.test(envUrl)) {
    return envUrl;
  }
  const parsed = new URL(request.url);
  return `${parsed.protocol}//${parsed.host}`.replace(/\/+$/, '');
}

export function generatePaymentReference(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `SF-${Date.now()}-${hex}`;
}

export function normalizeSasPayStatus(rawStatus: unknown, rawEvent?: unknown): PaymentStatus {
  const status = typeof rawStatus === 'string' ? rawStatus.trim().toUpperCase() : '';
  const event = typeof rawEvent === 'string' ? rawEvent.trim().toLowerCase() : '';

  if (['FAILED', 'CANCELLED', 'CANCELED', 'EXPIRED', 'REJECTED', 'DECLINED'].includes(status)) {
    return 'FAILED';
  }
  if (['SUCCESS', 'COMPLETED', 'PAID', 'SUCCEEDED'].includes(status)) {
    return 'SUCCESS';
  }
  if (['transaction.failed', 'transaction.cancelled', 'transaction.canceled', 'transaction.expired'].includes(event)) {
    return 'FAILED';
  }
  if (['transaction.success', 'checkout.completed', 'payment.succeeded', 'checkout.session.completed'].includes(event)) {
    return 'SUCCESS';
  }
  return 'PENDING';
}

export function isMatchingExpectedAmount(
  payload: Record<string, unknown>,
  expectedAmount?: number
): boolean {
  if ('currency' in payload && payload.currency !== undefined && payload.currency !== null) {
    if (String(payload.currency).trim().toUpperCase() !== PAYMENT_CURRENCY) {
      return false;
    }
  }
  if ('amount' in payload && payload.amount !== undefined && payload.amount !== null) {
    const observedOffer = getOfferByAmount(payload.amount);
    if (!observedOffer) {
      return false;
    }
    if (expectedAmount !== undefined) {
      const expectedOffer = getOfferByAmount(expectedAmount);
      if (!expectedOffer || observedOffer.amount !== expectedOffer.amount) {
        return false;
      }
    }
  } else if (expectedAmount !== undefined && !getOfferByAmount(expectedAmount)) {
    return false;
  }
  return true;
}

export function sanitizeExternalErrorText(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk|pk|whsec|sas)_[A-Za-z0-9._\-]+/gi, '[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

export function isWebhookPingPayload(
  rawText: string,
  payload: Record<string, unknown> | null,
  eventHeader: string
): boolean {
  const trimmed = rawText.trim();
  if (!trimmed || trimmed === '{}' || trimmed === '[]') {
    return true;
  }
  const lowerEvent = String(eventHeader || payload?.event || payload?.type || '')
    .trim()
    .toLowerCase();
  if (
    [
      'ping',
      'test',
      'webhook.test',
      'webhook.ping',
      'webhook.verify',
      'webhook.verification',
      'verification',
      'health',
      'healthcheck',
    ].includes(lowerEvent)
  ) {
    return true;
  }
  if (payload) {
    if (payload.ping === true || payload.test === true) {
      return true;
    }
    const data =
      typeof payload.data === 'object' && payload.data !== null
        ? (payload.data as Record<string, unknown>)
        : null;
    if (data && (data.ping === true || data.test === true)) {
      return true;
    }
  }
  return false;
}

export async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function safeCompareHexSignature(received: string, expected: string): boolean {
  const normalizedReceived = received.trim().replace(/^sha256=/i, '').toLowerCase();
  const normalizedExpected = expected.trim().toLowerCase();
  if (
    !/^[a-f0-9]+$/.test(normalizedReceived) ||
    normalizedReceived.length !== normalizedExpected.length
  ) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < normalizedReceived.length; i += 1) {
    diff |= normalizedReceived.charCodeAt(i) ^ normalizedExpected.charCodeAt(i);
  }
  return diff === 0;
}

export interface SasPaySessionVerification {
  status: PaymentStatus;
  amountOk: boolean;
  rawStatus?: string;
  amount?: number;
  tours?: number;
  packId?: PaymentPackId;
  metadataUid?: string;
  metadataReference?: string;
  metadataMotif?: string;
  metadataPackId?: PaymentPackId;
}

export async function fetchSasPaySessionStatus(
  sessionId: string,
  env: CloudflareEnv,
  expectedAmount?: number
): Promise<SasPaySessionVerification> {
  const apiKey = getSasPayApiKey(env);
  if (!apiKey) {
    return { status: 'PENDING', amountOk: true };
  }

  const baseUrl = getSasPayBaseUrl(env);
  const encodedId = encodeURIComponent(sessionId);
  const endpoints = [
    `${baseUrl}/api/v1/checkout-sessions/${encodedId}/status/`,
    `${baseUrl}/api/v1/checkout-sessions/${encodedId}/`,
  ];

  for (const url of endpoints) {
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(12000),
      });

      if (!response.ok) {
        continue;
      }

      const body = (await response.json()) as Record<string, unknown>;
      const data =
        body && typeof body.data === 'object' && body.data !== null
          ? (body.data as Record<string, unknown>)
          : body;

      const metadata =
        data && typeof data.metadata === 'object' && data.metadata !== null
          ? (data.metadata as Record<string, unknown>)
          : {};

      const metadataPackId =
        metadata.packId === 'single' || metadata.packId === 'pack2'
          ? (metadata.packId as PaymentPackId)
          : undefined;
      const metadataOffer = metadataPackId ? PAYMENT_OFFERS[metadataPackId] : undefined;
      const requiredAmount = expectedAmount ?? metadataOffer?.amount;

      let amountOk = isMatchingExpectedAmount(data, requiredAmount);
      const authoritativeOffer = resolveOfferFromRecord({
        packId: metadataPackId,
        amount: data.amount ?? expectedAmount,
        tours: metadata.tours,
      });
      const observedAmountOffer =
        'amount' in data && data.amount !== undefined && data.amount !== null
          ? getOfferByAmount(data.amount)
          : null;

      if (!authoritativeOffer) {
        amountOk = false;
      }
      if (amountOk && metadataOffer && observedAmountOffer && metadataOffer.amount !== observedAmountOffer.amount) {
        amountOk = false;
      }

      const rawStatus = typeof data.status === 'string' ? data.status : undefined;
      return {
        status: normalizeSasPayStatus(rawStatus),
        amountOk,
        rawStatus,
        amount: authoritativeOffer?.amount,
        tours: authoritativeOffer?.tours,
        packId: authoritativeOffer?.packId,
        metadataUid: typeof metadata.uid === 'string' ? metadata.uid.trim() : undefined,
        metadataReference:
          typeof metadata.reference === 'string'
            ? metadata.reference.trim()
            : typeof data.external_reference === 'string'
              ? data.external_reference.trim()
              : undefined,
        metadataMotif: typeof metadata.motif === 'string' ? metadata.motif.trim() : undefined,
        metadataPackId,
      };
    } catch {
      continue;
    }
  }

  return { status: 'PENDING', amountOk: true };
}
