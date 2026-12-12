import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Drizzle migrations are authoritative for local and deployed D1 databases.
// The runtime performs only a lightweight compatibility probe and never mutates schema.
export const payrollUsers = sqliteTable('payroll_users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  passwordDigest: text('password_digest').notNull(),
  profileJson: text('profile_json').notNull(),
  role: text('role', { enum: ['employee', 'reviewer', 'admin'] }).notNull().default('employee'),
  status: text('status', { enum: ['active', 'disabled'] }).notNull().default('active'),
  lastLoginAt: text('last_login_at'),
  failedLoginCount: integer('failed_login_count').notNull().default(0),
  lockedUntil: integer('locked_until'),
  featuresJson: text('features_json').notNull().default('{}'),
  reviewerUserId: text('reviewer_user_id'),
  workManager: integer('work_manager', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('idx_payroll_users_role_status').on(table.role, table.status),
]);

export const payrollAccessGrants = sqliteTable('payroll_access_grants', {
  viewerUserId: text('viewer_user_id').notNull(),
  subjectUserId: text('subject_user_id').notNull(),
  createdBy: text('created_by').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [primaryKey({ columns: [table.viewerUserId, table.subjectUserId] })]);

export const payrollRecordHistory = sqliteTable('payroll_record_history', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  recordId: text('record_id').notNull(),
  actorUserId: text('actor_user_id'),
  action: text('action').notNull(),
  status: integer('status').notNull(),
  reviewerUserId: text('reviewer_user_id'),
  dataJson: text('data_json').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [index('idx_payroll_history_record').on(table.recordId, table.id)]);

export const payrollSessions = sqliteTable('payroll_sessions', {
  token: text('token').primaryKey(),
  userId: text('user_id').notNull(),
  expiresAt: integer('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_payroll_sessions_user').on(table.userId),
  index('idx_payroll_sessions_expires').on(table.expiresAt),
]);

export const payrollSalaryRecords = sqliteTable('payroll_salary_records', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  status: integer('status').notNull(),
  workDate: text('work_date').notNull(),
  reviewerUserId: text('reviewer_user_id'),
  finalSalary: integer('final_salary').notNull(),
  currency: text('currency', { enum: ['JPY', 'CNY'] }).notNull().default('JPY'),
  dataJson: text('data_json').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('idx_payroll_salary_reviewer_date').on(table.reviewerUserId, table.workDate),
  index('idx_payroll_salary_user_date_created').on(table.userId, table.workDate, table.createdAt),
  index('idx_payroll_salary_status_date_updated').on(table.status, table.workDate, table.updatedAt),
  index('idx_payroll_salary_currency_status_date').on(table.currency, table.status, table.workDate),
]);

// One deduction per employee and month. A zero amount preserves the version after removal.
export const payrollMonthlyDeductions = sqliteTable('payroll_monthly_deductions', {
  userId: text('user_id').notNull(),
  month: text('month').notNull(),
  currency: text('currency', { enum: ['JPY', 'CNY'] }).notNull(),
  amount: integer('amount').notNull(),
  reason: text('reason').notNull(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.month] }),
  index('idx_payroll_monthly_deductions_month').on(table.month),
]);

export const payrollDepartments = sqliteTable('payroll_departments', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
}, (table) => [
  index('idx_payroll_departments_active_sort').on(table.active, table.sortOrder),
]);

export const payrollFiles = sqliteTable('payroll_files', {
  key: text('key').primaryKey(),
  userId: text('user_id').notNull(),
  originalName: text('original_name').notNull(),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_payroll_files_user').on(table.userId, table.createdAt),
]);

export const payrollFileReferences = sqliteTable('payroll_file_references', {
  fileKey: text('file_key').notNull(),
  ownerUserId: text('owner_user_id').notNull(),
  referenceType: text('reference_type', { enum: ['profile_id', 'profile_bank', 'salary'] }).notNull(),
  referenceId: text('reference_id').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.fileKey, table.referenceType, table.referenceId] }),
  index('idx_payroll_file_refs_file').on(table.fileKey, table.referenceType),
  index('idx_payroll_file_refs_reference').on(table.referenceType, table.referenceId),
]);

