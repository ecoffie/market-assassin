-- Timed transcript segments for every GovCon Giants podcast episode
--
-- Built 2026-12-06 so production can pull exact guest quotes WITH
-- timestamps ("find every guest who explains mentor-protege joint
-- ventures, and where in the episode they say it"). The May 2026 run
-- stored transcript_text only (response_format=text), so no episode had
-- timecodes.
--
-- Additive and idempotent: new columns are nullable, the new table is
-- separate, and the migration itself leaves existing data intact.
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
  ADD COLUMN IF NOT EXISTS claim_started_at TIMESTAMPTZ,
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
  CONSTRAINT podcast_transcript_segments_timestamp_bounds
    CHECK (start_s >= 0 AND end_s >= start_s AND end_s <= 9999999.99),
  UNIQUE (job_id, seg_index)
);

CREATE INDEX IF NOT EXISTS podcast_transcript_segments_tsv_idx
  ON podcast_transcript_segments USING GIN (tsv);
CREATE INDEX IF NOT EXISTS podcast_transcript_segments_job_idx
  ON podcast_transcript_segments (job_id, seg_index);

ALTER TABLE podcast_transcript_segments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.podcast_transcript_segments FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.podcast_transcript_segments_id_seq FROM PUBLIC, anon, authenticated, service_role;
-- Searches are invoker reads. Segment writes go through the definer function.
GRANT SELECT ON TABLE public.podcast_transcript_segments TO service_role;
GRANT USAGE ON SEQUENCE public.podcast_transcript_segments_id_seq TO service_role;

-- Finalize a claimed job in one transaction. With no transcript argument,
-- use the segments-only claim and touch only segment fields on the job.
CREATE OR REPLACE FUNCTION public.replace_podcast_segments(
  p_job_id UUID,
  p_expected_attempts INT,
  p_segments JSONB,
  p_provider TEXT,
  p_transcript_text TEXT DEFAULT NULL,
  p_provider_cost_usd NUMERIC DEFAULT NULL,
  p_rag_text TEXT DEFAULT NULL,
  p_rag_chunks TEXT[] DEFAULT NULL
)
RETURNS TABLE (segment_count INT, rag_chunk_count INT)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job public.podcast_transcription_jobs%ROWTYPE;
  v_document_id UUID;
  v_segment_count INT;
  v_rag_chunk_count INT := 0;
