import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  telegramChatId: text('telegram_chat_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Refresh tokens are random strings; only their SHA-256 hash is stored,
 * so a database leak does not give anyone a usable session.
 * A rotated token keeps its row (revoked_at set) so that reuse can be detected.
 */
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('refresh_tokens_active_by_user_idx')
      .on(t.userId)
      .where(sql`${t.revokedAt} IS NULL`),
  ],
);

export const httpMethod = pgEnum('http_method', ['GET', 'HEAD']);
export const monitorStatus = pgEnum('monitor_status', ['unknown', 'up', 'down']);

export const monitors = pgTable(
  'monitors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    url: text('url').notNull(),
    method: httpMethod('method').notNull().default('GET'),
    intervalSec: integer('interval_sec').notNull().default(60),
    timeoutMs: integer('timeout_ms').notNull().default(10_000),
    expectedStatus: integer('expected_status').notNull().default(200),
    keyword: text('keyword'),
    isPaused: boolean('is_paused').notNull().default(false),
    // Scheduler state: when the next check is due and what the last checks said.
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }).notNull().defaultNow(),
    lastStatus: monitorStatus('last_status').notNull().default('unknown'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    consecutiveSuccesses: integer('consecutive_successes').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('monitors_user_created_idx').on(t.userId, t.createdAt),
    // Partial index for the scheduler query: active monitors ordered by due time.
    index('monitors_due_idx')
      .on(t.nextCheckAt)
      .where(sql`${t.isPaused} = false`),
  ],
);

/** One row per HTTP check. Raw rows are kept for 7 days, then only hourly aggregates remain. */
export const checks = pgTable(
  'checks',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    monitorId: uuid('monitor_id')
      .notNull()
      .references(() => monitors.id, { onDelete: 'cascade' }),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
    isUp: boolean('is_up').notNull(),
    statusCode: integer('status_code'),
    latencyMs: integer('latency_ms'),
    error: text('error'),
  },
  (t) => [index('checks_monitor_checked_idx').on(t.monitorId, t.checkedAt.desc())],
);

/**
 * Hourly roll-up of checks. Raw checks are deleted after 7 days; this table keeps
 * 30 days of uptime and latency history at a fraction of the size.
 */
export const checkStatsHourly = pgTable(
  'check_stats_hourly',
  {
    monitorId: uuid('monitor_id')
      .notNull()
      .references(() => monitors.id, { onDelete: 'cascade' }),
    hour: timestamp('hour', { withTimezone: true }).notNull(),
    total: integer('total').notNull(),
    failures: integer('failures').notNull(),
    p50Ms: integer('p50_ms'),
    p95Ms: integer('p95_ms'),
  },
  (t) => [primaryKey({ columns: [t.monitorId, t.hour] })],
);

/**
 * A period when a monitor was down. resolved_at is NULL while it is still open;
 * the partial unique index guarantees at most one open incident per monitor.
 */
export const incidents = pgTable(
  'incidents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    monitorId: uuid('monitor_id')
      .notNull()
      .references(() => monitors.id, { onDelete: 'cascade' }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    cause: text('cause'),
  },
  (t) => [
    uniqueIndex('incidents_one_open_per_monitor_idx')
      .on(t.monitorId)
      .where(sql`${t.resolvedAt} IS NULL`),
    index('incidents_monitor_started_idx').on(t.monitorId, t.startedAt.desc()),
  ],
);

export const statusPages = pgTable('status_pages', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  slug: text('slug').notNull().unique(),
  title: text('title').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Which monitors a status page shows, and in which order. */
export const statusPageMonitors = pgTable(
  'status_page_monitors',
  {
    statusPageId: uuid('status_page_id')
      .notNull()
      .references(() => statusPages.id, { onDelete: 'cascade' }),
    monitorId: uuid('monitor_id')
      .notNull()
      .references(() => monitors.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
  },
  (t) => [primaryKey({ columns: [t.statusPageId, t.monitorId] })],
);

export type User = typeof users.$inferSelect;
export type RefreshToken = typeof refreshTokens.$inferSelect;
export type Monitor = typeof monitors.$inferSelect;
export type Check = typeof checks.$inferSelect;
export type Incident = typeof incidents.$inferSelect;
export type CheckStatsHourly = typeof checkStatsHourly.$inferSelect;
export type StatusPage = typeof statusPages.$inferSelect;
