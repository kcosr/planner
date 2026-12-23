-- An untimed series can skip its first date in favor of a detached entry
-- on that date. Enforce uniqueness of actual occurrences in validate_item,
-- and retain the database constraint between individual entries.
DROP INDEX one_day_entry;
CREATE UNIQUE INDEX one_day_entry ON plans(item,day)
    WHERE start IS NULL AND json_extract(body,'$.repeat') IS NULL;