export const payrollSettings = sqliteTable('payroll_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedBy: text('updated_by'),
  updatedAt: text('updated_at').notNull(),
});

export const payrollAuditLogs = sqliteTable('payroll_audit_logs', {
  id: text('id').primaryKey(),
  actorUserId: text('actor_user_id'),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  detailJson: text('detail_json').notNull(),
  subjectUserId: text('subject_user_id'),
  businessMonth: text('business_month'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_payroll_audit_created').on(table.createdAt),
  index('idx_payroll_audit_actor').on(table.actorUserId, table.createdAt),
  index('idx_payroll_audit_subject_month').on(table.subjectUserId, table.businessMonth, table.createdAt),
]);

export const payrollSalaryBatches = sqliteTable('payroll_salary_batches', {
  id: text('id').primaryKey(),
  requestId: text('request_id').notNull().unique(),
  actorUserId: text('actor_user_id').notNull(),
  targetUserId: text('target_user_id').notNull(),
  payloadHash: text('payload_hash').notNull().default(''),
  recordIdsJson: text('record_ids_json').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_payroll_salary_batches_target').on(table.targetUserId, table.createdAt),
]);

export const payrollRecurringRules = sqliteTable('payroll_recurring_rules', {
  executionOwnerUserId: text('execution_owner_user_id'),
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  title: text('title').notNull(),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  submitOnGenerate: integer('submit_on_generate', { mode: 'boolean' }).notNull().default(true),
  startMonth: text('start_month').notNull(),
  endMonth: text('end_month').notNull().default(''),
  templateJson: text('template_json').notNull(),
  scheduleJson: text('schedule_json').notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  lastRunAt: text('last_run_at'),
  lastRunStatus: text('last_run_status'),
  lastRunMessage: text('last_run_message').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
}, (table) => [
  index('idx_payroll_recurring_target_active').on(table.userId, table.active, table.startMonth),
]);

export const payrollRecurringInstances = sqliteTable('payroll_recurring_instances', {
  ruleId: text('rule_id').notNull(),
  month: text('month').notNull(),
  recordIdsJson: text('record_ids_json').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.ruleId, table.month] }),
]);

export const payrollSeedEntities = sqliteTable('payroll_seed_entities', {
  seedTag: text('seed_tag').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.seedTag, table.entityType, table.entityId] }),
  index('idx_payroll_seed_entities_tag').on(table.seedTag, table.createdAt),
]);

// 课时预报 (John 2026-12-09): which platform teacher account each payroll account is (做法 A: one row per person,
// unique on both sides), with the defaults the generated drafts use. Not part of the core schema probe: the
// forecast feature checks these two tables itself and stays off where they are missing.
export const payrollPlatformTeachers = sqliteTable('payroll_platform_teachers', {
  userId: text('user_id').primaryKey(),
  platformAccountId: text('platform_account_id').notNull().unique(),
  platformDisplayName: text('platform_display_name').notNull().default(''),
  departmentKey: text('department_key').notNull(),
  checkUserId: text('check_user_id').notNull(),
  autoForecast: integer('auto_forecast', { mode: 'boolean' }).notNull().default(true),
  createdByUserId: text('created_by_user_id').notNull(),
  createdAt: text('created_at').notNull(),
  updatedByUserId: text('updated_by_user_id').notNull(),
  updatedAt: text('updated_at').notNull(),
});

// One row per platform session the forecast has settled (generated, or skipped because the teacher had
// hand-filled that day), so a session is never generated twice.
export const payrollLessonForecastClaims = sqliteTable('payroll_lesson_forecast_claims', {
  sessionId: text('session_id').primaryKey(),
  month: text('month').notNull(),
  userId: text('user_id').notNull(),
  status: text('status').notNull(),
  recordId: text('record_id'),
  detailJson: text('detail_json').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_payroll_lesson_forecast_claims_month').on(table.month, table.userId),
]);
