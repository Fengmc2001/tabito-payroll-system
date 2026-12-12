import { SalaryRecord, formatJapanDateTime } from '../lib/payroll';
import {
  SHORT_RECORDING_MINUTES,
  formatHoursFromMinutes,
  formatRecordingLength,
  lessonForecastAmountChange,
  lessonForecastDifferences,
  lessonForecastSummary,
  lessonWorkContent,
} from '../lib/lesson-forecast';
import { Money } from './payroll-ui';

// 课时预报 in the interface (John 2026-12-09: 老师和审核都要一目了然; 老师可以改，审核人要看到系统自动算出的金额，改过的要
// 提示审核并显示自动值). Everything here reads the working stored on the record when it was generated.

function forecastOf(record: SalaryRecord) {
  return record.source === 'lesson-forecast' && record.forecastBasis ? record.forecastBasis : null;
}

// A short tag under the work content in lists: what it is, and whether it was changed (with the automatic amount).
export function LessonForecastTag({ record, hint = '展开详情看算法', amountShownElsewhere = false }: { record: SalaryRecord; hint?: string; amountShownElsewhere?: boolean }) {
  const basis = forecastOf(record);
  if (!basis) return null;
  const amount = lessonForecastAmountChange(record, basis);
  const changed = lessonForecastDifferences(record, basis).length > 0;
  return <>
    <small className="review-system-tag" title={lessonForecastSummary(basis)}>{lessonForecastSummary(basis)}{hint ? ` · ${hint}` : ''}</small>
    {changed && !(amount.changed && amountShownElsewhere) && <small className="lesson-forecast-changed-tag">
      {amount.changed ? <>已改 · <span>系统自动 {amount.generated}</span></> : <>已改（金额未变） · <span>展开看改了什么</span></>}
    </small>}
  </>;
}

// The working, in the record details (the reviewer's 展开详情 and the 详情与审批记录 dialog), with every change since
// it was generated listed in red at the top.
export function LessonForecastCalculation({ record }: { record: SalaryRecord }) {
  const basis = forecastOf(record);
  if (!basis) return null;
  const amount = lessonForecastAmountChange(record, basis);
  const differences = lessonForecastDifferences(record, basis);
  const delta = record.currency === 'JPY' ? record.finalSalary - basis.amount : null;
  return (
    <section className="platform-subsidy-calc lesson-forecast-calc" aria-label="这节课怎么算的">
      <h4>这节课怎么算的（系统按排课、录播和规则自动生成）</h4>
      {differences.length > 0 && <div className="lesson-forecast-calc__changed" role="alert">
        <p><b>{amount.changed
          ? `改过：系统自动算的是 ${amount.generated}，现在申报 ${amount.now}${delta !== null ? `（${delta > 0 ? '多' : '少'} ${Math.abs(delta).toLocaleString('en-US')} 日元）` : ''}。`
          : '改过：金额和系统自动算的一样，但下面这些项不同。'}</b></p>
        <table className="lesson-forecast-calc__diff">
          <thead><tr><th scope="col">项目</th><th scope="col">系统自动</th><th scope="col">现在</th></tr></thead>
          <tbody>{differences.map((item) => <tr key={item.label}><th scope="row">{item.label}</th><td>{item.generated}</td><td>{item.now}</td></tr>)}</tbody>
        </table>
        <p className="platform-subsidy-calc__note">改动原因请看备注；改动人和时间见下方「提交与审批记录」。</p>
      </div>}
      <dl className="record-detail-grid">
        <div><dt>课次</dt><dd>{lessonWorkContent(basis)}</dd></div>
        <div><dt>排课时间</dt><dd>{`${basis.workDate} ${basis.startTime}–${basis.endTime}（${formatHoursFromMinutes(basis.minutes)} 小时）`}</dd></div>
        <div><dt>类别</dt><dd>{`${basis.categoryLabel}（${basis.categoryRule}）`}</dd></div>
        {basis.category === 'common' && <div><dt>报名人数</dt><dd>{`${basis.headcount} 人`}</dd></div>}
        <div><dt>上课方式</dt><dd>{basis.modeLabel}</dd></div>
        <div><dt>录播</dt><dd>{formatRecordingLength(basis.recordingSeconds)}{basis.recordingReadyAt ? `（${formatJapanDateTime(basis.recordingReadyAt)} 处理好）` : ''}</dd></div>
        <div><dt>系统自动金额</dt><dd><Money amount={basis.amount} currency="JPY" /></dd></div>
      </dl>
      <ol className="platform-subsidy-calc__steps">{basis.steps.map((step) => <li key={step}>{step}</li>)}</ol>
      {basis.category === 'common' && <p className="platform-subsidy-calc__note">人数：{basis.headcountNote}</p>}
      {basis.modeNote && <p className="platform-subsidy-calc__note">上课方式：{basis.modeNote}</p>}
      {basis.recordingShort && <p className="platform-subsidy-calc__warning">录播比排课短 {SHORT_RECORDING_MINUTES} 分钟以上，请留意（金额按排课时间算，没有因此改动）。</p>}
      {basis.lateNote && <p className="platform-subsidy-calc__note">{basis.lateNote}</p>}
      <p className="platform-subsidy-calc__note">
        规则：校内考（中坚／难关／东科开头）5,000 日元／小时；共通（共通开头）3,000＋(人数－1)×150 日元／小时、保底 3,000、无上限；
        线下（含线上线下都有）＋500；按排课时间计，休息不扣；人数为这一回结束时的选课人数（试听、测试账号不计）。
      </p>
    </section>
  );
}

// In the teacher's edit dialog: what the system worked out, live against what the form now says.
export function LessonForecastEditNote({ record }: { record: SalaryRecord }) {
  const basis = forecastOf(record);
  if (!basis) return null;
  const amount = lessonForecastAmountChange(record, basis);
  return (
    <div className="lesson-forecast-edit-note" role="note">
      <p><b>这是系统按排课自动生成并提交审核的课时预报：</b>{lessonForecastSummary(basis)}，系统自动算 {amount.generated}。</p>
      <p>交通费、餐补不用改这条，请另外报一条「仅交通费」。</p>
      <p>课时本身有出入才需要改；改了以后审核人会看到系统自动算的金额和你改了哪些项，请在备注里写明原因，改完记得重新提交。{amount.changed && <b className="lesson-forecast-edit-note__changed">{` 现在是 ${amount.now}（与自动值不同）。`}</b>}</p>
    </div>
  );
}

// Under the amount in the reviewer's table: the automatic amount, only when the record no longer matches it.
export function LessonForecastAmountNote({ record }: { record: SalaryRecord }) {
  const basis = forecastOf(record);
  if (!basis) return null;
  const amount = lessonForecastAmountChange(record, basis);
  return amount.changed ? <small className="lesson-forecast-changed-tag" title={`老师改过金额；系统自动算的是 ${amount.generated}，展开详情看改了什么`}>已改 · 自动 {basis.amount.toLocaleString('en-US')}</small> : null;
}
