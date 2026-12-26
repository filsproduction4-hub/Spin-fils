export type PaymentMotif = 'achat_tour' | 'remboursement';
export type PaymentPackId = 'single' | 'pack2';
export type PaymentStatus = 'PENDING' | 'SUCCESS' | 'FAILED';

export interface VerifiedFirebaseUser {
  uid: string;
  email?: string;
  name?: string;
  emailVerified?: boolean;
  phoneNumber?: string;
}

export interface FetcherBinding {
  fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

export interface CloudflareEnv {
  ASSETS: FetcherBinding;
  SASPAY_API_KEY?: string;
  SASPAY_WEBHOOK_SECRET?: string;
  SASPAY_BASE_URL?: string;
  FIREBASE_PROJECT_ID?: string;
  APP_URL?: string;
  ADMIN_EMAIL?: string;
}

export interface CfEventContext<Params extends Record<string, string | string[]> = Record<string, string>> {
  request: Request;
  env: CloudflareEnv;
  params: Params;
}
