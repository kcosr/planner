UPDATE settings SET value = json_insert(value, '$.order[#]', 'checklist')
WHERE key = 'shared' OR key GLOB 'device/*/desktop' OR key GLOB 'device/*/phone';
