import { CloudflareEnv, D1Database, LedgerEntry, PaymentMotif, PaymentStatus } from './types';

interface PaymentRow {
  reference: string;
  session_id: string;
  uid: string;
  motif: string;
  amount: number;
  currency: string;
  status: string;
  claimed: number;
  created_at: string;
  updated_at: string;
  webhook_received_at: string | null;
  webhook_event: string | null;
}

function rowToEntry(row: PaymentRow): LedgerEntry {
  return {
    reference: row.reference,
    sessionId: row.session_id,
    uid: row.uid,
    motif: row.motif === 'remboursement' ? 'remboursement' : 'achat_tour',
    amount: Number(row.amount),
    currency: 'XAF',
    status:
      row.status === 'SUCCESS'
        ? 'SUCCESS'
        : row.status === 'FAILED'
          ? 'FAILED'
          : 'PENDING',
    claimed: Number(row.claimed) === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    webhookReceivedAt: row.webhook_received_at,
    webhookEvent: row.webhook_event,
  };
}

export function requireDatabase(env: CloudflareEnv): D1Database | null {
  return env.DB ?? null;
}

export async function createLedgerEntry(
  db: D1Database,
  entry: {
    reference: string;
    sessionId: string;
    uid: string;
    motif: PaymentMotif;
    amount: number;
    currency: 'XAF';
  }
): Promise<LedgerEntry> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO payments_ledger
        (reference, session_id, uid, motif, amount, currency, status, claimed, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING', 0, ?, ?)`
    )
    .bind(
      entry.reference,
      entry.sessionId,
      entry.uid,
      entry.motif,
      entry.amount,
      entry.currency,
      now,
      now
    )
    .run();

  return {
    reference: entry.reference,
    sessionId: entry.sessionId,
    uid: entry.uid,
    motif: entry.motif,
    amount: entry.amount,
    currency: entry.currency,
    status: 'PENDING',
    claimed: false,
    createdAt: now,
    updatedAt: now,
  };
}

export async function getLedgerEntry(
  db: D1Database,
  reference: string
): Promise<LedgerEntry | null> {
  const row = await db
    .prepare('SELECT * FROM payments_ledger WHERE reference = ? LIMIT 1')
    .bind(reference)
    .first<PaymentRow>();
  return row ? rowToEntry(row) : null;
}

export async function findLedgerEntryBySessionId(
  db: D1Database,
  sessionId: string
): Promise<LedgerEntry | null> {
  const row = await db
    .prepare('SELECT * FROM payments_ledger WHERE session_id = ? LIMIT 1')
    .bind(sessionId)
    .first<PaymentRow>();
  return row ? rowToEntry(row) : null;
}

export async function updateLedgerStatus(
  db: D1Database,
  entry: LedgerEntry,
  nextStatus: PaymentStatus,
  meta?: { webhookEvent?: string; webhookReceivedAt?: string }
): Promise<LedgerEntry> {
  const now = new Date().toISOString();
  // Never downgrade an already confirmed SUCCESS payment
  const finalStatus = entry.status === 'SUCCESS' ? 'SUCCESS' : nextStatus;

  await db
    .prepare(
      `UPDATE payments_ledger
       SET status = CASE WHEN status = 'SUCCESS' THEN 'SUCCESS' ELSE ? END,
           webhook_event = COALESCE(?, webhook_event),
           webhook_received_at = COALESCE(?, webhook_received_at),
           updated_at = ?
       WHERE reference = ?`
    )
    .bind(
      finalStatus,
      meta?.webhookEvent ?? null,
      meta?.webhookReceivedAt ?? null,
      now,
      entry.reference
    )
    .run();

  return {
    ...entry,
    status: finalStatus,
    webhookEvent: meta?.webhookEvent ?? entry.webhookEvent ?? null,
    webhookReceivedAt: meta?.webhookReceivedAt ?? entry.webhookReceivedAt ?? null,
    updatedAt: now,
  };
}

export async function markLedgerClaimedAtomic(
  db: D1Database,
  reference: string
): Promise<{ alreadyClaimed: boolean }> {
  const now = new Date().toISOString();
  const result = await db
    .prepare(
      `UPDATE payments_ledger
       SET claimed = 1, updated_at = ?
       WHERE reference = ? AND status = 'SUCCESS' AND claimed = 0`
    )
    .bind(now, reference)
    .run();

  const changed = result.meta?.changes ?? 0;
  return { alreadyClaimed: changed === 0 };
}
