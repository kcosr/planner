-- Preserve custom field order and pins. URL starts under More options.
UPDATE settings
SET value = json_insert(value, '$.order[#]', 'url')
WHERE key = 'shared' OR key GLOB 'device/*/desktop' OR key GLOB 'device/*/phone';
