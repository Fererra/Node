-- Spec 04 PR 3, ADR-0007: bookings cancelled before PR 2 get
-- cancelled_at = created_at (the earliest possible time; the real one was
-- never recorded), one batch of $1 rows per run. No SKIP LOCKED.
UPDATE booking SET cancelled_at = created_at
WHERE id IN (SELECT id FROM booking WHERE status = 'CANCELLED' AND cancelled_at IS NULL LIMIT $1)
