import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Db } from '../../db/client.js';
import { monitors, statusPageMonitors, statusPages, type StatusPage } from '../../db/schema.js';
import { AppError, errors } from '../../lib/errors.js';
import type { PublicStatus, StatusPageBody, UpdateStatusPageBody } from './schemas.js';

export const PUBLIC_CACHE_TTL_SECONDS = 30;
const cacheKey = (slug: string) => `pingwatch:status-page:${slug}`;
const UNIQUE_VIOLATION = '23505';

const slugTaken = () => new AppError(409, 'slug_taken', 'This slug is already used');
const notYourMonitors = () =>
  new AppError(422, 'unknown_monitors', 'Every monitor must exist and belong to you');

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code === UNIQUE_VIOLATION || e.cause?.code === UNIQUE_VIOLATION;
}

export function createStatusPagesService(db: Db, redis: Redis) {
  async function toResponse(page: StatusPage) {
    const links = await db
      .select({ monitorId: statusPageMonitors.monitorId })
      .from(statusPageMonitors)
      .where(eq(statusPageMonitors.statusPageId, page.id))
      .orderBy(asc(statusPageMonitors.position));
    return {
      id: page.id,
      slug: page.slug,
      title: page.title,
      monitorIds: links.map((l) => l.monitorId),
      createdAt: page.createdAt.toISOString(),
      updatedAt: page.updatedAt.toISOString(),
    };
  }

  async function findOwned(userId: string, id: string): Promise<StatusPage> {
    const page = await db.query.statusPages.findFirst({
      where: and(eq(statusPages.id, id), eq(statusPages.userId, userId)),
    });
    if (!page) throw errors.notFound('Status page');
    return page;
  }

  async function assertOwnsMonitors(userId: string, monitorIds: string[]): Promise<void> {
    const unique = [...new Set(monitorIds)];
    if (unique.length !== monitorIds.length) throw notYourMonitors();
    if (unique.length === 0) return;
    const owned = await db
      .select({ id: monitors.id })
      .from(monitors)
      .where(and(eq(monitors.userId, userId), inArray(monitors.id, unique)));
    if (owned.length !== unique.length) throw notYourMonitors();
  }

  async function replaceMonitors(tx: Db, pageId: string, monitorIds: string[]): Promise<void> {
    await tx.delete(statusPageMonitors).where(eq(statusPageMonitors.statusPageId, pageId));
    if (monitorIds.length > 0) {
      await tx
        .insert(statusPageMonitors)
        .values(
          monitorIds.map((monitorId, position) => ({ statusPageId: pageId, monitorId, position })),
        );
    }
  }

  return {
    async list(userId: string) {
      const pages = await db
        .select()
        .from(statusPages)
        .where(eq(statusPages.userId, userId))
        .orderBy(asc(statusPages.createdAt));
      return { items: await Promise.all(pages.map(toResponse)) };
    },

    async get(userId: string, id: string) {
      return toResponse(await findOwned(userId, id));
    },

    async create(userId: string, body: StatusPageBody) {
      await assertOwnsMonitors(userId, body.monitorIds);
      try {
        const page = await db.transaction(async (tx) => {
          const [created] = await tx
            .insert(statusPages)
            .values({ userId, slug: body.slug, title: body.title })
            .returning();
          await replaceMonitors(tx, created!.id, body.monitorIds);
          return created!;
        });
        return await toResponse(page);
      } catch (err) {
        if (isUniqueViolation(err)) throw slugTaken();
        throw err;
      }
    },

    async update(userId: string, id: string, body: UpdateStatusPageBody) {
      const current = await findOwned(userId, id);
      if (body.monitorIds) await assertOwnsMonitors(userId, body.monitorIds);
      try {
        const page = await db.transaction(async (tx) => {
          const [updated] = await tx
            .update(statusPages)
            .set({
              ...(body.slug !== undefined && { slug: body.slug }),
              ...(body.title !== undefined && { title: body.title }),
              updatedAt: new Date(),
            })
            .where(eq(statusPages.id, id))
            .returning();
          if (body.monitorIds) await replaceMonitors(tx, id, body.monitorIds);
          return updated!;
        });
        // Drop the public cache for the old and the new slug so changes show up at once.
        await redis.del(cacheKey(current.slug), cacheKey(page.slug));
        return await toResponse(page);
      } catch (err) {
        if (isUniqueViolation(err)) throw slugTaken();
        throw err;
      }
    },

    async remove(userId: string, id: string) {
      const page = await findOwned(userId, id);
      await db.delete(statusPages).where(eq(statusPages.id, id));
      await redis.del(cacheKey(page.slug));
    },

    /**
     * Public data for /status/:slug. Cached in Redis for 30 s: a popular status page
     * during an outage must not hammer the database. Monitor URLs are never exposed.
     */
    async getPublic(slug: string): Promise<PublicStatus> {
      const cached = await redis.get(cacheKey(slug));
      if (cached) return JSON.parse(cached) as PublicStatus;

      const page = await db.query.statusPages.findFirst({ where: eq(statusPages.slug, slug) });
      if (!page) throw errors.notFound('Status page');

      const result = await db.execute<{
        name: string;
        last_status: 'up' | 'down' | 'unknown';
        is_paused: boolean;
        total_24h: number;
        failures_24h: number;
        total_30d: number;
        failures_30d: number;
      }>(sql`
        SELECT m.name, m.last_status, m.is_paused,
          coalesce(sum(s.total) FILTER (WHERE s.hour > now() - interval '24 hours'), 0)::int AS total_24h,
          coalesce(sum(s.failures) FILTER (WHERE s.hour > now() - interval '24 hours'), 0)::int AS failures_24h,
          coalesce(sum(s.total), 0)::int AS total_30d,
          coalesce(sum(s.failures), 0)::int AS failures_30d
        FROM status_page_monitors spm
        JOIN monitors m ON m.id = spm.monitor_id
        LEFT JOIN check_stats_hourly s ON s.monitor_id = m.id AND s.hour > now() - interval '30 days'
        WHERE spm.status_page_id = ${page.id}
        GROUP BY m.id, spm.position
        ORDER BY spm.position
      `);

      const percent = (total: number, failures: number) =>
        total === 0 ? null : Math.round(((total - failures) / total) * 100_000) / 1000;
      const items = result.rows.map((r) => ({
        name: r.name,
        status: r.is_paused ? ('paused' as const) : r.last_status,
        uptime24h: percent(r.total_24h, r.failures_24h),
        uptime30d: percent(r.total_30d, r.failures_30d),
      }));

      const active = items.filter((m) => m.status !== 'paused' && m.status !== 'unknown');
      const down = active.filter((m) => m.status === 'down').length;
      const overall =
        active.length === 0
          ? 'unknown'
          : down === 0
            ? 'operational'
            : down === active.length
              ? 'down'
              : 'degraded';

      const data: PublicStatus = {
        title: page.title,
        overall,
        monitors: items,
        generatedAt: new Date().toISOString(),
      };
      await redis.set(cacheKey(slug), JSON.stringify(data), 'EX', PUBLIC_CACHE_TTL_SECONDS);
      return data;
    },
  };
}

export type StatusPagesService = ReturnType<typeof createStatusPagesService>;
