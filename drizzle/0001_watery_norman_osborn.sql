CREATE TABLE `pickup_limits` (
	`source` text PRIMARY KEY NOT NULL,
	`attempts` integer NOT NULL,
	`reset_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `pickup_resets` ON `pickup_limits` (`reset_at`);--> statement-breakpoint
ALTER TABLE `transfers` ADD `pickup_hash` text;--> statement-breakpoint
CREATE UNIQUE INDEX `pickup_lookup` ON `transfers` (`pickup_hash`);