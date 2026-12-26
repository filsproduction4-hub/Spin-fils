import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { DecodedIdToken, getAuth } from 'firebase-admin/auth';
import {
  handleAdminAccessGet,
  handleAdminActionPost,
  handleAdminOverviewGet,
} from './functions/_lib/adminApi';
import {
  getOfferByAmount,
  isMatchingExpectedAmount,
  PAYMENT_CURRENCY,
  PAYMENT_OFFERS,
  resolvePaymentOffer,
} from './functions/_lib/saspay';
import { CloudflareEnv, PaymentPackId } from './functions/_lib/types';

type PaymentMotif = 'achat_tour' | 'remboursement';
type PaymentStatus = 'PENDING' | 'SUCCESS' | 'FAILED';

interface LedgerEntry {
  reference: string;
  sessionId: string;
  uid: string;
  motif: PaymentMotif;
  packId?: PaymentPackId;
  tours?: number;
  amount: number;
  currency: 'XAF';
  status: PaymentStatus;
  claimed: boolean;
  createdAt: string;
  updatedAt: string;
  webhookReceivedAt?: string;
  webhookEvent?: string;
}

interface AuthenticatedRequest extends Request {
  firebaseUser?: DecodedIdToken;
}

const PORT = Number(process.env.PORT) || 3000;
const WEBHOOK_MAX_SKEW_SECONDS = 300;
const REFERENCE_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const LEDGER_DIR = path.resolve(process.cwd(), 'data');
const LEDGER_FILE = path.join(LEDGER_DIR, 'payments-ledger.json');

// Read Firebase projectId strictly to verify client ID tokens (no IAM needed on Starter Tier)
const firebaseConfigPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8')) as {
  projectId: string;
};

const firebaseAdminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });

// Persistent idempotent payment ledger (server-side only, never exposed via static middleware)
const ledger = new Map<string, LedgerEntry>();

function loadLedger(): void {
  try {
    if (!fs.existsSync(LEDGER_FILE)) {
      return;
    }
    const raw = fs.readFileSync(LEDGER_FILE, 'utf8');
    const parsed = JSON.parse(raw) as LedgerEntry[];
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (entry && typeof entry.reference === 'string' && REFERENCE_PATTERN.test(entry.reference)) {
          ledger.set(entry.reference, entry);
        }
      }
    }
  } catch (error) {
    console.error('Failed to load payment ledger:', error instanceof Error ? error.message : String(error));
  }
}

