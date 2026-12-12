import {
  errorResponse,
  json,
  listMonthlyDeductions,
  listProxySalaryRecords,
  requireSession,
  saveProxySalaryRecord,
} from '../../../../lib/server/payroll-store';
import { SalaryRecord } from '../../../../lib/payroll';

export async function GET(request: Request) {
  try {
    const actor = await requireSession(request);
    const params = new URL(request.url).searchParams;
    const userId = params.get('userId') ?? '';
    const month = params.get('month') ?? '';
    const records = await listProxySalaryRecords(actor, userId, month);
    const [deduction] = await listMonthlyDeductions(actor, userId, month);
    return json({ records, deduction: deduction ?? null });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireSession(request);
    const body = await request.json() as { targetUserId?: string; record?: SalaryRecord; submit?: boolean };
    if (!body.record) return json({ error: '缺少工资记录。' }, { status: 400 });
    return json({
      record: await saveProxySalaryRecord(actor, body.targetUserId ?? '', body.record, Boolean(body.submit)),
    }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
