import { handleAdminActionPost } from '../../_lib/adminApi';
import { CfEventContext } from '../../_lib/types';

export async function onRequestPost(context: CfEventContext): Promise<Response> {
  return handleAdminActionPost(context.request, context.env);
}
