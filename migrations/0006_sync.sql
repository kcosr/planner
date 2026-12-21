-- Reminders can stay cached across non-scheduling changes. Seed the clock
-- from the current head when upgrading, or revision 1 before bootstrap.
CREATE TABLE alarm_clock (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    seq INTEGER NOT NULL CHECK(seq > 0)
) STRICT;
INSERT INTO alarm_clock VALUES (1, COALESCE((SELECT seq FROM meta), 1));
