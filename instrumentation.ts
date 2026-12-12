// Server start hook (Next.js). Only the Node server runs the 平台使用补贴 and 课时预报 schedulers; each stays off unless
// its configuration file enables it for this server's data directory (see platform-subsidy-scheduler.ts and
// lesson-forecast-scheduler.ts). The same goes for 从平台一键进入 (platform-login.ts).
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { startPlatformSubsidyScheduler } = await import('./app/lib/server/platform-subsidy-scheduler');
  startPlatformSubsidyScheduler();
  const { startLessonForecastScheduler } = await import('./app/lib/server/lesson-forecast-scheduler');
  startLessonForecastScheduler();
  // 从旅人平台一键进入 (platform-login.ts): reads its configuration once and logs whether it is on.
  const { startPlatformLogin } = await import('./app/lib/server/platform-login');
  startPlatformLogin();
}
