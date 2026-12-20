-- Preserve each device's existing choice when it gains the list-only option.
UPDATE settings
SET key = substr(key, 1, length(key) - length('folded')) || 'calendarPane',
    value = json_quote(CASE WHEN json_extract(value, '$') THEN 'Schedule' ELSE 'Both' END)
WHERE key GLOB 'device/*/folded';
