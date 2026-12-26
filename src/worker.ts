import { onRequestGet as onHealthGet } from '../functions/api/health';
import { onRequestGet as onAdminAccessGet } from '../functions/api/admin/access';
import { onRequestPost as onAdminActionPost } from '../functions/api/admin/action';
import { onRequestGet as onAdminOverviewGet } from '../functions/api/admin/overview';
import { onRequestGet as onConfigGet } from '../functions/api/payments/config';
import { onRequestPost as onCreateSessionPost } from '../functions/api/payments/create-session';
import { onRequestPost as onMarkClaimedPost } from '../functions/api/payments/mark-claimed/[reference]';
import { onRequestGet as onStatusGet } from '../functions/api/payments/status/[reference]';
import {
  onRequestGet as onWebhookGet,
  onRequestHead as onWebhookHead,
  onRequestOptions as onWebhookOptions,
  onRequestPost as onWebhookPost,
} from '../functions/api/webhooks/saspay';
import { jsonResponse } from '../functions/_lib/saspay';
import { CfEventContext, CloudflareEnv } from '../functions/_lib/types';

function makeContext<Params extends Record<string, string | string[]> = Record<string, string>>(
  request: Request,
  env: CloudflareEnv,
  params: Params
): CfEventContext<Params> {
  return { request, env, params };
}

function methodNotAllowed(allowed: string[]): Response {
  return jsonResponse({ error: 'Méthode non autorisée.' }, 405, {
    Allow: allowed.join(', '),
  });
}

function decodePathParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function handleApiRequest(request: Request, env: CloudflareEnv, pathname: string): Promise<Response> {
  const method = request.method.toUpperCase();
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;

  // Health check
  if (normalizedPath === '/api/health') {
    if (method === 'GET') {
      return onHealthGet();
    }
    return methodNotAllowed(['GET']);
  }

  // Public SasPay webhook endpoint (GET/HEAD/OPTIONS/POST ping -> 200, real events -> HMAC verified)
  if (normalizedPath === '/api/webhooks/saspay') {
    if (method === 'GET') {
      return onWebhookGet();
    }
    if (method === 'HEAD') {
      return onWebhookHead();
    }
    if (method === 'OPTIONS') {
      return onWebhookOptions();
    }
    if (method === 'POST') {
      return onWebhookPost(makeContext(request, env, {}));
    }
    return methodNotAllowed(['GET', 'HEAD', 'OPTIONS', 'POST']);
  }

  // Payment configuration (authenticated)
  if (normalizedPath === '/api/payments/config') {
    if (method === 'GET') {
      return onConfigGet(makeContext(request, env, {}));
    }
    return methodNotAllowed(['GET']);
  }

  // Create SasPay checkout session (authenticated)
  if (normalizedPath === '/api/payments/create-session') {
    if (method === 'POST') {
      return onCreateSessionPost(makeContext(request, env, {}));
    }
    return methodNotAllowed(['POST']);
  }

  // Check payment status by reference (authenticated)
  const statusMatch = normalizedPath.match(/^\/api\/payments\/status\/([^/]+)$/);
  if (statusMatch) {
    if (method === 'GET') {
      return onStatusGet(
        makeContext(request, env, { reference: decodePathParam(statusMatch[1]) })
      );
    }
    return methodNotAllowed(['GET']);
  }

  // Atomically mark verified payment as claimed (authenticated)
  const claimedMatch = normalizedPath.match(/^\/api\/payments\/mark-claimed\/([^/]+)$/);
  if (claimedMatch) {
    if (method === 'POST') {
      return onMarkClaimedPost(
        makeContext(request, env, { reference: decodePathParam(claimedMatch[1]) })
      );
    }
    return methodNotAllowed(['POST']);
  }

  // Admin verification & management (server-side ADMIN_EMAIL verified on every request)
  if (normalizedPath === '/api/admin/access') {
    if (method === 'GET') {
      return onAdminAccessGet(makeContext(request, env, {}));
    }
    return methodNotAllowed(['GET']);
  }

  if (normalizedPath === '/api/admin/overview') {
    if (method === 'GET') {
      return onAdminOverviewGet(makeContext(request, env, {}));
    }
    return methodNotAllowed(['GET']);
  }

  if (normalizedPath === '/api/admin/action') {
    if (method === 'POST') {
      return onAdminActionPost(makeContext(request, env, {}));
    }
    return methodNotAllowed(['POST']);
  }

  return jsonResponse({ error: 'Endpoint introuvable.' }, 404);
}

export default {
  async fetch(request: Request, env: CloudflareEnv): Promise<Response> {
    const url = new URL(request.url);

    // Intercept strictly /api/* routes for SasPay & backend handlers
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return handleApiRequest(request, env, url.pathname);
    }

    // Serve static app and SPA routes via Cloudflare Workers Static Assets
    return env.ASSETS.fetch(request);
  },
};
