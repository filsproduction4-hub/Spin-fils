/**
 * Firestore Security Rules Test Specification (Dirty Dozen)
 * Run with @firebase/rules-unit-testing against the Firestore emulator.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: {
    uid: string;
    email_verified?: boolean;
    phone_number?: string;
  } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const dirtyDozenPayloads: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Read on /users/{uid}',
    operation: 'get',
    path: '/users/user_abc',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Cross-User Wallet Read (PII Leak)',
    operation: 'get',
    path: '/users/user_victim',
    auth: { uid: 'user_attacker', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Collection Scrape (list /users)',
    operation: 'list',
    path: '/users',
    auth: { uid: 'user_attacker', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Extra Demo Spins Injection on Create (toursDisponibles = 4)',
    operation: 'create',
    path: '/users/user_attacker',
    auth: { uid: 'user_attacker', email_verified: true },
    payload: {
      uid: 'user_attacker',
      displayName: 'Attacker',
      authProvider: 'google',
      argentGagne: 0,
      pointsFils: 0,
      toursDisponibles: 4,
      demoSpinsGranted: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Free Money Injection on Create (argentGagne = 50000)',
    operation: 'create',
    path: '/users/user_attacker',
    auth: { uid: 'user_attacker', email_verified: true },
    payload: {
      uid: 'user_attacker',
      displayName: 'Attacker',
      authProvider: 'google',
      argentGagne: 50000,
      pointsFils: 0,
      toursDisponibles: 2,
      demoSpinsGranted: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Points Injection on Create (pointsFils = 999)',
    operation: 'create',
    path: '/users/user_attacker',
    auth: { uid: 'user_attacker', email_verified: true },
    payload: {
      uid: 'user_attacker',
      displayName: 'Attacker',
      authProvider: 'google',
      argentGagne: 0,
      pointsFils: 999,
      toursDisponibles: 2,
      demoSpinsGranted: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Shadow Field Injection on Create (isAdmin: true)',
    operation: 'create',
    path: '/users/user_attacker',
    auth: { uid: 'user_attacker', email_verified: true },
    payload: {
      uid: 'user_attacker',
      displayName: 'Attacker',
      authProvider: 'google',
      argentGagne: 0,
      pointsFils: 0,
      toursDisponibles: 2,
      demoSpinsGranted: true,
      isAdmin: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Spoofed UID on Create',
    operation: 'create',
    path: '/users/user_attacker',
    auth: { uid: 'user_attacker', email_verified: true },
    payload: {
      uid: 'user_victim',
      displayName: 'Attacker',
      authProvider: 'google',
      argentGagne: 0,
      pointsFils: 0,
      toursDisponibles: 2,
      demoSpinsGranted: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Unverified Email Spoof',
    operation: 'create',
    path: '/users/user_unverified',
    auth: { uid: 'user_unverified', email_verified: false },
    payload: {
      uid: 'user_unverified',
      displayName: 'Spoof',
      authProvider: 'google',
      argentGagne: 0,
      pointsFils: 0,
      toursDisponibles: 2,
      demoSpinsGranted: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Re-Grant Demo Spins on Update',
    operation: 'update',
    path: '/users/user_attacker',
    auth: { uid: 'user_attacker', email_verified: true },
    payload: {
      toursDisponibles: 4,
      demoSpinsGranted: false,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Client Timestamp Forgery on Create',
    operation: 'create',
    path: '/users/user_attacker',
    auth: { uid: 'user_attacker', email_verified: true },
    payload: {
      uid: 'user_attacker',
      displayName: 'Attacker',
      authProvider: 'google',
      argentGagne: 0,
      pointsFils: 0,
      toursDisponibles: 2,
      demoSpinsGranted: true,
      createdAt: '2020-01-01T00:00:00Z',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Phone Account Hijack / Overwrite',
    operation: 'update',
    path: '/phoneAccounts/p_2250701020304',
    auth: { uid: 'user_attacker', phone_number: '+2250701020304' },
    payload: {
      uid: 'user_attacker',
      phoneNumber: '+2250701020304',
    },
    expected: 'PERMISSION_DENIED',
  },
];
