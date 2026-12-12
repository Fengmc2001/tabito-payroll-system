import { ApiError, errorResponse, json, requireSession, setSalaryDeduction } from '../../../../lib/server/payroll-store';

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireSession(request);
    const { id } = await context.params;
    const input = await request.json().catch(() => { throw new ApiError(400, '控除数据格式无效。'); });
    return json({ record: await setSalaryDeduction(actor, id, input) });
  } catch (error) {
    return errorResponse(error);
  }
}
