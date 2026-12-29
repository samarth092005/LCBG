-- Production RAG Schema for PostgreSQL 16 + pgvector
-- Run manually only when enabling vector search in PostgreSQL (local dev uses data/rag/index.json).

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS document_chunks (
  id              TEXT PRIMARY KEY,
  source          TEXT NOT NULL,
  doc_type        TEXT NOT NULL CHECK (doc_type IN ('POLICY', 'TARIFF', 'RULE', 'DEAL_DOC', 'RESOLUTION')),
  deal_no         TEXT NULL,
  profit_center   TEXT NULL,
  page_no         INT NULL,
  content         TEXT NOT NULL,
  -- 768 dims matches Gemini text-embedding-004 (use 1024 for BAAI/bge-m3 or 384 for BAAI/bge-small-en-v1.5)
  embedding       vector(768) NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_document_chunks_deal ON document_chunks (deal_no);
CREATE INDEX IF NOT EXISTS idx_document_chunks_type ON document_chunks (doc_type);
CREATE INDEX IF NOT EXISTS idx_document_chunks_pc   ON document_chunks (profit_center);

-- HNSW cosine index for fast semantic retrieval
CREATE INDEX IF NOT EXISTS idx_document_chunks_vec
  ON document_chunks USING hnsw (embedding vector_cosine_ops);
