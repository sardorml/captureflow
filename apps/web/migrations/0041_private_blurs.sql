-- Blurred recordings: viewers get a copy with the blurs painted in, and the
-- original moves to a key nobody was given (lib/recording/private-original.ts).
--   source_key          where the video is, when no longer at storage_key
--   originals_id        names the original's private objects: originals/<id>*
--   hide_due_at         set while the original still has to be moved; when to try next
--   safe_copy_json      the copy viewers get (lib/recording/safe-copy.ts)
--   safe_job_json       the latest attempt at making one
--   original_deleted_at when the owner deleted the original for good
ALTER TABLE recordings ADD COLUMN source_key TEXT;
ALTER TABLE recordings ADD COLUMN originals_id TEXT;
ALTER TABLE recordings ADD COLUMN hide_due_at INTEGER;
ALTER TABLE recordings ADD COLUMN safe_copy_json TEXT;
ALTER TABLE recordings ADD COLUMN safe_job_json TEXT;
ALTER TABLE recordings ADD COLUMN original_deleted_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_recordings_hide_due
  ON recordings (hide_due_at) WHERE hide_due_at IS NOT NULL;

UPDATE recordings SET hide_due_at = 0
 WHERE config_json LIKE '%"kind":"blur"%';

-- Objects a recording no longer uses, until they are out of storage and the CDN.
-- A key ending in / is everything under it.
CREATE TABLE IF NOT EXISTS stale_media (
  key        TEXT PRIMARY KEY,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
) STRICT;