function saveLedger(): void {
  try {
    if (!fs.existsSync(LEDGER_DIR)) {
      fs.mkdirSync(LEDGER_DIR, { recursive: true });
    }
    const tmpFile = `${LEDGER_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(Array.from(ledger.values()), null, 2), 'utf8');
    fs.renameSync(tmpFile, LEDGER_FILE);
  } catch (error) {
    console.error('Failed to persist payment ledger:', error instanceof Error ? error.message : String(error));
  }
}

function findEntryBySessionId(sessionId: string): LedgerEntry | undefined {
  for (const entry of ledger.values()) {
    if (entry.sessionId === sessionId) {
      return entry;
    }
  }
  return undefined;
}

function getSasPayApiKey(): string {
  return (process.env.SASPAY_API_KEY || '').trim();
}

function getSasPayWebhookSecret(): string {
  return (process.env.SASPAY_WEBHOOK_SECRET || '').trim();
}

function getSasPayBaseUrl(): string {
  const configured = (process.env.SASPAY_BASE_URL || 'https://api.saspay.me').trim();
  return configured.replace(/\/+$/, '');
}

function resolveAppUrl(req: Request): string {
  const envUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl && envUrl !== 'MY_APP_URL' && /^https?:\/\//i.test(envUrl)) {
    return envUrl;
  }
  const forwardedProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();
  const forwardedHost = String(req.headers['x-forwarded-host'] || req.get('host') || `localhost:${PORT}`)
    .split(',')[0]
    .trim();
  const safeProto = forwardedProto === 'http' || forwardedProto === 'https' ? forwardedProto : 'https';
  return `${safeProto}://${forwardedHost}`.replace(/\/+$/, '');
}

function normalizeSasPayStatus(rawStatus: unknown, rawEvent?: unknown): PaymentStatus {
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

function sanitizeExternalErrorText(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk|pk|whsec|sas)_[A-Za-z0-9._\-]+/gi, '[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function isWebhookPingPayload(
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

function safeCompareHexSignature(received: string, expected: string): boolean {
  const normalizedReceived = received.trim().replace(/^sha256=/i, '').toLowerCase();
  const normalizedExpected = expected.trim().toLowerCase();
  if (!/^[a-f0-9]+$/.test(normalizedReceived) || normalizedReceived.length !== normalizedExpected.length) {
    return false;
  }
  const a = Buffer.from(normalizedReceived, 'hex');
  const b = Buffer.from(normalizedExpected, 'hex');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

async function fetchSasPaySessionStatus(
  sessionId: string,
  expectedAmount?: number
): Promise<{
  status: PaymentStatus;
  amountOk: boolean;
  rawStatus?: string;
  amount?: number;
  tours?: number;
  packId?: PaymentPackId;
}> {
  const apiKey = getSasPayApiKey();
  if (!apiKey) {
    return { status: 'PENDING', amountOk: true };
  }

  const baseUrl = getSasPayBaseUrl();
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
        if (response.status === 404) {
          continue;
        }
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
      const metaPackId =
        metadata.packId === 'single' || metadata.packId === 'pack2'
          ? (metadata.packId as PaymentPackId)
          : undefined;
      const metaOffer = metaPackId ? PAYMENT_OFFERS[metaPackId] : undefined;
      const requiredAmount = expectedAmount ?? metaOffer?.amount;

      let amountOk = isMatchingExpectedAmount(data, requiredAmount);
      const observedOffer =
        'amount' in data && data.amount !== undefined && data.amount !== null
          ? getOfferByAmount(data.amount)
          : metaOffer ?? (expectedAmount !== undefined ? getOfferByAmount(expectedAmount) : null);

      if (amountOk && metaOffer && observedOffer && metaOffer.amount !== observedOffer.amount) {
        amountOk = false;
      }
      if (
        amountOk &&
        observedOffer &&
        metadata.tours !== undefined &&
        metadata.tours !== null &&
        String(metadata.tours).trim() !== ''
      ) {
        const metaTours = Number(metadata.tours);
        if (!Number.isFinite(metaTours) || metaTours !== observedOffer.tours) {
          amountOk = false;
        }
      }

      const rawStatus = typeof data.status === 'string' ? data.status : undefined;
      return {
        status: normalizeSasPayStatus(rawStatus),
        amountOk,
        rawStatus,
        amount: observedOffer?.amount,
        tours: observedOffer?.tours,
        packId: observedOffer?.packId,
      };
    } catch {
      continue;
    }
  }

  return { status: 'PENDING', amountOk: true };
}

function updateLedgerStatus(
  entry: LedgerEntry,
  nextStatus: PaymentStatus,
  meta?: { webhookEvent?: string; webhookReceivedAt?: string }
): LedgerEntry {
  const now = new Date().toISOString();
  // Never downgrade an already confirmed SUCCESS payment
  if (entry.status !== 'SUCCESS' && nextStatus !== entry.status) {
    entry.status = nextStatus;
  }
  if (meta?.webhookEvent) {
    entry.webhookEvent = meta.webhookEvent;
  }
  if (meta?.webhookReceivedAt) {
    entry.webhookReceivedAt = meta.webhookReceivedAt;
  }
  entry.updatedAt = now;
  ledger.set(entry.reference, entry);
  saveLedger();
  return entry;
}

async function requireFirebaseUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = String(req.headers.authorization || '');
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentification requise.' });
    return;
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    res.status(401).json({ error: 'Jeton de session manquant.' });
    return;
  }

  try {
    const decoded = await getAuth(firebaseAdminApp).verifyIdToken(idToken);
    req.firebaseUser = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Session expirée ou invalide.' });
  }
}

