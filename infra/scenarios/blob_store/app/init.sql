-- Blob Store: metadata table for uploaded blobs
CREATE TABLE IF NOT EXISTS blobs (
    id          SERIAL PRIMARY KEY,
    key         TEXT NOT NULL UNIQUE,
    filename    TEXT NOT NULL,
    size_bytes  BIGINT NOT NULL DEFAULT 0,
    content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    s3_bucket   TEXT NOT NULL DEFAULT 'blobs',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_blobs_key ON blobs(key);
CREATE INDEX IF NOT EXISTS idx_blobs_created ON blobs(created_at);
