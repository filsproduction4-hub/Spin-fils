import { verifyFirebaseRequestUser } from '../../_lib/firebaseAuth';
import {
  getSasPayApiKey,
  getSasPayWebhookSecret,
  jsonResponse,
  resolveAppUrl,
} from '../../_lib/saspay';
import { CfEventContext } from '../../_lib/types';

export async function onRequestGet(context: CfEventContext): Promise<Response> {
  const { user, error } = await verifyFirebaseRequestUser(context.request, context.env);
  if (!user) {
    return jsonResponse({ error: error || 'Authentification requise.' }, 401);
  }

  const appUrl = resolveAppUrl(context.request, context.env);
  return jsonResponse({
    webhookUrl: `${appUrl}/api/webhooks/saspay`,
    configured: Boolean(getSasPayApiKey(context.env)),
    webhookSecretConfigured: Boolean(getSasPayWebhookSecret(context.env)),
    databaseConfigured: Boolean(context.env.DB),
  });
}
