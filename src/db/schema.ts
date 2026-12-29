import { integer, pgTable, serial, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const rateLimits = pgTable(
  'rate_limits',
  {
    id: serial('id').primaryKey(),
    utcDate: text('utc_date').notNull(), // YYYY-MM-DD (UTC)
    limitType: text('limit_type').notNull(), // 'session' | 'ip'
    identifier: text('identifier').notNull(), // session ID or salted SHA-256 IP hash
    requestCount: integer('request_count').notNull().default(0),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('rate_limits_date_type_identifier_idx').on(
      table.utcDate,
      table.limitType,
      table.identifier,
    ),
  ],
);

export const savedSchematics = pgTable('saved_schematics', {
  id: serial('id').primaryKey(),
  ownerUid: text('owner_uid').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  documentJson: text('document_json').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const adminSettings = pgTable('admin_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

