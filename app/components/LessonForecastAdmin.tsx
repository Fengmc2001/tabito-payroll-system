'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiClientError, apiRequest } from '../lib/api-client';
import { DepartmentOption, ManagedUser, formatJapanDateTime } from '../lib/payroll';
import type { LessonForecastOptions } from '../lib/lesson-forecast';

// 课时预报 · 平台老师对应表 (administrators only). Which payroll account each platform teacher's lessons go to, with the
// department and work manager the generated records carry. Suggestions from the platform are only suggestions.

type Mapping = {
  userId: string; userName: string; userActive: boolean; platformAccountId: string; platformDisplayName: string;
  departmentKey: string; departmentLabel: string; checkUserId: string; checkUserName: string; autoForecast: boolean; updatedAt: string;
  nameIncomplete?: boolean; payrollName?: string;
};
type PlatformLoginConflict = {
  platformAccountId: string; userId: string; userName: string; userEmail: string; userActive: boolean;
  userMappedElsewhere: boolean; attempts: number; lastAt: string;
};
type MonthRun = { month: string; sessions: number; rejected: number; generated: number; submitted: number; manualExists: number;
  alreadyClaimed: number; unmapped: number; unmappedTeachers: string[]; skipped: Record<string, number>; records: number };
type Overview = {
  status: { installed: boolean; lastRun: null | { ranAt: string; trigger: string; options: LessonForecastOptions; months: MonthRun[] } };
  configured: boolean;
  options?: LessonForecastOptions | null;
  mappings: Mapping[];
  platformTeachers: Array<{ accountId: string; displayName: string }> | null;
  platformError?: string;
  suggestions: Array<{ userId: string; userName: string; candidates: Array<{ accountId: string; displayName: string; by: 'email' | 'name' }> }>;
  platformLogin?: null | { on: boolean; defaultDepartmentKey?: string; defaultCheckUserId?: string };
  platformLoginConflicts?: PlatformLoginConflict[];
};

const SKIP_LABELS: Record<string, string> = {
  cancelled: '休讲', 'no-recording': '还没有录播', 'other-category': '不是校内考／共通', 'unmarked-mode': '未标线上线下（设置为跳过）',
  'bad-time': '时间不完整', 'other-month': '不在这个月',
};

const emptyForm = { userId: '', platformAccountId: '', platformDisplayName: '', departmentKey: '', checkUserId: '', autoForecast: true };

