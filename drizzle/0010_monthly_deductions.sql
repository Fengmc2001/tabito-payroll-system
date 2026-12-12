CREATE TABLE `payroll_monthly_deductions` (
	`user_id` text NOT NULL,
	`month` text NOT NULL,
	`currency` text NOT NULL,
	`amount` integer NOT NULL,
	`reason` text NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`user_id`, `month`)
);
--> statement-breakpoint
CREATE INDEX `idx_payroll_monthly_deductions_month` ON `payroll_monthly_deductions` (`month`);