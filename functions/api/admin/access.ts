import { handleAdminAccessGet } from '../../_lib/adminApi';
import { CfEventContext } from '../../_lib/types';

export async function onRequestGet(context: CfEventContext): Promise<Response> {
  return handleAdminAccessGet(context.request, context.env);
}
