// AC-7 audit (spec 05): a forbidden import into @cinema/bookings.
// dependency-cruiser must fail on it. This commit is never merged.
export { sql } from 'drizzle-orm';