export function LessonForecastAdmin({ users, departments }: { users: ManagedUser[]; departments: DepartmentOption[] }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const load = useCallback(async () => {
    try { setOverview(await apiRequest<Overview>('/api/admin/lesson-forecast')); }
    catch (error) { setMessage(error instanceof ApiClientError || error instanceof Error ? error.message : '加载失败。'); }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const activeUsers = users.filter((user) => user.status === 'active');
  const managers = activeUsers.filter((user) => user.workManager);
  const activeDepartments = departments.filter((item) => item.active);
  const teacherName = (accountId: string) => overview?.platformTeachers?.find((item) => item.accountId === accountId)?.displayName ?? '';

  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await work(); setMessage(done); await load(); }
    catch (error) { setMessage(error instanceof Error ? error.message : '操作失败。'); }
    finally { setBusy(false); }
  };
  const save = (input: typeof emptyForm) => run(async () => {
    await apiRequest('/api/admin/lesson-forecast/teachers', { method: 'POST', body: { ...input, platformDisplayName: input.platformDisplayName || teacherName(input.platformAccountId) } });
    setForm(emptyForm);
  }, '已保存对应。');
  const edit = (item: Mapping) => setForm({ userId: item.userId, platformAccountId: item.platformAccountId, platformDisplayName: item.platformDisplayName,
    departmentKey: item.departmentKey, checkUserId: item.checkUserId, autoForecast: item.autoForecast });

  if (!overview) return <details className="admin-fold lesson-forecast-admin"><summary>课时预报 · 平台老师对应表</summary><p>{message || '正在加载…'}</p></details>;
  const options = overview.options ?? overview.status.lastRun?.options ?? null;
  const conflicts = overview.platformLoginConflicts ?? [];
  const fillFromConflict = (item: PlatformLoginConflict) => setForm({
    ...emptyForm,
    userId: item.userId,
    platformAccountId: item.platformAccountId,
    platformDisplayName: teacherName(item.platformAccountId),
    departmentKey: overview.platformLogin?.defaultDepartmentKey ?? '',
    checkUserId: overview.platformLogin?.defaultCheckUserId ?? '',
  });
  // The platform account being edited may not be in the platform's teacher list (e.g. a platform administrator).
  const extraPlatformOption = form.platformAccountId && overview.platformTeachers && !overview.platformTeachers.some((teacher) => teacher.accountId === form.platformAccountId)
    ? form.platformAccountId : '';
  return (
    <details className="admin-fold lesson-forecast-admin">
      <summary>课时预报 · 平台老师对应表{conflicts.length > 0 && <span className="lesson-forecast-admin__badge">{conflicts.length} 个待确认</span>}</summary>
      {message && <p role="status">{message}</p>}
      {!overview.status.installed ? <p>工资库还没有课时预报的数据表（迁移 0009 未执行），这一块暂不可用。</p> : <>
        {conflicts.length > 0 && <div className="lesson-forecast-admin__suggestions lesson-forecast-admin__conflicts">
          <h4>从平台进来、等你确认的</h4>
          <p>这些人从旅人平台点了『工资申报』，但工资系统里已有用同一邮箱的账号，所以没有自动登录也没有新开账号。确认是同一个人后，在下方保存对应，他们再从平台点一次就能进来。</p>
          <ul>{conflicts.map((item) => <li key={`${item.platformAccountId}-${item.userId}`}>
            平台「{teacherName(item.platformAccountId) || item.platformAccountId}」 ↔ 工资账号 {item.userName}（{item.userEmail}）
            · 最近 {formatJapanDateTime(item.lastAt)}{item.attempts > 1 ? `，共 ${item.attempts} 次` : ''}
            {item.userActive && <button type="button" disabled={busy} onClick={() => fillFromConflict(item)}>填入下方</button>}
            {!item.userActive && <small className="salary-audit-note">工资账号已停用</small>}
            {item.userMappedElsewhere && <small className="salary-audit-note">这个工资账号已对应平台另一个账号，保存会改成这一个</small>}
          </li>)}</ul>
        </div>}
        <p>
          每月 1 日 9 点（日本时间）按平台上个月有录播的课出预报，之后每天补晚到的录播；每回课只出一次。
          {overview.configured ? '' : ' 这台服务器没有打开定时预报（配置文件不存在或未启用），只能先整理对应表。'}
          {options && ` 当前设置：未标线上线下的课按${options.unmarkedMode === 'online' ? '线上算' : '跳过'}；老师${options.teacherEditable ? '可以' : '不能'}改；${options.submit ? '直接提交审核（老师资料不全的先存草稿）' : '先存草稿，老师确认后提交'}。`}
        </p>
        {overview.platformError && <p className="platform-subsidy-calc__warning">平台老师名单读取失败：{overview.platformError}</p>}

        <div className="data-table-wrap" tabIndex={0} role="region" aria-label="平台老师对应表（可左右滑动）">
          <table className="data-table lesson-forecast-admin__table">
            <thead><tr><th scope="col">工资账号</th><th scope="col">平台老师</th><th scope="col">默认部门</th><th scope="col">工作负责人</th><th scope="col">自动出预报</th><th scope="col">操作</th></tr></thead>
            <tbody>{overview.mappings.length ? overview.mappings.map((item) => <tr key={item.userId}>
              <td>{item.userName}{!item.userActive && <small className="salary-audit-note">账号已停用</small>}
                {item.nameIncomplete && <small className="salary-audit-note">平台上的名字不全（平台：{item.platformDisplayName}，工资系统：{item.payrollName}），工资系统保留 {item.payrollName}</small>}</td>
              <td>{item.platformDisplayName || teacherName(item.platformAccountId) || item.platformAccountId}</td>
              <td>{item.departmentLabel}</td>
              <td>{item.checkUserName || '—'}</td>
              <td>{item.autoForecast ? '是' : '否'}</td>
              <td><div className="row-actions">
                <button type="button" disabled={busy} onClick={() => edit(item)}>修改</button>
                <button type="button" className="danger-text" disabled={busy} onClick={() => {
                  if (window.confirm(`取消「${item.userName}」的对应？已出的预报不受影响，之后这位老师的课不再自动出预报。`)) {
                    void run(() => apiRequest(`/api/admin/lesson-forecast/teachers?userId=${encodeURIComponent(item.userId)}`, { method: 'DELETE' }), '已取消对应。');
                  }
                }}>取消对应</button>
              </div></td>
            </tr>) : <tr><td colSpan={6}>还没有对应。</td></tr>}</tbody>
          </table>
        </div>

        {overview.suggestions.length > 0 && <div className="lesson-forecast-admin__suggestions">
          <h4>平台上能对上的（只是建议，请确认后再加）</h4>
          <ul>{overview.suggestions.flatMap((item) => item.candidates.map((candidate) => <li key={`${item.userId}-${candidate.accountId}`}>
            {item.userName} ↔ 平台「{candidate.displayName}」（{candidate.by === 'email' ? '邮箱相同' : '姓名相同'}）
            <button type="button" disabled={busy} onClick={() => setForm({ ...emptyForm, userId: item.userId, platformAccountId: candidate.accountId, platformDisplayName: candidate.displayName })}>填入下方</button>
          </li>))}</ul>
        </div>}

        <form className="lesson-forecast-admin__form" onSubmit={(event) => { event.preventDefault(); void save(form); }}>
          <h4>{overview.mappings.some((item) => item.userId === form.userId) ? '修改对应' : '新增对应'}</h4>
          <label>工资账号
            <select required value={form.userId} onChange={(event) => setForm({ ...form, userId: event.target.value })}>
              <option value="">请选择</option>
              {activeUsers.map((user) => <option key={user.id} value={user.id}>{user.displayName}</option>)}
            </select>
          </label>
          <label>平台老师
            {overview.platformTeachers ? <select required value={form.platformAccountId} onChange={(event) => setForm({ ...form, platformAccountId: event.target.value, platformDisplayName: teacherName(event.target.value) })}>
              <option value="">请选择</option>
              {overview.platformTeachers.map((teacher) => <option key={teacher.accountId} value={teacher.accountId}>{teacher.displayName || teacher.accountId}</option>)}
              {extraPlatformOption && <option value={extraPlatformOption}>{form.platformDisplayName || extraPlatformOption}（不在平台老师名单里）</option>}
            </select> : <input required value={form.platformAccountId} placeholder="平台账号 ID（acct-…）" onChange={(event) => setForm({ ...form, platformAccountId: event.target.value.trim() })} />}
          </label>
          {!overview.platformTeachers && <label>平台显示名<input value={form.platformDisplayName} onChange={(event) => setForm({ ...form, platformDisplayName: event.target.value })} /></label>}
          <label>默认部门
            <select required value={form.departmentKey} onChange={(event) => setForm({ ...form, departmentKey: event.target.value })}>
              <option value="">请选择</option>
              {activeDepartments.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
            </select>
          </label>
          <label>工作负责人
            <select required value={form.checkUserId} onChange={(event) => setForm({ ...form, checkUserId: event.target.value })}>
              <option value="">请选择</option>
              {managers.map((user) => <option key={user.id} value={user.id}>{user.displayName}</option>)}
            </select>
          </label>
          <label className="checkbox-label"><input type="checkbox" checked={form.autoForecast} onChange={(event) => setForm({ ...form, autoForecast: event.target.checked })} />自动出预报</label>
          <div className="lesson-forecast-admin__actions">
            <button type="submit" className="primary-button" disabled={busy}>保存对应</button>
            {form !== emptyForm && <button type="button" className="secondary-button" disabled={busy} onClick={() => setForm(emptyForm)}>清空</button>}
          </div>
        </form>

        <div className="lesson-forecast-admin__runs">
          <h4>上次运行</h4>
          {overview.status.lastRun ? <>
            <p>{formatJapanDateTime(overview.status.lastRun.ranAt)}（{overview.status.lastRun.trigger === 'manual' ? '手动' : '定时'}）</p>
            <ul>{overview.status.lastRun.months.map((item) => <li key={item.month}>
              {item.month}：平台课次 {item.sessions} 回，新出预报 {item.generated} 条{item.submitted ? `（其中已提交 ${item.submitted}）` : ''}，
              已出过 {item.alreadyClaimed}，同日已有手填 {item.manualExists}，未对应老师 {item.unmapped} 回
              {item.unmappedTeachers.length > 0 && `（${item.unmappedTeachers.map((id) => teacherName(id) || id).join('、')}）`}
              {Object.keys(item.skipped).length > 0 && `；未出：${Object.entries(item.skipped).map(([key, value]) => `${SKIP_LABELS[key] ?? key} ${value}`).join('，')}`}
              {item.rejected > 0 && `；平台数据不完整 ${item.rejected} 行`}
            </li>)}</ul>
          </> : <p>还没有运行过。</p>}
          {overview.configured && <button type="button" className="secondary-button" disabled={busy} onClick={() => void run(() => apiRequest('/api/admin/lesson-forecast', { method: 'POST' }), '已运行一次。')}>现在跑一次</button>}
        </div>
      </>}
    </details>
  );
}
