'use client';

import {
  PLATFORM_SUBSIDY_BASE_CNY,
  PLATFORM_SUBSIDY_STEP_CNY,
  PLATFORM_SUBSIDY_THRESHOLD,
  STATUS,
  SalaryRecord,
  parsePlatformSubsidyContent,
  platformSubsidyBreakdown,
  platformSubsidyFormulaIsLegacy,
} from '../lib/payroll';
import { Money } from './payroll-ui';

// The subsidy recipient's view (2026-12-09: declared automatically, a review screen instead of a form):
// the records the system declared, month by month, to check and nothing to fill in.
export function platformSubsidyRows(records: SalaryRecord[]) {
  return records
    .filter((record) => record.source === 'platform-subsidy' && record.status !== 5)
    .sort((left, right) => right.workDate.localeCompare(left.workDate))
    .map((record) => {
      const parsed = parsePlatformSubsidyContent(record.workContent);
      return {
        id: record.id,
        month: parsed?.month ?? record.workDate.slice(0, 7),
        headcount: parsed?.headcount ?? null,
        formula: parsed?.formula ?? '',
        amount: record.finalSalary,
        currency: record.currency,
        status: record.status,
        auditMemo: record.auditMemo,
      };
    });
}

export function PlatformSubsidyPanel({ records }: { records: SalaryRecord[] }) {
  const rows = platformSubsidyRows(records);
  if (rows.length === 0) return null;
  return (
    <section className="content-card platform-subsidy-card" aria-labelledby="platform-subsidy-title">
      <div className="content-card__heading">
        <div><p className="eyebrow">平台使用补贴</p><h2 id="platform-subsidy-title">系统自动申报 · 只需核对</h2></div>
      </div>
      <p className="platform-subsidy-card__note">
        {`每月 1 日（日本时间）按平台上月底正常学生账号自动生成并提交审核：${PLATFORM_SUBSIDY_THRESHOLD} 个起 ${PLATFORM_SUBSIDY_BASE_CNY.toLocaleString('en-US')} 元，`}
        {`每多 1 个＋${PLATFORM_SUBSIDY_STEP_CNY} 元；试听和测试账号不算。这里的记录不用填写或修改；被驳回时由管理员处理。`}
        {rows.some((row) => platformSubsidyFormulaIsLegacy(row.formula)) && '算式以「×0.7」结尾的是按旧规则（合计乘 0.7）生成的记录。'}
      </p>
      <div className="data-table-wrap" tabIndex={0} role="region" aria-label="平台使用补贴（可左右滑动）">
        <table className="data-table platform-subsidy-table">
          <thead><tr><th>月份</th><th>学生账号</th><th>算式</th><th>金额</th><th>状态</th></tr></thead>
          <tbody>
            {rows.map((row) => {
              const status = STATUS[row.status];
              return (
                <tr key={row.id}>
                  <td data-label="月份">{row.month}</td>
                  <td data-label="学生账号">{row.headcount === null ? '-' : `${row.headcount} 人`}</td>
                  <td data-label="算式">{row.formula || '-'}</td>
                  <td data-label="金额"><Money amount={row.amount} currency={row.currency} /></td>
                  <td data-label="状态">
                    <span className={`status-badge status-badge--${status.tone}`}>{status.label}</span>
                    {row.auditMemo && <small className="salary-audit-note">{row.auditMemo}</small>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// Shown in the record details (the reviewer's 展开详情 and the 详情与审批记录 dialog) for system-declared subsidies:
// when and what was counted, the rule, and the working step by step, checked against the record's amount.
export function PlatformSubsidyCalculation({ record }: { record: SalaryRecord }) {
  const breakdown = platformSubsidyBreakdown(record);
  if (!breakdown) return null;
  return (
    <section className="platform-subsidy-calc" aria-label="平台使用补贴的计算方法">
      <h4>平台使用补贴怎么算的（系统按平台人数自动生成）</h4>
      {breakdown.parsed ? <>
        <dl className="record-detail-grid">
          <div><dt>补贴月份</dt><dd>{breakdown.month}</dd></div>
          <div><dt>统计时间</dt><dd>{breakdown.countedAt}</dd></div>
          <div><dt>计入的学生账号</dt><dd>{breakdown.headcount} 个</dd></div>
          <div><dt>按规则应发</dt><dd><Money amount={breakdown.amount} currency="CNY" /></dd></div>
        </dl>
        <p><b>规则：</b>{breakdown.rule}。</p>
        {breakdown.legacyRate && <p className="platform-subsidy-calc__note">这条是按旧规则（合计乘 0.7）生成的；现在的规则不再乘 0.7。</p>}
        <ol className="platform-subsidy-calc__steps">{breakdown.steps.map((step) => <li key={step}>{step}</li>)}</ol>
        {!breakdown.matches && <p className="platform-subsidy-calc__warning" role="alert">
          {`这条记录的金额与按人数算出的 ${breakdown.amount.toLocaleString('en-US')} 元（人民币）不一致，可能被改过，请核对后再审。`}
        </p>}
        <p className="platform-subsidy-calc__note">
          计入的是统计时间之前建好、启用中的正式学生账号；演示账号、只读账号不算；试听、测试账号由平台管理员在账号页学生详情里标为「不计入」，不在这个数里。
          要核对是哪些账号，请平台管理员在平台账号页查看。
        </p>
      </> : <p className="platform-subsidy-calc__warning" role="alert">工作内容不是系统生成时的格式（可能被改过），无法列出算式，请核对后再审。</p>}
    </section>
  );
}
