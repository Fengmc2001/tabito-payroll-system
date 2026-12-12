import { deletePlatformTeacherMapping, errorResponse, json, requireSession, savePlatformTeacherMapping } from '../../../../lib/server/payroll-store';

export async function POST(request: Request) {
  try {
    const actor = await requireSession(request);
    const body = await request.json() as Parameters<typeof savePlatformTeacherMapping>[1];
    return json({ mapping: await savePlatformTeacherMapping(actor, body) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const actor = await requireSession(request);
    const userId = new URL(request.url).searchParams.get('userId') ?? '';
    return json(await deletePlatformTeacherMapping(actor, userId));
  } catch (error) {
    return errorResponse(error);
  }
}
