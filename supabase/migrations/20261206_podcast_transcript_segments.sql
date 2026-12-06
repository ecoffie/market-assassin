-- Timed transcript segments for every GovCon Giants podcast episode
--
-- Built 2026-12-06 so production can pull exact guest quotes WITH
-- timestamps ("find every guest who explains mentor-protege joint
-- ventures, and where in the episode they say it"). The May 2026 run
-- stored transcript_text only (response_format=text), so no episode had
-- timecodes.
--
-- Additive and idempotent: new columns are nullable, the new table is
-- separate, nothing existing is altered or dropped. Mindy's RAG chunks
-- (mindy_rag_chunks) are untouched by this migration.
--
-- Lifecycle of segment_status on podcast_transcription_jobs:
--   NULL (not yet segmented) -> 'in_progress' -> 'done' | 'failed'

ALTER TABLE podcast_transcription_jobs
  ADD COLUMN IF NOT EXISTS segment_status TEXT,
  ADD COLUMN IF NOT EXISTS segment_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS segment_error TEXT,
  ADD COLUMN IF NOT EXISTS segment_count INT,
  ADD COLUMN IF NOT EXISTS segments_provider TEXT,
  ADD COLUMN IF NOT EXISTS segmented_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS episode_published_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS podcast_transcription_jobs_segment_status_idx
  ON podcast_transcription_jobs (segment_status);

CREATE TABLE IF NOT EXISTS podcast_transcript_segments (
  id BIGSERIAL PRIMARY KEY,
  job_id UUID NOT NULL REFERENCES podcast_transcription_jobs(id) ON DELETE CASCADE,
  seg_index INT NOT NULL,
  start_s NUMERIC(9, 2) NOT NULL,
  end_s NUMERIC(9, 2) NOT NULL,
  text TEXT NOT NULL,
  tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', text)) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (job_id, seg_index)
);

CREATE INDEX IF NOT EXISTS podcast_transcript_segments_tsv_idx
  ON podcast_transcript_segments USING GIN (tsv);
CREATE INDEX IF NOT EXISTS podcast_transcript_segments_job_idx
  ON podcast_transcript_segments (job_id, seg_index);

ALTER TABLE podcast_transcript_segments ENABLE ROW LEVEL SECURITY;
-- No policies: service role only (same posture as podcast_transcription_jobs).

-- Search: returns each matching segment with one segment of context on
-- either side, the episode, and the timestamp. websearch syntax:
--   search_podcast_segments('"mentor protege" joint venture')
CREATE OR REPLACE FUNCTION search_podcast_segments(q TEXT, max_rows INT DEFAULT 50)
RETURNS TABLE (
  job_id UUID,
  episode_title TEXT,
  episode_url TEXT,
  episode_published_at TIMESTAMPTZ,
  seg_index INT,
  start_s NUMERIC,
  end_s NUMERIC,
  text TEXT,
  context_before TEXT,
  context_after TEXT,
  rank REAL
)
LANGUAGE sql STABLE
SET search_path = public
AS $$
  WITH hits AS (
    SELECT s.job_id, s.seg_index, s.start_s, s.end_s, s.text,
           ts_rank(s.tsv, websearch_to_tsquery('english', q)) AS rank
    FROM podcast_transcript_segments s
    WHERE s.tsv @@ websearch_to_tsquery('english', q)
    ORDER BY rank DESC
    LIMIT LEAST(GREATEST(max_rows, 1), 500)
  )
  SELECT h.job_id, j.episode_title, j.episode_url, j.episode_published_at,
         h.seg_index, h.start_s, h.end_s, h.text,
         (SELECT p.text FROM podcast_transcript_segments p
            WHERE p.job_id = h.job_id AND p.seg_index = h.seg_index - 1),
         (SELECT n.text FROM podcast_transcript_segments n
            WHERE n.job_id = h.job_id AND n.seg_index = h.seg_index + 1),
         h.rank
  FROM hits h
  JOIN podcast_transcription_jobs j ON j.id = h.job_id
  ORDER BY h.rank DESC;
$$;

REVOKE ALL ON FUNCTION search_podcast_segments(TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION search_podcast_segments(TEXT, INT) TO service_role;
