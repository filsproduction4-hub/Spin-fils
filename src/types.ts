export type AuthProviderType = 'google' | 'phone';
export type SpinMode = 'demo' | 'paid_test' | 'paid';
export type PaymentMotif = 'achat_tour' | 'remboursement';
export type PaymentStatus = 'PENDING' | 'SUCCESS' | 'FAILED';

export interface UserWallet {
  uid: string;
  displayName: string;
  authProvider: AuthProviderType;
  phoneNumber?: string;
  email?: string;
  argentGagne: number;
  pointsFils: number;
  toursDisponibles: number;
  demoSpinsGranted: boolean;
  hasPaidMode?: boolean;
  lastPaymentRef?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PaymentRecord {
  reference: string;
  userId: string;
  sessionId: string;
  amount: number;
  currency: 'XAF';
  motif: PaymentMotif;
  status: PaymentStatus;
  credited: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SpinHistoryEntry {
  id: string;
  userId: string;
  mode: SpinMode;
  resultLabel: string;
  creditSummary: string;
  createdAt: unknown;
}

export const BLUEPRINT_CONSTRAINTS = {
  UID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  UID_MAX_LENGTH: 128,
  REFERENCE_PATTERN: /^[a-zA-Z0-9_-]{1,64}$/,
  REFERENCE_MAX_LENGTH: 64,
  SESSION_ID_MAX_LENGTH: 128,
  DISPLAY_NAME_MIN_LENGTH: 1,
  DISPLAY_NAME_MAX_LENGTH: 80,
  PHONE_PATTERN: /^\+[1-9][0-9]{5,18}$/,
  PHONE_MAX_LENGTH: 20,
  EMAIL_MAX_LENGTH: 150,
  RESULT_LABEL_MAX_LENGTH: 40,
  CREDIT_SUMMARY_MAX_LENGTH: 40,
} as const;
