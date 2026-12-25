-- Cloudflare D1 schema for Spin Fils SasPay payment ledger (binding name: DB)
-- Execute once in Cloudflare Dashboard -> Storage & Databases -> D1 -> Console
-- or via: npx wrangler d1 execute spin-fils-db --remote --file=./schema.sql

CREATE TABLE IF NOT EXISTS payments_ledger (
  reference TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE,
  uid TEXT NOT NULL,
  motif TEXT NOT NULL CHECK (motif IN ('achat_tour', 'remboursement')),
  amount INTEGER NOT NULL CHECK (amount = 200),
  currency TEXT NOT NULL CHECK (currency = 'XAF'),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SUCCESS', 'FAILED')),
  claimed INTEGER NOT NULL DEFAULT 0 CHECK (claimed IN (0, 1)),
  webhook_event TEXT,
  webhook_received_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payments_ledger_uid
  ON payments_ledger (uid);

CREATE INDEX IF NOT EXISTS idx_payments_ledger_status
  ON payments_ledger (status);
