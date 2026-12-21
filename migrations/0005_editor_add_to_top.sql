-- Keep the user's pin choices and make Add to top available under More options.
UPDATE settings
SET value = json_insert(value, '$.order[#]', 'addToTop')
WHERE key = 'shared' OR key GLOB 'device/*/desktop' OR key GLOB 'device/*/phone';
