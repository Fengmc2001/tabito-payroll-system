import {
  ApiError,
  errorResponse,
  json,
  lessonForecastTablesReady,
  listPlatformLoginConflicts,
  listPlatformTeacherMappings,
  readLessonForecastStatus,
  requireSession,
  suggestPlatformTeacherMappings,
} from '../../../lib/server/payroll-store';
import { fetchPlatformTeachers, loadLessonForecastConfig, runLessonForecasts } from '../../../lib/server/lesson-forecast-scheduler';
import { currentPlatformLoginConfig } from '../../../lib/server/platform-login';

// 课时预报 for administrators: whether it is installed, the last run, the 对应表 and suggestions from the platform, and
// the platform logins waiting for an administrator to confirm the person (从平台一键进入, platform-login.ts).
export async function GET(request: Request) {
  try {
    const actor = await requireSession(request);
    const status = await readLessonForecastStatus(actor);
    if (!status.installed) return json({ status, configured: false, mappings: [], platformTeachers: null, suggestions: [], platformLogin: null, platformLoginConflicts: [] });
    const config = loadLessonForecastConfig();
    const mappings = await listPlatformTeacherMappings(actor);
    const platformLoginConflicts = await listPlatformLoginConflicts(actor);
    const platformLoginState = currentPlatformLoginConfig();
    const platformLogin = platformLoginState.on
      ? { on: true, defaultDepartmentKey: platformLoginState.config.defaultDepartmentKey, defaultCheckUserId: platformLoginState.config.defaultCheckUserId }
      : { on: false };
    let platformTeachers: Awaited<ReturnType<typeof fetchPlatformTeachers>> | null = null;
    let platformError = '';
    if (config) {
      try {
        platformTeachers = await fetchPlatformTeachers(config);
      } catch (error) {
        platformError = error instanceof Error ? error.message : '平台老师名单读取失败';
      }
    }
    const suggestions = platformTeachers ? (await suggestPlatformTeacherMappings(actor, platformTeachers)).filter((item) => item.candidates.length) : [];
    return json({
      status,
      configured: Boolean(config),
      options: config?.options ?? null,
      mappings,
      platformTeachers: platformTeachers?.map(({ accountId, displayName }) => ({ accountId, displayName })) ?? null,
      platformError,
      suggestions,
      platformLogin,
      platformLoginConflicts,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

// 现在跑一次: the same run the daily scheduler does (finished months only; each session once).
export async function POST(request: Request) {
  try {
    const actor = await requireSession(request);
    await readLessonForecastStatus(actor);
    if (!(await lessonForecastTablesReady())) throw new ApiError(503, '课时预报的数据表还没有建好（工资库迁移 0009 未执行）。');
    const config = loadLessonForecastConfig();
    if (!config) throw new ApiError(503, '这台服务器没有打开课时预报（配置文件不存在或未启用）。');
    const months = await runLessonForecasts(config, 'manual');
    return json({ months: months.map(({ recordIds, ...rest }) => ({ ...rest, records: recordIds.length })) });
  } catch (error) {
    return errorResponse(error);
  }
}
