import { handlePlatformLogin, platformLoginMethodNotAllowed } from '../../../lib/server/platform-login';

// 从旅人平台一键进入: the platform page posts a one-time ticket here as a top-level form (same origin). POST only.
export async function POST(request: Request) {
  return handlePlatformLogin(request);
}

export const GET = platformLoginMethodNotAllowed;
export const PUT = platformLoginMethodNotAllowed;
export const PATCH = platformLoginMethodNotAllowed;
export const DELETE = platformLoginMethodNotAllowed;
export const OPTIONS = platformLoginMethodNotAllowed;
