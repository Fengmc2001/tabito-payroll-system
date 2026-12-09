CREATE TABLE `payroll_lesson_forecast_claims` (
	`session_id` text PRIMARY KEY NOT NULL,
	`month` text NOT NULL,
	`user_id` text NOT NULL,
	`status` text NOT NULL,
	`record_id` text,
	`detail_json` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_payroll_lesson_forecast_claims_month` ON `payroll_lesson_forecast_claims` (`month`,`user_id`);--> statement-breakpoint
CREATE TABLE `payroll_platform_teachers` (
	`user_id` text PRIMARY KEY NOT NULL,
	`platform_account_id` text NOT NULL,
	`platform_display_name` text DEFAULT '' NOT NULL,
	`department_key` text NOT NULL,
	`check_user_id` text NOT NULL,
	`auto_forecast` integer DEFAULT true NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_by_user_id` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payroll_platform_teachers_platform_account_id_unique` ON `payroll_platform_teachers` (`platform_account_id`);