BEGIN
  SELECT j.* INTO v_job
  FROM public.podcast_transcription_jobs j
  WHERE j.id = p_job_id
    AND CASE WHEN p_transcript_text IS NULL THEN
      j.status = 'completed' AND j.segment_status = 'in_progress'
      AND j.segment_attempts = p_expected_attempts
    ELSE
      j.status = 'in_progress' AND j.attempts = p_expected_attempts
    END
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Podcast job % no longer has the expected claim', p_job_id
      USING ERRCODE = 'PPC01';
  END IF;

  IF (CASE WHEN jsonb_typeof(p_segments) = 'array' THEN jsonb_array_length(p_segments) ELSE 0 END) = 0 THEN
    RAISE EXCEPTION 'Podcast segments must be a nonempty array' USING ERRCODE = '22023';
  END IF;
  -- Check JSON types and bounds before NUMERIC(9, 2) can round the inputs.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_segments) AS s(value)
    WHERE CASE WHEN jsonb_typeof(s.value->'start') = 'number'
                AND jsonb_typeof(s.value->'end') = 'number'
                AND jsonb_typeof(s.value->'text') = 'string' THEN
      (s.value->>'start')::NUMERIC < 0
      OR (s.value->>'end')::NUMERIC < (s.value->>'start')::NUMERIC
      OR (s.value->>'end')::NUMERIC > 9999999.99
      OR s.value->>'text' !~ '[^[:space:]]'
    ELSE TRUE END
  ) THEN
    RAISE EXCEPTION 'Podcast segments must have numeric, ordered timestamps and nonempty text' USING ERRCODE = '22023';
  END IF;
  IF p_transcript_text !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'Podcast transcript must have nonempty text' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.podcast_transcript_segments WHERE job_id = p_job_id;
  INSERT INTO public.podcast_transcript_segments (job_id, seg_index, start_s, end_s, text)
  SELECT p_job_id, s.ordinality - 1, (s.value->>'start')::NUMERIC,
         (s.value->>'end')::NUMERIC, s.value->>'text'
  FROM jsonb_array_elements(p_segments) WITH ORDINALITY AS s(value, ordinality);
  GET DIAGNOSTICS v_segment_count = ROW_COUNT;

  IF p_transcript_text IS NULL THEN
    UPDATE public.podcast_transcription_jobs
    SET segment_status = 'done', segment_count = v_segment_count, segment_error = NULL,
        segments_provider = p_provider, segmented_at = NOW(), claim_started_at = NULL, updated_at = NOW()
    WHERE id = p_job_id;
  ELSE
    -- Keep feed notes, transcripts and existing chunks, including chunks on an empty document.
    SELECT d.id INTO v_document_id
    FROM public.mindy_rag_documents d
    WHERE d.source_path = v_job.source_path
      AND NOT COALESCE(d.full_text ~ '[^[:space:]]', FALSE)
    FOR UPDATE;

    IF v_document_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.mindy_rag_chunks c WHERE c.document_id = v_document_id
    ) THEN
      IF p_rag_text IS NULL OR COALESCE(cardinality(p_rag_chunks), 0) = 0 THEN
        RAISE EXCEPTION 'Missing podcast RAG text or chunks' USING ERRCODE = '22023';
      END IF;

      INSERT INTO public.mindy_rag_chunks (
        document_id, chunk_index, chunk_text, doc_type, doc_title, doc_top_level_folder,
        source_path, word_count, char_count
      )
      SELECT v_document_id, c.ordinality - 1, c.text, 'podcast_interview', v_job.episode_title,
             'govcon-giants-podcast', v_job.source_path, cardinality(regexp_split_to_array(c.text, '\s+')),
             char_length(c.text)
      FROM unnest(p_rag_chunks) WITH ORDINALITY AS c(text, ordinality);
      GET DIAGNOSTICS v_rag_chunk_count = ROW_COUNT;

      UPDATE public.mindy_rag_documents
      SET full_text = p_rag_text, text_length = char_length(p_rag_text),
          word_count = cardinality(regexp_split_to_array(p_rag_text, '\s+')),
          file_sha256 = encode(sha256(convert_to(p_rag_text, 'UTF8')), 'hex'),
          ingestion_status = 'extracted', updated_at = NOW()
      WHERE id = v_document_id;
    END IF;

    UPDATE public.podcast_transcription_jobs
    SET segment_status = 'done', segment_count = v_segment_count, segment_error = NULL,
        segments_provider = p_provider, segmented_at = NOW(),
        status = 'completed', transcript_text = p_transcript_text,
        transcript_chars = char_length(p_transcript_text), transcribed_at = NOW(),
        provider = p_provider, provider_cost_usd = p_provider_cost_usd,
        last_error = NULL, claim_started_at = NULL, updated_at = NOW()
    WHERE id = p_job_id;
  END IF;

  RETURN QUERY SELECT v_segment_count, v_rag_chunk_count;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_podcast_segments(UUID, INT, JSONB, TEXT, TEXT, NUMERIC, TEXT, TEXT[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_podcast_segments(UUID, INT, JSONB, TEXT, TEXT, NUMERIC, TEXT, TEXT[])
  TO service_role;

-- Search matches one segment at a time and returns its exact stored interval
-- plus one segment of context on either side. Phrases spanning two segments
-- do not match across that boundary. websearch syntax:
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

NOTIFY pgrst, 'reload schema';
