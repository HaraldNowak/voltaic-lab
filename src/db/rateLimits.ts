import { and, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { rateLimits } from './schema.ts';

export const SESSION_DAILY_LIMIT = 12;
export const IP_DAILY_LIMIT = 30;

export interface DailyQuotaSnapshot {
  utcDate: string;
  sessionUsed: number;
  ipUsed: number;
  sessionRemaining: number;
  ipRemaining: number;
  remaining: number;
  sessionLimit: number;
  ipLimit: number;
}

export function getUtcDateKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function buildSnapshot(utcDate: string, sessionUsed: number, ipUsed: number): DailyQuotaSnapshot {
  const sessionRemaining = Math.max(0, SESSION_DAILY_LIMIT - sessionUsed);
  const ipRemaining = Math.max(0, IP_DAILY_LIMIT - ipUsed);
  return {
    utcDate,
    sessionUsed,
    ipUsed,
    sessionRemaining,
    ipRemaining,
    remaining: Math.min(sessionRemaining, ipRemaining),
    sessionLimit: SESSION_DAILY_LIMIT,
    ipLimit: IP_DAILY_LIMIT,
  };
}

export async function getDailyQuota(
  sessionId: string,
  ipHash: string,
  now: Date = new Date(),
): Promise<DailyQuotaSnapshot> {
  const utcDate = getUtcDateKey(now);
  try {
    const rows = await db
      .select({
        limitType: rateLimits.limitType,
        identifier: rateLimits.identifier,
        requestCount: rateLimits.requestCount,
      })
      .from(rateLimits)
      .where(
        and(
          eq(rateLimits.utcDate, utcDate),
          sql`((${rateLimits.limitType} = 'session' AND ${rateLimits.identifier} = ${sessionId}) OR (${rateLimits.limitType} = 'ip' AND ${rateLimits.identifier} = ${ipHash}))`,
        ),
      );

    let sessionUsed = 0;
    let ipUsed = 0;
    for (const row of rows) {
      if (row.limitType === 'session' && row.identifier === sessionId) {
        sessionUsed = row.requestCount;
      } else if (row.limitType === 'ip' && row.identifier === ipHash) {
        ipUsed = row.requestCount;
      }
    }
    return buildSnapshot(utcDate, sessionUsed, ipUsed);
  } catch (error) {
    console.error('Database quota lookup failed:', error);
    throw new Error('Unable to check daily usage quota right now.', { cause: error });
  }
}

export type ConsumeQuotaResult =
  | { allowed: true; quota: DailyQuotaSnapshot }
  | { allowed: false; reason: 'session' | 'ip'; quota: DailyQuotaSnapshot };

/**
 * Atomically checks and increments both the session (max 12/day) and hashed IP (max 30/day)
 * counters inside a single PostgreSQL transaction so concurrent requests cannot bypass limits.
 */
export async function consumeDailyQuota(
  sessionId: string,
  ipHash: string,
  now: Date = new Date(),
): Promise<ConsumeQuotaResult> {
  const utcDate = getUtcDateKey(now);
  try {
    return await db.transaction(async (tx) => {
      // Ensure rows exist atomically without modifying existing counts
      await tx
        .insert(rateLimits)
        .values([
          { utcDate, limitType: 'session', identifier: sessionId, requestCount: 0 },
          { utcDate, limitType: 'ip', identifier: ipHash, requestCount: 0 },
        ])
        .onConflictDoNothing();

      // Lock both rows in deterministic order to avoid deadlocks under concurrency
      const sessionRows = await tx
        .select({ id: rateLimits.id, requestCount: rateLimits.requestCount })
        .from(rateLimits)
        .where(
          and(
            eq(rateLimits.utcDate, utcDate),
            eq(rateLimits.limitType, 'session'),
            eq(rateLimits.identifier, sessionId),
          ),
        )
        .for('update');

      const ipRows = await tx
        .select({ id: rateLimits.id, requestCount: rateLimits.requestCount })
        .from(rateLimits)
        .where(
          and(
            eq(rateLimits.utcDate, utcDate),
            eq(rateLimits.limitType, 'ip'),
            eq(rateLimits.identifier, ipHash),
          ),
        )
        .for('update');

      const sessionRow = sessionRows[0];
      const ipRow = ipRows[0];
      const sessionUsed = sessionRow?.requestCount ?? 0;
      const ipUsed = ipRow?.requestCount ?? 0;

      if (sessionUsed >= SESSION_DAILY_LIMIT) {
        return {
          allowed: false,
          reason: 'session',
          quota: buildSnapshot(utcDate, sessionUsed, ipUsed),
        };
      }
      if (ipUsed >= IP_DAILY_LIMIT) {
        return {
          allowed: false,
          reason: 'ip',
          quota: buildSnapshot(utcDate, sessionUsed, ipUsed),
        };
      }

      await tx
        .update(rateLimits)
        .set({
          requestCount: sql`${rateLimits.requestCount} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(rateLimits.id, sessionRow.id));

      await tx
        .update(rateLimits)
        .set({
          requestCount: sql`${rateLimits.requestCount} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(rateLimits.id, ipRow.id));

      return {
        allowed: true,
        quota: buildSnapshot(utcDate, sessionUsed + 1, ipUsed + 1),
      };
    });
  } catch (error) {
    console.error('Database quota update failed:', error);
    throw new Error('Unable to update daily usage quota right now.', { cause: error });
  }
}

/**
 * Refunds one consumed slot if the upstream AI generation failed with an error.
 */
export async function refundDailyQuota(
  sessionId: string,
  ipHash: string,
  utcDate: string,
): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await tx
        .update(rateLimits)
        .set({
          requestCount: sql`GREATEST(${rateLimits.requestCount} - 1, 0)`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(rateLimits.utcDate, utcDate),
            eq(rateLimits.limitType, 'session'),
            eq(rateLimits.identifier, sessionId),
          ),
        );

      await tx
        .update(rateLimits)
        .set({
          requestCount: sql`GREATEST(${rateLimits.requestCount} - 1, 0)`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(rateLimits.utcDate, utcDate),
            eq(rateLimits.limitType, 'ip'),
            eq(rateLimits.identifier, ipHash),
          ),
        );
    });
  } catch (error) {
    console.error('Database quota refund failed:', error);
  }
}
