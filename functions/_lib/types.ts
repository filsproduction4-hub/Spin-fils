export type PaymentMotif = 'achat_tour' | 'remboursement';
export type PaymentStatus = 'PENDING' | 'SUCCESS' | 'FAILED';

export interface LedgerEntry {
  reference: string;
  sessionId: string;
  uid: string;
  motif: PaymentMotif;
  amount: number;
  currency: 'XAF';
  status: PaymentStatus;
  claimed: boolean;
  createdAt: string;
  updatedAt: string;
  webhookReceivedAt?: string | null;
  webhookEvent?: string | null;
}

export interface VerifiedFirebaseUser {
  uid: string;
  email?: string;
  name?: string;
  emailVerified?: boolean;
  phoneNumber?: string;
}

export interface D1Meta {
  changes?: number;
}

export interface D1Result<T = unknown> {
  success: boolean;
  results: T[];
  meta?: D1Meta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(colName?: string): Promise<T | null>;
  all<T = unknown>(): Promise<D1Result<T>>;
  run<T = unknown>(): Promise<D1Result<T>>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

export interface FetcherBinding {
  fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

export interface CloudflareEnv {
  ASSETS: FetcherBinding;
  DB?: D1Database;
  SASPAY_API_KEY?: string;
  SASPAY_WEBHOOK_SECRET?: string;
  SASPAY_BASE_URL?: string;
  FIREBASE_PROJECT_ID?: string;
  APP_URL?: string;
}

export interface CfEventContext<Params extends Record<string, string | string[]> = Record<string, string>> {
  request: Request;
  env: CloudflareEnv;
  params: Params;
}
