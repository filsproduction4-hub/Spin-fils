export type AuthProviderType = 'google' | 'phone';
export type SpinMode = 'demo' | 'paid_test' | 'paid';
export type PaymentMotif = 'achat_tour' | 'remboursement';
export type PaymentPackId = 'single' | 'pack2';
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
  blocked?: boolean;
  blockedReason?: string;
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
  packId?: PaymentPackId;
  tours?: number;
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

export type WithdrawalOperator = 'Airtel' | 'MTN';
export type WithdrawalStatus = 'PENDING' | 'APPROVED' | 'PAID' | 'REJECTED';

export interface WithdrawalRequest {
  id: string;
  userId: string;
  userName: string;
  userEmail?: string;
  amount: number;
  operator: WithdrawalOperator;
  phoneNumber: string;
  status: WithdrawalStatus;
  message?: string;
  rejectionReason?: string;
  processedBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AdminLogEntry {
  id: string;
  adminUid: string;
  adminEmail: string;
  action: string;
  targetUid: string;
  targetName: string;
  details: string;
  motif: string;
  createdAt?: unknown;
}

export interface AdminPaymentItem extends PaymentRecord {
  userName: string;
  userEmail: string;
}

export interface AdminKpis {
  totalPlayers: number;
  todayPaymentsCount: number;
  todayPaymentsAmount: number;
  totalCollectedAmount: number;
  spinsSold: number;
  spinsPlayed: number;
  totalPlayerFcfaBalance: number;
  totalPointsFils: number;
  pendingWithdrawalsCount: number;
  pendingWithdrawalsAmount: number;
  approvedWithdrawalsCount: number;
  approvedWithdrawalsAmount: number;
}

export interface AdminOverviewResponse {
  kpis: AdminKpis;
  users: UserWallet[];
  payments: AdminPaymentItem[];
  history: SpinHistoryEntry[];
  withdrawals: WithdrawalRequest[];
  adminLogs: AdminLogEntry[];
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
  MOMO_PHONE_PATTERN: /^[+0-9][0-9\s-]{5,22}$/,
  PHONE_MAX_LENGTH: 20,
  EMAIL_MAX_LENGTH: 150,
  RESULT_LABEL_MAX_LENGTH: 40,
  CREDIT_SUMMARY_MAX_LENGTH: 40,
  MIN_WITHDRAWAL_FCFA: 2000,
  MOTIF_MAX_LENGTH: 300,
} as const;
