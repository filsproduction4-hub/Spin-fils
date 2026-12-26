import { handleAdminOverviewGet } from '../../_lib/adminApi';
import { CfEventContext } from '../../_lib/types';

export async function onRequestGet(context: CfEventContext): Promise<Response> {
  return handleAdminOverviewGet(context.request, context.env);
}
