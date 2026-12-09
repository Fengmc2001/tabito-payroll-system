// 从旅人平台一键进入工资系统 (John 2026-12-09). Shared by the server and the browser: the outcome codes the platform
// login route redirects with, and the name rules (「名字直接同步」: the payroll Chinese name always equals the platform name;
// the teacher may only move the point between surname and given name). Since 2026-12-10 the rules apply only to accounts
// the platform login opened (「新老师再做同步」, whatever script the platform name is in: one name for new teachers); an
// account that existed before and was linked in the 对应表 keeps its own name on both sides (「不要改名，两个平台都是」,
// e.g. a platform nickname such as 「John」 next to a Chinese payroll name). The functions here are the rules; payroll-store.ts decides which accounts they
// apply to.

export const PLATFORM_LOGIN_MESSAGES = {
  expired: '登录链接已失效，请回到旅人平台重新点『工资申报』。',
  unavailable: '从平台进入暂未开放，请用邮箱和密码登录。',
  busy: '工资系统正忙，请稍等几秒再从平台点一次『工资申报』。',
  disabled: '工资账号已停用，请联系管理员。',
  conflict: '工资系统里已有用这个邮箱的账号，需要管理员在『课时预报 · 平台老师对应表』里确认是同一个人后，再从平台点『工资申报』。',
  'no-email': '平台账号没有邮箱，请联系管理员。',
  setup: '工资系统还没有设好从平台自动开账号（默认部门或默认工作负责人无效），请联系管理员。',
  error: '从平台进入没有成功，请稍后再从平台点一次『工资申报』；一直不行请用邮箱和密码登录。',
} as const;

export type PlatformLoginOutcome = keyof typeof PLATFORM_LOGIN_MESSAGES;

export function platformLoginMessage(code: string | null | undefined) {
  if (!code || !Object.prototype.hasOwnProperty.call(PLATFORM_LOGIN_MESSAGES, code)) return '';
  return PLATFORM_LOGIN_MESSAGES[code as PlatformLoginOutcome];
}

// Separators between surname and given name in a platform name: any whitespace (the full-width space included) and the
// middle dots 「・」「･」「·」.
const NAME_SEPARATOR = /[\s・･·]/u;
const NAME_SEPARATORS = /[\s・･·]/gu;

// Two-character Chinese surnames (John 2026-12-09); anything else takes the first character as the surname.
export const COMPOUND_SURNAMES = [
  '欧阳', '司马', '上官', '诸葛', '东方', '皇甫', '尉迟', '公孙', '慕容', '长孙', '宇文', '司徒', '夏侯', '令狐', '端木', '西门',
  '南宫', '独孤', '轩辕', '百里', '呼延', '万俟', '闻人', '赫连', '澹台', '公冶', '宗政', '濮阳', '太叔', '申屠', '钟离', '拓跋',
] as const;

// The characters that make up a name, without whitespace and separators: what must be equal on both sides.
export function platformNameKey(value: string) {
  return String(value ?? '').replace(NAME_SEPARATORS, '');
}

export type ChineseName = { lastNameCn: string; firstNameCn: string };

// A platform name split into surname and given name. Null when it cannot give both parts (one character).
//   1. a separator in the name: split at the first one;
//   2. else the previous surname, when it is a non-empty proper prefix of the name;
//   3. else a two-character surname from COMPOUND_SURNAMES, else the first character.
export function splitPlatformName(displayName: string, previousLastName = ''): ChineseName | null {
  const trimmed = String(displayName ?? '').trim();
  const key = platformNameKey(trimmed);
  const characters = Array.from(key);
  if (characters.length < 2) return null;
  const separator = NAME_SEPARATOR.exec(trimmed);
  if (separator && separator.index > 0) {
    const lastNameCn = platformNameKey(trimmed.slice(0, separator.index));
    const firstNameCn = trimmed.slice(separator.index + separator[0].length).replace(/\s/gu, '').replace(/^[・･·]+/u, '');
    if (lastNameCn && firstNameCn) return { lastNameCn, firstNameCn };
  }
  const previous = platformNameKey(previousLastName);
  if (previous && previous.length < key.length && key.startsWith(previous)) {
    return { lastNameCn: previous, firstNameCn: key.slice(previous.length) };
  }
  const compound = COMPOUND_SURNAMES.find((surname) => key.startsWith(surname));
  if (compound && characters.length > 2) return { lastNameCn: compound, firstNameCn: key.slice(compound.length) };
  return { lastNameCn: characters[0], firstNameCn: characters.slice(1).join('') };
}

// How the payroll name stands against the platform name (characters only; the split never matters):
//   same         — nothing to do;
//   incomplete   — the payroll name is longer and starts with the platform name (e.g. platform 「森川」, payroll 「森川健」;
//                  the platform has no rename yet): the payroll name is kept and flagged, never shortened (John 2026-12-09);
//   unsplittable — the platform name has fewer than two characters and is not a prefix: left alone;
//   different    — the payroll name becomes the platform name.
export type PlatformNameStatus = 'same' | 'incomplete' | 'unsplittable' | 'different';

export function platformNameStatus(current: ChineseName, platformName: string): PlatformNameStatus {
  const platform = platformNameKey(platformName);
  const payroll = platformNameKey(`${current.lastNameCn}${current.firstNameCn}`);
  if (payroll === platform) return 'same';
  if (platform && payroll.length > platform.length && payroll.startsWith(platform)) return 'incomplete';
  if (Array.from(platform).length < 2) return 'unsplittable';
  return 'different';
}

// What a platform login does to the name: the new split only when the status is 'different'.
export function platformNameSync(current: ChineseName, displayName: string): { status: PlatformNameStatus; name: ChineseName | null } {
  const status = platformNameStatus(current, displayName);
  return { status, name: status === 'different' ? splitPlatformName(displayName, current.lastNameCn) : null };
}

// A platform name of one character cannot be a whole name (surname and given name): no lock, no note.
export function platformNameLockApplies(platformName: string | null | undefined) {
  return Array.from(platformNameKey(platformName ?? '')).length >= 2;
}

export function platformNameRule(platformName: string, current?: ChineseName) {
  if (current && platformNameStatus(current, platformName) === 'incomplete') {
    const payrollName = platformNameKey(`${current.lastNameCn}${current.firstNameCn}`);
    return `旅人平台上的名字不全（平台上是『${platformName}』），这里保留『${payrollName}』。只能调整姓和名的分界；要改名字请在平台改。`;
  }
  return `姓名以旅人平台为准（平台上是『${platformName}』）。只能调整姓和名的分界；要改名字请在平台改。`;
}

// For an account linked to a platform account: a profile save may move the split but not change the characters. The
// characters to keep are the platform name's; while the platform name is incomplete they are the payroll name's. An
// account not synced yet may also keep its current name (the next platform login syncs it). Null when allowed.
export function platformNameChangeError(platformName: string, before: ChineseName, after: ChineseName) {
  if (!platformNameLockApplies(platformName)) return null;
  const status = platformNameStatus(before, platformName);
  if (status === 'unsplittable') return null;
  const next = platformNameKey(`${after.lastNameCn}${after.firstNameCn}`);
  const current = platformNameKey(`${before.lastNameCn}${before.firstNameCn}`);
  if (next === current) return null;
  if (status !== 'incomplete' && next === platformNameKey(platformName)) return null;
  return platformNameRule(platformName, before);
}
