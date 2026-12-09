// 课时预报 (John 2026-12-09): one hourly draft per platform teaching session that has a recording, priced by the
// rules John set, with the working stored on the record so the teacher and the reviewer read the same explanation
// (「以及预报的时薪怎么算的，老师和审核都要一目了然」). Pure functions only: shared by the server generator and the UI.

export const LESSON_FORECAST_SOURCE = 'lesson-forecast';

// Subject-name prefixes John fixed on 2026-12-09.
export const SCHOOL_EXAM_PREFIXES = ['中坚', '难关', '东科'] as const;
export const COMMON_PREFIX = '共通';

export const SCHOOL_EXAM_RATE_JPY = 5000;
export const COMMON_BASE_RATE_JPY = 3000;
export const COMMON_STEP_JPY = 150;
export const COMMON_FLOOR_JPY = 3000;
export const OFFLINE_ADDITION_JPY = 500;
// A recording this much shorter than the scheduled time is pointed out to the reviewer; the pay does not change.
export const SHORT_RECORDING_MINUTES = 30;

export type LessonCategory = 'school' | 'common';
export type PlatformClassMode = 'online' | 'offline' | 'both' | 'unmarked';

// What the platform feed returns for one session (payroll_feed, read-only).
export type PlatformLessonSession = {
  sessionId: string;
  courseId: string;
  courseName: string;
  subjectName: string;
  sessionNo: number | null;
  teacherAccountId: string;
  startsAt: string; // ISO instant
  endsAt: string; // ISO instant
  mode: PlatformClassMode;
  cancelled: boolean;
  recordingReadyAt: string | null;
  recordingSeconds: number | null;
  headcountAtEnd: number | null; // stored at the session's scheduled end, trial/test excluded
  headcountAtEndCountedAt: string | null;
  headcountNow: number | null; // today's roster, trial/test excluded (transition only)
};

// Switches, all decided by John 2026-12-09: teacherEditable（老师可以改，审核人要看到系统自动算的金额，改过的要提示审核并
// 显示自动值）, unmarkedMode（没标的按线上）and submit（「直接自动提交审核，老师自己填别的交通费餐补之类的」: a forecast
// goes to the reviewer as soon as it is made; it stays a draft only when the teacher's profile cannot be submitted yet.
// The teacher can still withdraw it to change it; fares and meals are filed as a separate record）.
export type LessonForecastOptions = {
  unmarkedMode: 'online' | 'skip';
  teacherEditable: boolean;
  submit: boolean;
};

export const DEFAULT_LESSON_FORECAST_OPTIONS: LessonForecastOptions = { unmarkedMode: 'online', teacherEditable: true, submit: true };

export type LessonForecastBasis = {
  version: 1;
  sessionId: string;
  courseId: string;
  courseName: string;
  subjectName: string;
  sessionNo: number | null;
  workDate: string;
  startTime: string;
  endTime: string;
  minutes: number;
  category: LessonCategory;
  categoryLabel: string;
  categoryRule: string;
  modeRaw: PlatformClassMode;
  offline: boolean;
  modeLabel: string;
  modeNote: string;
  headcount: number | null;
  headcountNote: string;
  baseRate: number;
  rate: number;
  amount: number;
  steps: string[];
  recordingSeconds: number | null;
  recordingReadyAt: string | null;
  recordingShort: boolean;
  lateNote: string;
  teacherEditable: boolean;
  generatedAt: string;
};

export type LessonSkipReason = 'cancelled' | 'no-recording' | 'other-category' | 'unmarked-mode' | 'bad-time';

const yen = (value: number) => value.toLocaleString('en-US');

export function lessonCategory(subjectName: string): { category: LessonCategory; label: string; rule: string } | null {
  const name = subjectName.trim();
  if (name.startsWith(COMMON_PREFIX)) return { category: 'common', label: '共通', rule: `科目名以「${COMMON_PREFIX}」开头` };
  const prefix = SCHOOL_EXAM_PREFIXES.find((value) => name.startsWith(value));
  return prefix ? { category: 'school', label: '校内考', rule: `科目名以「${prefix}」开头` } : null;
}

// Japan time parts of an instant (the platform stores instants; the payroll records local dates and times).
export function japanParts(instant: string) {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return null;
  const shifted = new Date(date.getTime() + 9 * 60 * 60 * 1000).toISOString();
  return { date: shifted.slice(0, 10), time: shifted.slice(11, 16) };
}