loadLedger();

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  // 1. Public SasPay Webhook endpoint (no user auth, no login redirect)
  // GET / HEAD / OPTIONS answer 200 OK for SasPay endpoint reachability verification
  app.options('/api/webhooks/saspay', (_req: Request, res: Response) => {
    res.setHeader('Allow', 'GET, HEAD, POST, OPTIONS');
    res.status(200).json({ ok: true });
  });

  app.head('/api/webhooks/saspay', (_req: Request, res: Response) => {
    res.status(200).end();
  });

  app.get('/api/webhooks/saspay', (_req: Request, res: Response) => {
    res.status(200).json({
      ok: true,
      status: 'active',
      endpoint: 'saspay-webhook',
    });
  });

  // POST MUST read exact raw bytes BEFORE express.json() for HMAC-SHA256 verification
  app.post(
    '/api/webhooks/saspay',
    express.raw({ type: '*/*', limit: '1mb' }),
    async (req: Request, res: Response) => {
      const webhookSecret = getSasPayWebhookSecret();
      const signatureHeader = String(req.headers['x-webhook-signature'] || '');
      const timestampHeader = String(req.headers['x-webhook-timestamp'] || '');
      const eventHeader = String(req.headers['x-webhook-event'] || '');
      const rawBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
      const rawText = rawBuffer.toString('utf8');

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

      // Always respond 200 OK to harmless ping/verification probes without mutating any payment
      if (isWebhookPingPayload(rawText, parsedPayload, eventHeader)) {
        res.status(200).json({ received: true, ok: true, ping: true });
        return;
      }

      // If SASPAY_WEBHOOK_SECRET is not yet configured, acknowledge 200 OK without crediting anything
      if (!webhookSecret) {
        console.warn('SasPay webhook received before SASPAY_WEBHOOK_SECRET is configured (ignored safely).');
        res.status(200).json({
          received: true,
          ok: true,
          verified: false,
          ignored: 'webhook_secret_not_configured',
        });
        return;
      }

      // Strict HMAC-SHA256 verification applies to all real payment events
      if (!signatureHeader || !timestampHeader) {
        res.status(401).json({ error: 'Missing webhook signature headers.' });
        return;
      }

      const parsedTimestamp = Number(timestampHeader);
      const nowSeconds = Math.floor(Date.now() / 1000);
      if (
        !Number.isFinite(parsedTimestamp) ||
        Math.abs(nowSeconds - parsedTimestamp) > WEBHOOK_MAX_SKEW_SECONDS
      ) {
        res.status(401).json({ error: 'Invalid or expired webhook timestamp.' });
        return;
      }

      const signedPayload = `${timestampHeader}.${rawText}`;
      const expectedSignature = crypto
        .createHmac('sha256', webhookSecret)
        .update(signedPayload)
        .digest('hex');

      if (!safeCompareHexSignature(signatureHeader, expectedSignature)) {
        res.status(401).json({ error: 'Invalid webhook signature.' });
        return;
      }

      if (!parsedPayload) {
        res.status(400).json({ error: 'Invalid JSON payload.' });
        return;
      }

      const payload = parsedPayload;
      const data =
        payload && typeof payload.data === 'object' && payload.data !== null
          ? (payload.data as Record<string, unknown>)
          : payload;
      const metadata =
        data && typeof data.metadata === 'object' && data.metadata !== null
          ? (data.metadata as Record<string, unknown>)
          : {};

      const candidateReference = String(
        metadata.reference || data.external_reference || data.reference || ''
      ).trim();
      const candidateSessionId = String(
        data.checkout_session_id || data.session_id || data.id || ''
      ).trim();

      let entry: LedgerEntry | undefined;
      if (candidateReference && REFERENCE_PATTERN.test(candidateReference)) {
        entry = ledger.get(candidateReference);
      }
      if (!entry && candidateSessionId) {
        entry = findEntryBySessionId(candidateSessionId);
      }

      if (!entry) {
        // Acknowledge unknown signed events to prevent infinite retries
        res.status(200).json({ received: true, matched: false });
        return;
      }

      const entryOffer = getOfferByAmount(entry.amount);
      let amountOk = Boolean(entryOffer) && isMatchingExpectedAmount(data, entryOffer?.amount);
      if (
        amountOk &&
        entryOffer &&
        metadata.tours !== undefined &&
        metadata.tours !== null &&
        String(metadata.tours).trim() !== ''
      ) {
        const metaTours = Number(metadata.tours);
        if (!Number.isFinite(metaTours) || metaTours !== entryOffer.tours) {
          amountOk = false;
        }
      }

      let normalizedStatus = normalizeSasPayStatus(data.status, eventHeader || payload.event);

      if (!amountOk && normalizedStatus === 'SUCCESS') {
        console.warn(`SasPay webhook amount/currency mismatch for reference ${entry.reference}`);
        res.status(200).json({ received: true, matched: true, ignored: 'amount_mismatch' });
        return;
      }

      // Double-check live status from SasPay API when possible before crediting
      if (normalizedStatus === 'SUCCESS' && getSasPayApiKey()) {
        const verified = await fetchSasPaySessionStatus(entry.sessionId, entryOffer?.amount);
        if (!verified.amountOk) {
          console.warn(`SasPay API amount/currency mismatch for reference ${entry.reference}`);
          res.status(200).json({ received: true, matched: true, ignored: 'api_amount_mismatch' });
          return;
        }
        if (verified.status === 'FAILED') {
          normalizedStatus = 'FAILED';
        }
      }

      updateLedgerStatus(entry, normalizedStatus, {
        webhookEvent: eventHeader || String(payload.event || ''),
        webhookReceivedAt: new Date().toISOString(),
      });

      res.status(200).json({
        received: true,
        matched: true,
        ...(entryOffer
          ? {
              packId: entryOffer.packId,
              amount: entryOffer.amount,
              tours: entryOffer.tours,
            }
          : {}),
      });
    }
  );

  // 2. JSON parser for all other API routes
  app.use(express.json({ limit: '64kb' }));

  // Public health endpoint (no secrets)
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // Non-secret payment configuration for authenticated UI (e.g. admin webhook URL copy)
  app.get('/api/payments/config', requireFirebaseUser, (req: AuthenticatedRequest, res: Response) => {
    const appUrl = resolveAppUrl(req);
    const publicWebhookBaseUrl = appUrl.replace('://ais-dev-', '://ais-pre-');
    res.json({
      webhookUrl: `${publicWebhookBaseUrl}/api/webhooks/saspay`,
      configured: Boolean(getSasPayApiKey()),
      webhookSecretConfigured: Boolean(getSasPayWebhookSecret()),
    });
  });

  // Create SasPay checkout session (200 XAF) and persist PENDING transaction
  app.post(
    '/api/payments/create-session',
    requireFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const uid = req.firebaseUser?.uid;
      if (!uid) {
        res.status(401).json({ error: 'Authentification requise.' });
        return;
      }

      const motifRaw = req.body?.motif;
      if (motifRaw !== 'achat_tour' && motifRaw !== 'remboursement') {
        res.status(400).json({ error: 'Motif de paiement invalide.' });
        return;
      }
      const motif: PaymentMotif = motifRaw;

      const offer = resolvePaymentOffer(req.body?.packId);
      if (!offer) {
        res.status(400).json({ error: 'Offre de paiement invalide.' });
        return;
      }

      const apiKey = getSasPayApiKey();
      if (!apiKey) {
        res.status(503).json({
          error: 'Le paiement SasPay n’est pas encore configuré (clé SASPAY_API_KEY manquante).',
        });
        return;
      }

      const reference = `SF-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const appUrl = resolveAppUrl(req);
      const returnUrl = `${appUrl}/?payment_ref=${encodeURIComponent(reference)}`;
      const baseUrl = getSasPayBaseUrl();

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
        description,
        return_url: returnUrl,
        metadata: {
          reference,
          uid,
          motif,
          packId: offer.packId,
          tours: String(offer.tours),
          expectedAmount: String(offer.amount),
        },
      };

      if (req.firebaseUser?.email) {
        sasPayPayload.customer_email = req.firebaseUser.email;
      }
      if (req.firebaseUser?.name) {
        sasPayPayload.customer_name = req.firebaseUser.name;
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
          console.error(
            `SasPay checkout creation failed (HTTP ${response.status}) at ${baseUrl}: ${safeDetail}`
          );
          res.status(502).json({
            error: `Impossible de créer la session SasPay (HTTP ${response.status}) : ${safeDetail}`,
          });
          return;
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
          res.status(502).json({ error: 'Lien de paiement SasPay invalide.' });
          return;
        }

        if (!sessionId || parsedCheckoutUrl.protocol !== 'https:') {
          res.status(502).json({ error: 'Réponse de session SasPay incomplète.' });
          return;
        }

        const now = new Date().toISOString();
        const entry: LedgerEntry = {
          reference,
          sessionId,
          uid,
          motif,
          packId: offer.packId,
          tours: offer.tours,
          amount: offer.amount,
          currency: PAYMENT_CURRENCY,
          status: 'PENDING',
          claimed: false,
          createdAt: now,
          updatedAt: now,
        };
        ledger.set(reference, entry);
        saveLedger();

        res.status(201).json({
          reference,
          sessionId,
          checkoutUrl: parsedCheckoutUrl.toString(),
          motif,
          packId: offer.packId,
          tours: offer.tours,
          amount: offer.amount,
          currency: PAYMENT_CURRENCY,
          status: 'PENDING',
        });
      } catch (error) {
        const safeErr = sanitizeExternalErrorText(
          error instanceof Error ? error.message : String(error)
        );
        console.error(`SasPay session request error: ${safeErr}`);
        res.status(502).json({
          error: `Erreur de connexion avec SasPay : ${safeErr}`,
        });
      }
    }
  );

  // Check payment status by reference (webhook-first, then SasPay API status check)
  app.get(
    '/api/payments/status/:reference',
    requireFirebaseUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const uid = req.firebaseUser?.uid;
      const reference = String(req.params.reference || '').trim();

      if (!REFERENCE_PATTERN.test(reference)) {
        res.status(400).json({ error: 'Référence de paiement invalide.' });
        return;
      }

      const entry = ledger.get(reference);
      if (!entry) {
        res.status(404).json({ error: 'Transaction introuvable.' });
        return;
      }

      if (entry.uid !== uid) {
        res.status(403).json({ error: 'Accès refusé à cette transaction.' });
        return;
      }

      const entryOffer = getOfferByAmount(entry.amount) ?? PAYMENT_OFFERS.single;
      if (entry.status === 'PENDING' && getSasPayApiKey()) {
        const verified = await fetchSasPaySessionStatus(entry.sessionId, entryOffer.amount);
        if (!verified.amountOk && verified.status === 'SUCCESS') {
          console.warn(`SasPay status amount/currency mismatch for reference ${entry.reference}`);
        } else if (verified.status !== 'PENDING') {
          updateLedgerStatus(entry, verified.status);
        }
      }

      res.json({
        reference: entry.reference,
        sessionId: entry.sessionId,
        motif: entry.motif,
        packId: entryOffer.packId,
        tours: entryOffer.tours,
        amount: entryOffer.amount,
        currency: entry.currency,
        status: entry.status,
        claimed: entry.claimed,
      });
    }
  );

  // Mark a confirmed SUCCESS payment as claimed (server-side single-credit guard)
  app.post(
    '/api/payments/mark-claimed/:reference',
    requireFirebaseUser,
    (req: AuthenticatedRequest, res: Response) => {
      const uid = req.firebaseUser?.uid;
      const reference = String(req.params.reference || '').trim();

      if (!REFERENCE_PATTERN.test(reference)) {
        res.status(400).json({ error: 'Référence de paiement invalide.' });
        return;
      }

      const entry = ledger.get(reference);
      if (!entry) {
        res.status(404).json({ error: 'Transaction introuvable.' });
        return;
      }

      if (entry.uid !== uid) {
        res.status(403).json({ error: 'Accès refusé à cette transaction.' });
        return;
      }

      if (entry.status !== 'SUCCESS') {
        res.status(409).json({ error: 'Paiement non confirmé.' });
        return;
      }

      if (entry.claimed) {
        res.json({
          reference: entry.reference,
          status: entry.status,
          claimed: true,
          alreadyClaimed: true,
        });
        return;
      }

      entry.claimed = true;
      entry.updatedAt = new Date().toISOString();
      ledger.set(entry.reference, entry);
      saveLedger();

      res.json({
        reference: entry.reference,
        status: entry.status,
        claimed: true,
        alreadyClaimed: false,
      });
    }
  );

  // Admin endpoints (shared with Cloudflare Worker, strictly verified via env.ADMIN_EMAIL)
  const buildWorkerEnv = (): CloudflareEnv => ({
    ASSETS: { fetch: async () => new Response('Not found', { status: 404 }) },
    SASPAY_API_KEY: process.env.SASPAY_API_KEY,
    SASPAY_WEBHOOK_SECRET: process.env.SASPAY_WEBHOOK_SECRET,
    SASPAY_BASE_URL: process.env.SASPAY_BASE_URL,
    FIREBASE_PROJECT_ID: firebaseConfig.projectId,
    APP_URL: process.env.APP_URL,
    ADMIN_EMAIL: process.env.ADMIN_EMAIL,
  });

  const toWebRequest = (req: Request): globalThis.Request => {
    const url = `http://localhost:${PORT}${req.originalUrl || req.url}`;
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === 'string') {
        headers.set(key, value);
      } else if (Array.isArray(value)) {
        headers.set(key, value.join(', '));
      }
    }
    const method = req.method.toUpperCase();
    const hasBody = method !== 'GET' && method !== 'HEAD';
    return new globalThis.Request(url, {
      method,
      headers,
      body: hasBody ? JSON.stringify(req.body ?? {}) : undefined,
    });
  };

  const sendWebResponse = async (webRes: globalThis.Response, res: Response): Promise<void> => {
    const text = await webRes.text();
    const contentType = webRes.headers.get('content-type') || 'application/json; charset=utf-8';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-store');
    res.status(webRes.status).send(text);
  };

  app.get('/api/admin/access', async (req: Request, res: Response) => {
    const webRes = await handleAdminAccessGet(toWebRequest(req), buildWorkerEnv());
    await sendWebResponse(webRes, res);
  });

  app.get('/api/admin/overview', async (req: Request, res: Response) => {
    const webRes = await handleAdminOverviewGet(toWebRequest(req), buildWorkerEnv());
    await sendWebResponse(webRes, res);
  });

  app.post('/api/admin/action', async (req: Request, res: Response) => {
    const webRes = await handleAdminActionPost(toWebRequest(req), buildWorkerEnv());
    await sendWebResponse(webRes, res);
  });

  // Return JSON 404 for unknown API routes
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Endpoint introuvable.' });
  });

  // 3. Vite dev middleware or production static build
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { dotfiles: 'ignore' }));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Spin Fils server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
