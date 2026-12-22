CREATE TABLE `tickets` (
	`ticket` text PRIMARY KEY NOT NULL,
	`transfer_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`transfer_id`) REFERENCES `transfers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `due_tickets` ON `tickets` (`expires_at`);--> statement-breakpoint
CREATE INDEX `transfer_tickets` ON `tickets` (`transfer_id`);--> statement-breakpoint
CREATE TABLE `transfers` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`name` text NOT NULL,
	`size` integer NOT NULL,
	`pin_hash` text NOT NULL,
	`upload_id` text,
	`expires_at` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`reset_at` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `due_transfers` ON `transfers` (`expires_at`);--> statement-breakpoint
CREATE INDEX `owner_transfers` ON `transfers` (`owner`,`expires_at`);