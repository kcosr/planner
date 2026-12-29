-- Saved views now set the Focus switch on selection. Keep each item's star.
UPDATE views SET body=json_set(json_remove(body,'$.focus'),
    '$.focus_on_open',CASE WHEN body->>'focus' THEN 'on' ELSE 'keep' END);

-- Undo can restore a deleted view or the definition before an edit.
UPDATE receipts SET undo=json_set(undo,'$[0]',(
    SELECT json_group_array(json(CASE WHEN value->>'kind'='views' AND json_type(value,'$.value')='object'
        THEN json_set(json_remove(value,'$.value.focus'),
            '$.value.focus_on_open',CASE WHEN value->>'$.value.focus' THEN 'on' ELSE 'keep' END)
        ELSE value END))
    FROM json_each(receipts.undo,'$[0]')
)) WHERE undo IS NOT NULL AND EXISTS (
    SELECT 1 FROM json_each(receipts.undo,'$[0]') WHERE value->>'kind'='views'
);
