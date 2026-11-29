-- Test data migration (spec 04 AC-12): marks one batch of probe rows.
UPDATE migration_probe SET flag = true WHERE id IN (SELECT id FROM migration_probe WHERE NOT flag ORDER BY id LIMIT $1)
