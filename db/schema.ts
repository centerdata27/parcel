import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const transfers = sqliteTable("transfers", {
  id: text("id").primaryKey(),
  owner: text("owner").notNull(),
  name: text("name").notNull(),
  size: integer("size").notNull(),
  pickupHash: text("pickup_hash"), // null for link-required transfers
  pinHash: text("pin_hash").notNull(),
  uploadId: text("upload_id"), // null when the file is complete
  expiresAt: integer("expires_at").notNull(),
  attempts: integer("attempts").default(0).notNull(),
  resetAt: integer("reset_at").default(0).notNull(),
}, table => [
  uniqueIndex("pickup_lookup").on(table.pickupHash),
  index("due_transfers").on(table.expiresAt),
  index("owner_transfers").on(table.owner, table.expiresAt),
]);

export const tickets = sqliteTable("tickets", {
  ticket: text("ticket").primaryKey(),
  transferId: text("transfer_id").notNull().references(() => transfers.id, { onDelete: "cascade" }),
  expiresAt: integer("expires_at").notNull(),
}, table => [
  index("due_tickets").on(table.expiresAt),
  index("transfer_tickets").on(table.transferId),
]);

export const pickupLimits = sqliteTable("pickup_limits", {
  source: text("source").primaryKey(),
  attempts: integer("attempts").notNull(),
  resetAt: integer("reset_at").notNull(),
}, table => [index("pickup_resets").on(table.resetAt)]);
