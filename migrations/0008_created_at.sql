-- The change log has recorded every saved item since the first release, so its
-- earliest entry is when the server first stored that item. An imported item
-- was written on a phone at some unknown earlier time. Leave that one unknown.
CREATE TEMP TABLE captured AS
SELECT r.id, strftime('%Y-%m-%dT%H:%M:%fZ', c.at) AS at
FROM (SELECT id, min(seq) AS seq FROM change_records WHERE kind = 'items' GROUP BY id) r
JOIN changes c USING (seq)
WHERE c.action <> 'import';

UPDATE items SET body = json_set(body, '$.created_at', captured.at)
FROM captured WHERE captured.id = items.id;

-- Undo replaces the whole record. Keep the same time in a pending inverse.
UPDATE receipts SET undo = json_set(undo, '$[0]', (
    SELECT json_group_array(json(
        CASE WHEN captured.at IS NOT NULL AND json_type(edit.value, '$.value') = 'object'
            THEN json_set(edit.value, '$.value.created_at', captured.at)
            ELSE edit.value END) ORDER BY edit.key)
    FROM json_each(receipts.undo, '$[0]') AS edit
    LEFT JOIN captured ON edit.value ->> 'kind' = 'items' AND captured.id = edit.value ->> 'id'
)) WHERE undo IS NOT NULL;

DROP TABLE captured;
