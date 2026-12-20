CREATE TABLE meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), epoch TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>0)) STRICT;
CREATE TABLE devices (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, registered TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('agent','device')), token_hash BLOB UNIQUE NOT NULL,
 web_hash BLOB UNIQUE, grants TEXT NOT NULL CHECK(json_valid(grants)),
 revoked TEXT
) STRICT;
CREATE TABLE codes(digest BLOB PRIMARY KEY, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0) STRICT;

-- Each record has its own identity and revision. Domain objects are serialized
-- once per changed record, with references and uniqueness checked by SQLite.
CREATE TABLE lists (
 id TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(json_extract(body,'$.id') IS id)
) STRICT;
CREATE TABLE tags (
 id TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(json_extract(body,'$.id') IS id)
) STRICT;
CREATE TABLE views (
 id TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(json_extract(body,'$.id') IS id),
 tag TEXT AS (json_extract(body,'$.tag')) REFERENCES tags(id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE items (
 id TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(json_extract(body,'$.id') IS id AND json_array_length(body,'$.plans')=0),
 home TEXT AS (json_extract(body,'$.list')) NOT NULL REFERENCES lists(id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE INDEX item_home ON items(home);
CREATE TABLE item_tags (
 item TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
 tag TEXT NOT NULL REFERENCES tags(id) DEFERRABLE INITIALLY DEFERRED, PRIMARY KEY(item,tag)
) STRICT;
CREATE INDEX by_tag ON item_tags(tag);
CREATE TABLE view_lists (
 view TEXT NOT NULL REFERENCES views(id) ON DELETE CASCADE,
 list TEXT NOT NULL REFERENCES lists(id) DEFERRABLE INITIALLY DEFERRED, PRIMARY KEY(view,list)
) STRICT;
CREATE TABLE plans (
 id TEXT PRIMARY KEY, item TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
 body TEXT NOT NULL CHECK(json_extract(body,'$.id') IS id),
 day TEXT AS (json_extract(body,'$.day')) NOT NULL,
 start INTEGER AS (json_extract(body,'$.start')) CHECK(start BETWEEN 0 AND 1439)
) STRICT;
CREATE INDEX by_item ON plans(item);
CREATE UNIQUE INDEX one_day_entry ON plans(item,day) WHERE start IS NULL;
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL CHECK(json_valid(value))) STRICT;

CREATE TABLE receipts (
 actor TEXT NOT NULL REFERENCES devices(id), op TEXT NOT NULL, input BLOB NOT NULL,
 authority BLOB NOT NULL, response TEXT NOT NULL CHECK(json_valid(response)),
 undo TEXT, seq INTEGER NOT NULL, PRIMARY KEY(actor,op)
) STRICT;
CREATE TABLE changes(
 seq INTEGER PRIMARY KEY, actor TEXT NOT NULL REFERENCES devices(id), op TEXT NOT NULL,
 action TEXT NOT NULL, at TEXT NOT NULL
) STRICT;
-- A removal remains visible even after the row itself is gone.
CREATE TABLE change_records(
 seq INTEGER NOT NULL REFERENCES changes(seq), kind TEXT NOT NULL, id TEXT NOT NULL,
 removed INTEGER NOT NULL CHECK(removed IN (0,1)), PRIMARY KEY(seq,kind,id)
) STRICT;
CREATE INDEX last_change ON change_records(kind,id,seq DESC);
