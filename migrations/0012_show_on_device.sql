-- Only agents explicitly granted the display tool keep it under its new name.
-- Custom tools are a set, so at most one array element matches per agent.
WITH granted AS (
    SELECT d.id, tool.fullkey AS path
    FROM devices AS d, json_each(d.grants, '$.tools') AS tool
    WHERE d.kind = 'agent' AND json_extract(d.grants, '$.preset') = 'custom'
        AND tool.value = 'show_view'
)
UPDATE devices SET grants = json_replace(devices.grants, granted.path, 'show_on_device')
FROM granted WHERE devices.id = granted.id;
