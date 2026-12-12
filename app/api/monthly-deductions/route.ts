import { ApiError, errorResponse, json, requireSession, setMonthlyDeduction } from '../../lib/server/payroll-store';

export async function PATCH(request: Request) {
  try {
    const actor = await requireSession(request);
    const input = await request.json().catch(() => { throw new ApiError(400, '控除数据格式无效。'); });
    return json({ deduction: await setMonthlyDeduction(actor, input) });
  } catch (error) {
    return errorResponse(error);
  }
}