export function formatHoursFromMinutes(minutes: number) {
  return String(Number((minutes / 60).toFixed(2)));
}

export function lessonHourlyRate(category: LessonCategory, headcount: number | null, offline: boolean) {
  const steps: string[] = [];
  let base: number;
  if (category === 'school') {
    base = SCHOOL_EXAM_RATE_JPY;
    steps.push(`校内考：${yen(base)} 日元／小时`);
  } else {
    const people = headcount ?? 0;
    const formula = COMMON_BASE_RATE_JPY + (people - 1) * COMMON_STEP_JPY;
    base = Math.max(COMMON_FLOOR_JPY, formula);
    steps.push(formula >= COMMON_FLOOR_JPY
      ? `共通 ${people} 人：${yen(COMMON_BASE_RATE_JPY)}＋(${people}－1)×${COMMON_STEP_JPY}＝${yen(base)} 日元／小时`
      : `共通 ${people} 人：${yen(COMMON_BASE_RATE_JPY)}＋(${people}－1)×${COMMON_STEP_JPY}＝${yen(formula)}，低于保底，按 ${yen(COMMON_FLOOR_JPY)} 日元／小时`);
  }
  const rate = base + (offline ? OFFLINE_ADDITION_JPY : 0);
  steps.push(offline ? `线下＋${OFFLINE_ADDITION_JPY}＝${yen(rate)} 日元／小时` : '线上：不加');
  return { base, rate, steps };
}

export function lessonAmount(rate: number, minutes: number) {
  // Same rounding as the hourly record (recalculateRecord): whole yen, rounded down.
  return Math.floor((minutes * rate) / 60);
}

export function buildLessonForecastBasis(
  session: PlatformLessonSession,
  options: LessonForecastOptions,
  context: { generatedAt: string; lateNote?: string },
): { basis: LessonForecastBasis } | { skip: LessonSkipReason } {
  if (session.cancelled) return { skip: 'cancelled' };
  if (!session.recordingReadyAt) return { skip: 'no-recording' };
  const category = lessonCategory(session.subjectName);
  if (!category) return { skip: 'other-category' };
  if (session.mode === 'unmarked' && options.unmarkedMode === 'skip') return { skip: 'unmarked-mode' };
  const start = japanParts(session.startsAt);
  const end = japanParts(session.endsAt);
  const minutes = Math.round((Date.parse(session.endsAt) - Date.parse(session.startsAt)) / 60_000);
  if (!start || !end || start.date !== end.date || minutes <= 0 || minutes > 24 * 60) return { skip: 'bad-time' };

  const offline = session.mode === 'offline' || session.mode === 'both';
  const modeLabel = { online: '线上', offline: '线下', both: '线上线下都有', unmarked: '没标' }[session.mode];
  const modeNote = session.mode === 'both' ? '这一回标「线上线下都有」，按线下算'
    : session.mode === 'unmarked' ? '这一回没标上课方式，暂按线上算；请管理员在平台补标' : `这一回标「${modeLabel}」`;

  let headcount: number | null = null;
  let headcountNote = '校内考不按人数算';
  if (category.category === 'common') {
    if (session.headcountAtEnd !== null) {
      headcount = session.headcountAtEnd;
      const at = session.headcountAtEndCountedAt ? japanParts(session.headcountAtEndCountedAt) : null;
      headcountNote = `这一回排课结束时存下的选课人数${at ? `（${at.date} ${at.time} 日本时间）` : ''}，试听、测试不算`;
    } else {
      headcount = session.headcountNow ?? 0;
      const at = japanParts(context.generatedAt);
      headcountNote = `这一回没有存下人数（「存人数」上线前的课），按${at ? ` ${at.date} ` : '出预报当天'}的选课名单算（过渡），试听、测试不算`;
    }
  }

  const { base, rate, steps } = lessonHourlyRate(category.category, headcount, offline);
  const amount = lessonAmount(rate, minutes);
  steps.push(`${yen(rate)}×${formatHoursFromMinutes(minutes)} 小时＝${yen(amount)} 日元`);
  const recordingShort = session.recordingSeconds !== null && session.recordingSeconds < (minutes - SHORT_RECORDING_MINUTES) * 60;

  return {
    basis: {
      version: 1,
      sessionId: session.sessionId,
      courseId: session.courseId,
      courseName: session.courseName,
      subjectName: session.subjectName,
      sessionNo: session.sessionNo,
      workDate: start.date,
      startTime: start.time,
      endTime: end.time,
      minutes,
      category: category.category,
      categoryLabel: category.label,
      categoryRule: category.rule,
      modeRaw: session.mode,
      offline,
      modeLabel: offline ? '线下' : '线上',
      modeNote,
      headcount,
      headcountNote,
      baseRate: base,
      rate,
      amount,
      steps,
      recordingSeconds: session.recordingSeconds,
      recordingReadyAt: session.recordingReadyAt,
      recordingShort,
      lateNote: context.lateNote ?? '',
      teacherEditable: options.teacherEditable,
      generatedAt: context.generatedAt,
    },
  };
}

