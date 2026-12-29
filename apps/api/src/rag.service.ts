import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { AiService } from './ai.service';
import { getRepoRoot } from './common/python-runner';
import { PrismaService } from './prisma.service';

export interface RagChunk {
  id: string;
  source: string;
  docType: 'POLICY' | 'TARIFF' | 'RULE' | 'DEAL_DOC' | 'RESOLUTION';
  dealNo?: string;
  text: string;
  embedding?: number[];
  createdAt: string;
}

export interface RagHit {
  id: string;
  source: string;
  docType: RagChunk['docType'];
  dealNo?: string;
  text: string;
  score: number;
}

function tokenize(s: string): string[] {
  return (s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\-/.]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function cosineSim(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

function chunkText(text: string, maxChars = 750, overlap = 120): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const out: string[] = [];
  let start = 0;
  while (start < clean.length) {
    const end = Math.min(clean.length, start + maxChars);
    out.push(clean.slice(start, end).trim());
    if (end >= clean.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return out;
}

@Injectable()
export class RagService {
  private chunks: RagChunk[] = [];
  private loaded = false;

  private pgvectorChecked = false;
  private pgvectorAvailable = false;

  constructor(
    private readonly ai: AiService,
    private readonly prisma?: PrismaService,
  ) {}

  private async hasPgvector(): Promise<boolean> {
    if (!this.prisma?.isConnected) return false;
    if (this.pgvectorChecked) return this.pgvectorAvailable;
    this.pgvectorChecked = true;
    try {
      const rows = await this.prisma.$queryRaw<Array<{ exists: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM information_schema.tables WHERE table_name = 'document_chunks'
        ) AS exists
      `;
      this.pgvectorAvailable = Boolean(rows?.[0]?.exists);
    } catch {
      this.pgvectorAvailable = false;
    }
    return this.pgvectorAvailable;
  }

  private getIndexPath(): string {
    return path.join(getRepoRoot(), 'data', 'rag', 'index.json');
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    const p = this.getIndexPath();
    try {
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf-8'));
        if (Array.isArray(parsed)) {
          this.chunks = parsed as RagChunk[];
          return;
        }
      }
    } catch {
      // Rebuild index below
    }
    this.seedLocalKnowledgeSync();
  }

  private persist(): void {
    try {
      const p = this.getIndexPath();
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify(this.chunks, null, 2), 'utf-8');
    } catch {
      // Ignore read-only disk errors
    }
  }

  /** Indexes local repo trade-finance YAML configs and reference policies (zero external call). */
  seedLocalKnowledgeSync(): { indexed: number } {
    const root = getRepoRoot();
    const candidates: Array<{ file: string; source: string; docType: RagChunk['docType'] }> = [
      { file: path.join(root, 'config', 'rules.yaml'), source: 'config/rules.yaml', docType: 'RULE' },
      { file: path.join(root, 'config', 'thresholds.yaml'), source: 'config/thresholds.yaml', docType: 'POLICY' },
      { file: path.join(root, 'config', 'reason_codes.yaml'), source: 'config/reason_codes.yaml', docType: 'RULE' },
      { file: path.join(root, 'config', 'bank_profiles', 'default_banks.yaml'), source: 'config/bank_profiles/default_banks.yaml', docType: 'TARIFF' },
    ];
    const now = new Date().toISOString();
    const added: RagChunk[] = [];

    for (const c of candidates) {
      if (!fs.existsSync(c.file)) continue;
      const content = fs.readFileSync(c.file, 'utf-8');
      const parts = chunkText(content, 800, 100);
      parts.forEach((txt, idx) => {
        const id = crypto.createHash('sha256').update(`${c.source}:${idx}:${txt}`).digest('hex').slice(0, 16);
        added.push({ id, source: c.source, docType: c.docType, text: txt, createdAt: now });
      });
    }

    // Core trade-finance closure & regulatory reference snippets
    const refNotes: Array<{ source: string; docType: RagChunk['docType']; text: string }> = [
      {
        source: 'policy/ucp600_summary',
        docType: 'POLICY',
        text: 'UCP 600 Article 14: Banks examine documents on their face within 5 banking days following presentation. Presentation period defaults to 21 calendar days after shipment date unless the LC states otherwise, and never later than the expiry date.',
      },
      {
        source: 'policy/urdg758_bg_closure',
        docType: 'POLICY',
        text: 'URDG 758 BG Closure: A bank guarantee is not considered safely closed on expiry date alone. Require written cancellation/release confirmation from the issuing bank or beneficiary, and track the claim expiry window separately.',
      },
      {
        source: 'policy/fema_boe_tracking',
        docType: 'POLICY',
        text: 'FEMA / RBI Import LC & Export LC Compliance: For import LCs paid/settled, Bill of Entry (BOE) evidence must be tracked within regulatory timelines. For inland LCs, BOE does not apply.',
      },
      {
        source: 'policy/closure_checklist_c1_c5',
        docType: 'POLICY',
        text: 'TradeVault Closure Checklist (C1–C5): Unknown facts are treated as NOT done. Closing an issued BG requires bank cancellation advice or beneficiary release letter, original BG return where applicable, margin FD release confirmation, and FI GL tie-out.',
      },
    ];
    for (const r of refNotes) {
      const id = crypto.createHash('sha256').update(`${r.source}:${r.text}`).digest('hex').slice(0, 16);
      added.push({ id, source: r.source, docType: r.docType, text: r.text, createdAt: now });
    }

    // Dedupe by id while preserving any deal-specific OCR chunks already indexed
    const existingDealChunks = this.chunks.filter((ch) => ch.docType === 'DEAL_DOC' || ch.docType === 'RESOLUTION');
    const seen = new Set<string>();
    const merged: RagChunk[] = [];
    for (const ch of [...existingDealChunks, ...added]) {
      if (seen.has(ch.id)) continue;
      seen.add(ch.id);
      merged.push(ch);
    }
    this.chunks = merged;
    this.persist();
    return { indexed: added.length };
  }

  getStatus() {
    this.ensureLoaded();
    const byType: Record<string, number> = {};
    let embeddedCount = 0;
    for (const c of this.chunks) {
      byType[c.docType] = (byType[c.docType] || 0) + 1;
      if (c.embedding?.length) embeddedCount += 1;
    }
    return {
      totalChunks: this.chunks.length,
      embeddedChunks: embeddedCount,
      byType,
      backend: this.pgvectorAvailable ? 'pgvector' : 'json-local',
      pgvectorActive: this.pgvectorAvailable,
      indexPath: 'data/rag/index.json',
      pgvectorSchema: 'infra/db/rag_pgvector.sql',
    };
  }

  async indexDocument(input: {
    source: string;
    text: string;
    docType?: RagChunk['docType'];
    dealNo?: string;
    computeEmbeddings?: boolean;
    isSimulated?: boolean;
    userEmail?: string;
  }): Promise<{ added: number; total: number }> {
    this.ensureLoaded();
    const parts = chunkText(input.text);
    const docType = input.docType || 'DEAL_DOC';
    const now = new Date().toISOString();
    let added = 0;

    for (let i = 0; i < parts.length; i++) {
      const txt = parts[i];
      const id = crypto.createHash('sha256').update(`${input.source}:${input.dealNo || ''}:${i}:${txt}`).digest('hex').slice(0, 16);
      if (this.chunks.some((c) => c.id === id)) continue;
      const embedding = input.computeEmbeddings
        ? (await this.ai.embed(txt, { isSimulated: input.isSimulated, userEmail: input.userEmail })) || undefined
        : undefined;
      this.chunks.push({ id, source: input.source, docType, dealNo: input.dealNo, text: txt, embedding, createdAt: now });
      if (await this.hasPgvector()) {
        try {
          if (embedding?.length) {
            const vecLiteral = `[${embedding.join(',')}]`;
            await this.prisma!.$executeRawUnsafe(
              `INSERT INTO document_chunks (id, source, doc_type, deal_no, content, embedding)
               VALUES ($1, $2, $3, $4, $5, $6::vector)
               ON CONFLICT (id) DO UPDATE SET content = EXCLUDED.content, embedding = EXCLUDED.embedding`,
              id,
              input.source,
              docType,
              input.dealNo || null,
              txt,
              vecLiteral,
            );
          } else {
            await this.prisma!.$executeRawUnsafe(
              `INSERT INTO document_chunks (id, source, doc_type, deal_no, content)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (id) DO NOTHING`,
              id,
              input.source,
              docType,
              input.dealNo || null,
              txt,
            );
          }
        } catch {
          // Graceful fallback to local JSON index
        }
      }
      added += 1;
    }
    if (added > 0) this.persist();
    return { added, total: this.chunks.length };
  }

  async search(
    query: string,
    opts?: { topK?: number; dealNo?: string; useEmbeddings?: boolean; isSimulated?: boolean; userEmail?: string },
  ): Promise<RagHit[]> {
    this.ensureLoaded();
    const topK = opts?.topK ?? 4;
    const qTokens = tokenize(query);
    const qSet = new Set(qTokens);
    const dealNoUpper = (opts?.dealNo || '').toUpperCase();

    const hasEmbeddings = this.chunks.some((c) => Boolean(c.embedding?.length));
    const qVec = opts?.useEmbeddings && (hasEmbeddings || (await this.hasPgvector()))
      ? await this.ai.embed(query, { isSimulated: opts?.isSimulated, userEmail: opts?.userEmail })
      : null;

    // Fast path: PostgreSQL + pgvector HNSW cosine search when table & query embedding are available
    if (qVec?.length && (await this.hasPgvector())) {
      try {
        const vecLiteral = `[${qVec.join(',')}]`;
        const rows = await this.prisma!.$queryRawUnsafe<
          Array<{ id: string; source: string; doc_type: RagChunk['docType']; deal_no: string | null; content: string; sim: number }>
        >(
          `SELECT id, source, doc_type, deal_no, content,
                  1 - (embedding <=> $1::vector) AS sim
           FROM document_chunks
           WHERE embedding IS NOT NULL
             AND ($2::text IS NULL OR deal_no = $2::text OR deal_no IS NULL)
           ORDER BY embedding <=> $1::vector
           LIMIT $3`,
          vecLiteral,
          dealNoUpper || null,
          topK,
        );
        if (rows.length > 0) {
          return rows.map((r) => ({
            id: r.id,
            source: r.source,
            docType: r.doc_type,
            dealNo: r.deal_no || undefined,
            text: r.content,
            score: Math.round(Math.max(0, Number(r.sim || 0)) * 1000) / 1000,
          }));
        }
      } catch {
        // Fall through to local BM25 + cosine hybrid index
      }
    }

    const scored: RagHit[] = [];
    for (const c of this.chunks) {
      const cTokens = tokenize(`${c.source} ${c.dealNo || ''} ${c.text}`);
      if (cTokens.length === 0) continue;

      // Keyword overlap score (BM25-style length-normalized)
      let hits = 0;
      const cFreq = new Map<string, number>();
      for (const t of cTokens) cFreq.set(t, (cFreq.get(t) || 0) + 1);
      for (const qt of qSet) {
        const f = cFreq.get(qt) || 0;
        if (f > 0) hits += Math.min(2, 1 + Math.log1p(f));
      }
      const kwScore = qSet.size > 0 ? hits / Math.sqrt(qSet.size * Math.log2(2 + cTokens.length)) : 0;

      // Optional semantic cosine similarity
      const semScore = qVec && c.embedding ? Math.max(0, cosineSim(qVec, c.embedding)) : 0;

      // Exact deal boost
      const dealBoost = dealNoUpper && c.dealNo && c.dealNo.toUpperCase() === dealNoUpper ? 0.6 : 0;

      const score = (qVec ? 0.45 * kwScore + 0.55 * semScore : kwScore) + dealBoost;
      if (score > 0.05) {
        scored.push({
          id: c.id,
          source: c.source,
          docType: c.docType,
          dealNo: c.dealNo,
          text: c.text,
          score: Math.round(score * 1000) / 1000,
        });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK);
  }
}
