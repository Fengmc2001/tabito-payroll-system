import { ApiError, claimPayrollMonthHint, errorResponse, json, requireSession } from '../../../lib/server/payroll-store';

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => { throw new ApiError(400, '月份提示请求格式无效。'); });
    if (!body || typeof body !== 'object' || !('userId' in body) || typeof body.userId !== 'string'
      || !body.userId.trim() || !('month' in body)) {
      throw new ApiError(400, '请提供本人账号和申报月份。');
    }
    const actor = await requireSession(request, body.userId);
    return json(await claimPayrollMonthHint(actor, body.month));
  } catch (error) {
    return errorResponse(error);
  }
}