export function lessonWorkContent(basis: Pick<LessonForecastBasis, 'courseName' | 'sessionNo'>) {
  return basis.sessionNo ? `${basis.courseName} 第 ${basis.sessionNo} 回` : basis.courseName;
}

export function formatRecordingLength(seconds: number | null) {
  if (seconds === null) return '—';
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

export function lessonForecastMemo(basis: LessonForecastBasis) {
  const parts = [
    `系统按平台课次自动生成（有录播 ${formatRecordingLength(basis.recordingSeconds)}）。`,
    `${basis.categoryLabel}（${basis.categoryRule}）；${basis.modeNote}`,
    basis.category === 'common' ? `；人数 ${basis.headcount}：${basis.headcountNote}。` : '。',
    `计算：${basis.steps.join('；')}。`,
  ];
  if (basis.recordingShort) parts.push(`录播比排课短 ${SHORT_RECORDING_MINUTES} 分钟以上，请审核人留意（不改金额）。`);
  if (basis.lateNote) parts.push(basis.lateNote);
  return parts.join('');
}

// One line for tables: 「自动预报 · 共通 17 人 · 线下 · 5,900／时 × 2 时」.
export function lessonForecastSummary(basis: LessonForecastBasis) {
  const who = basis.category === 'common' ? `共通 ${basis.headcount} 人` : '校内考';
  return `自动预报 · ${who} · ${basis.modeLabel} · ${yen(basis.rate)}／时 × ${formatHoursFromMinutes(basis.minutes)} 时`;
}

type ComparableRecord = {
  workDate: string; startTime: string; endTime: string; rate: number; restHours: number; applyType: number; currency: string;
};

const money = (amount: number, currency: string) => `${yen(amount)} ${currency === 'JPY' ? '日元' : currency}`;

// The amount the system worked out against the amount the record carries now. The record's amount includes anything
// the teacher added on top (a travel fee, for instance), so any change of the total shows here.
export function lessonForecastAmountChange(record: { finalSalary: number; currency: string }, basis: LessonForecastBasis) {
  const changed = record.currency !== 'JPY' || record.finalSalary !== basis.amount;
  return { changed, generated: money(basis.amount, 'JPY'), now: money(record.finalSalary, record.currency), generatedAmount: basis.amount };
}

// Differences between what was generated and what the record says now, shown in red to the teacher and the reviewer:
// the total first, then each input that moved it.
export function lessonForecastDifferences(record: ComparableRecord & { finalSalary: number; travelFee?: number }, basis: LessonForecastBasis) {
  const differences: Array<{ label: string; generated: string; now: string }> = [];
  const add = (label: string, generated: string, now: string) => { if (generated !== now) differences.push({ label, generated, now }); };
  const amount = lessonForecastAmountChange(record, basis);
  if (amount.changed) differences.push({ label: '金额', generated: amount.generated, now: amount.now });
  add('计费方式', '按时', record.applyType === 1 ? '按时' : `类型 ${record.applyType}`);
  add('币种', 'JPY', record.currency);
  add('日期', basis.workDate, record.workDate);
  add('时间', `${basis.startTime}–${basis.endTime}`, `${record.startTime}–${record.endTime}`);
  add('休息', '0 小时', `${record.restHours} 小时`);
  add('时薪', `${yen(basis.rate)} 日元`, money(record.rate, record.currency));
  add('交通费', '0', yen(Number(record.travelFee) || 0));
  return differences;
}

// The fields a teacher may not change while teacherEditable is off.
export function lessonForecastLockedFieldsChanged(before: ComparableRecord, after: ComparableRecord) {
  return before.workDate !== after.workDate || before.startTime !== after.startTime || before.endTime !== after.endTime
    || before.rate !== after.rate || before.restHours !== after.restHours || before.applyType !== after.applyType
    || before.currency !== after.currency;
}
