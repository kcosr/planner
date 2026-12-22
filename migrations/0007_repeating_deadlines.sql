-- A deadline's repeat rule replaces the monthly flag and its separate anchor.
-- Completions were not recorded before now, so each history starts empty.
-- Keep the original day of a deadline clipped by a shorter month. An anchor
-- missing or left over from another date follows the current deadline.
UPDATE items SET body=json_set(
    json_remove(body,'$.monthly','$.month_anchor'),
    '$.due_repeat',json(CASE WHEN body->>'monthly' AND body->>'due' IS NOT NULL THEN json_object(
        'every','monthly',
        'day',CASE WHEN min(body->>'month_anchor',
                COALESCE(CAST(strftime('%d',body->>'due','start of month','+1 month','-1 day') AS INTEGER),31)
            )=CAST(substr(body->>'due',9) AS INTEGER)
            THEN body->>'month_anchor' ELSE CAST(substr(body->>'due',9) AS INTEGER) END
    ) ELSE 'null' END),
    '$.completions',json_array()
);

-- Undo from before the upgrade restores a whole item. Keep the other edits and
-- the reminder overrides in the same receipt intact.
UPDATE receipts SET undo=json_set(undo,'$[0]',(
    SELECT json_group_array(json(CASE WHEN edit->>'kind'='items' AND json_type(edit,'$.value')='object'
        THEN json_set(json_remove(edit,'$.value.monthly','$.value.month_anchor'),
            '$.value.due_repeat',json(CASE WHEN body->>'monthly' AND body->>'due' IS NOT NULL THEN json_object(
                'every','monthly',
                'day',CASE WHEN min(body->>'month_anchor',
                        COALESCE(CAST(strftime('%d',body->>'due','start of month','+1 month','-1 day') AS INTEGER),31)
                    )=CAST(substr(body->>'due',9) AS INTEGER)
                    THEN body->>'month_anchor' ELSE CAST(substr(body->>'due',9) AS INTEGER) END
            ) ELSE 'null' END),
            '$.value.completions',json_array())
        ELSE edit END))
    FROM (SELECT value AS edit, value->'$.value' AS body FROM json_each(receipts.undo,'$[0]'))
)) WHERE undo IS NOT NULL AND EXISTS (
    SELECT 1 FROM json_each(receipts.undo,'$[0]') WHERE value->>'kind'='items'
);
