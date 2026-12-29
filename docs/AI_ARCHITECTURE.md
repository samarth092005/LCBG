# TradeVault — AI Architecture (Hybrid Cloud + Hugging Face Ready)

## Design Principle
**Rules decide, AI explains & drafts, Humans approve.**
- Zero write-back to SAP S21 (`GET` only).
- Zero automated bank emails.
- Financial math, dates, tolerances, and RBAC are always enforced by deterministic code.

## Provider-Agnostic Switch (`.env`)

| Mode | `.env` Settings | LLM | OCR (Vision) | Embeddings |
|---|---|---|---|---|
| **Cloud (Default · 0 GPU)** | `LLM_PROVIDER=gemini`<br>`GEMINI_API_KEY=...` | `gemini-2.5-flash` | `gemini-2.5-flash` (inline PDF/image) | `text-embedding-004` |
| **On-Prem / Hugging Face (Ollama or vLLM)** | `LLM_PROVIDER=ollama`<br>`OLLAMA_BASE_URL=http://localhost:11434` | `qwen2.5:7b-instruct` (or `llama3.1:8b`) | `qwen2.5vl:7b` | `bge-m3` / `bge-small-en-v1.5` |
| **Offline / CI Stub** | `LLM_PROVIDER=stub` | Deterministic stub | Stub | Local BM25 keyword search |

## Components
1. **Multimodal OCR (`POST /api/v1/documents/ocr-extract`)**
   - Extracts structured LC/BG/BOE/cancellation fields with per-field confidence (`HIGH`/`MEDIUM`/`LOW`).
   - Automatically flags `NEEDS_HUMAN_REVIEW` if any critical field is `LOW` confidence.
   - Auto-indexes extracted text into RAG.
2. **Hybrid RAG (`apps/api/src/rag.service.ts`)**
   - Local dev: `data/rag/index.json` (BM25-style keyword + optional cosine embeddings).
   - Production Postgres 16: `infra/db/rag_pgvector.sql` (`pgvector` HNSW cosine index).
   - Auto-indexes `config/rules.yaml`, `config/thresholds.yaml`, `config/reason_codes.yaml`, `config/bank_profiles/default_banks.yaml`, and core UCP 600 / URDG 758 / FEMA summaries.
   - Endpoints: `GET /rag/status`, `POST /rag/index`, `POST /rag/search`.
3. **Draft-Only Agents**
   - `POST /agents/ask` — multi-turn chat with RBAC scoping, DB + snapshot support, RAG sources, and citation verification (`verifyCitations`).
   - `POST /agents/closure-chase` — draft follow-up for overdue/expiring deals (`PENDING_APPROVAL`).
   - `POST /agents/recon-investigate` — draft root-cause investigation note using bank tariff/policy RAG (`PENDING_APPROVAL`).
4. **Evaluation Harness & Future Fine-Tuning**
   - `services/engine/tests/test_ai_eval_harness.py` — guardrails, prompt injection, LC extraction smoke eval, and LoRA JSONL exporter test.
   - `services/engine/lcbg_engine/agents/finetune_export.py` — exports **only human-verified** (`VERIFIED` + `verified_by`) records to Hugging Face JSONL format for future `Qwen2.5-VL-7B` / `Llama-3.1` LoRA training once 1,000+ reviewed documents exist.
