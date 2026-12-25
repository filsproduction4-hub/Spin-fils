import { jsonResponse } from '../_lib/saspay';
import { CfEventContext } from '../_lib/types';

export async function onRequestGet(context: CfEventContext): Promise<Response> {
  return jsonResponse({
    ok: true,
    runtime: 'cloudflare-pages',
    databaseConfigured: Boolean(context.env.DB),
  });
}
