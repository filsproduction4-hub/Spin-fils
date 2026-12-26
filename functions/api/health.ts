import { jsonResponse } from '../_lib/saspay';

export async function onRequestGet(): Promise<Response> {
  return jsonResponse({
    ok: true,
    runtime: 'cloudflare-workers',
  });
}
