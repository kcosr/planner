-- Keep the original list selection fixed. A previous single tag was required.
CREATE TABLE view_tags (
 view TEXT NOT NULL REFERENCES views(id) ON DELETE CASCADE,
 tag TEXT NOT NULL REFERENCES tags(id) DEFERRABLE INITIALLY DEFERRED,
 PRIMARY KEY(view,tag)
) STRICT;
INSERT INTO view_tags SELECT id, tag FROM views WHERE tag IS NOT NULL;
ALTER TABLE views DROP COLUMN tag;
UPDATE views SET body=json_set(
    json_remove(body,'$.tag'),
    '$.exclude_lists',json_array(),
    '$.tags_all',json(CASE WHEN body->>'tag' IS NULL THEN '[]' ELSE json_array(body->>'tag') END),
    '$.tags_any',json_array(), '$.tags_none',json_array()
);

-- A browser may still have an inverse edit for a changed or deleted view.
-- Keep the other edits and the reminder overrides in the same receipt intact.
UPDATE receipts SET undo=json_set(undo,'$[0]',(
    SELECT json_group_array(json(CASE WHEN value->>'kind'='views' AND json_type(value,'$.value')='object'
        THEN json_set(json_remove(value,'$.value.tag'),
            '$.value.exclude_lists',json_array(),
            '$.value.tags_all',json(CASE WHEN value->>'$.value.tag' IS NULL THEN '[]'
                                        ELSE json_array(value->>'$.value.tag') END),
            '$.value.tags_any',json_array(), '$.value.tags_none',json_array())
        ELSE value END))
    FROM json_each(receipts.undo,'$[0]')
)) WHERE undo IS NOT NULL AND EXISTS (
    SELECT 1 FROM json_each(receipts.undo,'$[0]') WHERE value->>'kind'='views'
);
