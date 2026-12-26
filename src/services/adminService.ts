import { auth } from '../firebase';
import { AdminOverviewResponse } from '../types';

async function getAdminAuthHeaders(): Promise<Record<string, string>> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error("Connecte-toi d'abord avec le compte administrateur.");
  }
  const token = await currentUser.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

export async function checkAdminAccess(): Promise<{ ok: boolean; email?: string; error?: string }> {
  try {
    const headers = await getAdminAuthHeaders();
    const response = await fetch('/api/admin/access', {
      method: 'GET',
      headers,
      cache: 'no-store',
    });
    const body = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      email?: string;
      error?: string;
    };
    if (!response.ok) {
      return { ok: false, error: body.error || 'Accès refusé.' };
    }
    return { ok: true, email: body.email };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Vérification impossible.',
    };
  }
}

export async function fetchAdminOverview(): Promise<AdminOverviewResponse> {
  const headers = await getAdminAuthHeaders();
  const response = await fetch('/api/admin/overview', {
    method: 'GET',
    headers,
    cache: 'no-store',
  });
  const body = (await response.json().catch(() => ({}))) as AdminOverviewResponse & {
    error?: string;
  };
  if (!response.ok) {
    throw new Error(body.error || 'Impossible de charger les données administrateur.');
  }
  return body;
}

export type AdminActionPayload =
  | {
      action: 'adjust_balance';
      targetUid: string;
      field: 'toursDisponibles' | 'argentGagne' | 'pointsFils';
      delta: number;
      motif: string;
    }
  | {
      action: 'toggle_block';
      targetUid: string;
      blocked: boolean;
      motif: string;
    }
  | {
      action: 'credit_payment';
      targetUid: string;
      reference: string;
      motif?: string;
    }
  | {
      action: 'approve_withdrawal';
      withdrawalId: string;
    }
  | {
      action: 'mark_withdrawal_paid';
      withdrawalId: string;
    }
  | {
      action: 'reject_withdrawal';
      withdrawalId: string;
      motif: string;
    };

export async function executeAdminAction(
  payload: AdminActionPayload
): Promise<{ ok: boolean; message?: string; error?: string }> {
  const headers = await getAdminAuthHeaders();
  const response = await fetch('/api/admin/action', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    cache: 'no-store',
  });
  const body = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    message?: string;
    error?: string;
  };
  if (!response.ok) {
    throw new Error(body.error || 'Action refusée par le serveur.');
  }
  return { ok: true, message: body.message };
}
