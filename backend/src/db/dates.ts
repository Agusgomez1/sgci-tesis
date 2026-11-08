import type { Pool, PoolClient } from 'pg';
import { BUSINESS_TIME_ZONE, validateDateRange } from '../shared/dates.ts';

/** Inclusive calendar days become [start, endExclusive) instants, including timezone transitions. */
export async function businessDayBounds(db: Pool | PoolClient, from: string, through: string) {
  validateDateRange(from, through);
  const { rows } = await db.query<{ start: Date; endExclusive: Date }>(`
    SELECT $1::date::timestamp AT TIME ZONE $3 AS start,
      ($2::date + 1)::timestamp AT TIME ZONE $3 AS "endExclusive"
  `, [from, through, BUSINESS_TIME_ZONE]);
  return rows[0]!;
}
