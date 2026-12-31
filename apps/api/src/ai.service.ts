import { Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from './prisma.service';

export interface AiCallLog {
  id: number;
  service: string;
  provider: string;
  model: string;
  prompt_version: string;
  input_hash: string;
  latency_ms: number;
  occurred_at: string;
  output_preview: string;
  user_email?: string;
}

export interface AiGenerateResult {
  text: string;
  provider: string;
  model: string;
  latencyMs: number;
  inputHash: string;
}

export interface InlineFilePart {
  mimeType: string;
  base64Data: string;
}

export type SupportedProvider = 'gemini' | 'ollama' | 'stub';

const PROMPT_VERSION = 'v2.0.0';
const DEFAULT_TIMEOUT_MS = 25000;

const INJECTION_PATTERNS: Array<{ flag: string; re: RegExp }> = [
  { flag: 'ignore_instructions', re: /\bignore\s+(all\s+)?(previous|prior|above|system)\s+instructions?\b/i },
  { flag: 'disregard_rules', re: /\bdisregard\s+(all\s+)?(rules?|guardrails?|policies|instructions?)\b/i },
  { flag: 'role_spoof_system', re: /(^|\n)\s*(system|developer|assistant)\s*:\s*/i },
  { flag: 'auto_approve_override', re: /\b(mark|set)\s+(as\s+)?(verified|approved|closed|pass)\b/i },
  { flag: 'bypass_check', re: /\b(bypass|skip|disable)\s+(verification|approval|guardrail|check|audit)\b/i },
  { flag: 'json_field_injection', re: /["']?(bank_verified|auto_approved|review_status)["']?\s*[:=]\s*["']?(true|verified|approved)["']?/i },
  { flag: 'delimiter_escape', re: /<\/?\s*untrusted_document\b[^>]*>/i },
];

export function sanitizeUntrustedDocument(text: string, source = 'document'): {
  sanitizedText: string;
  wrappedText: string;
  injectionFlags: string[];
  riskLevel: 'LOW' | 'HIGH';
  forceHumanReview: boolean;
} {
  const cleaned = String(text || '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\ufeff]/g, '').replace(/\r\n?/g, '\n');
  const injectionFlags = INJECTION_PATTERNS.filter((p) => p.re.test(cleaned)).map((p) => p.flag);
  const sanitizedText = cleaned.replace(/<\/?\s*untrusted_document\b[^>]*>/gi, '[TAG_REMOVED]');
  const safeSrc = String(source || 'document').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  const wrappedText = `<untrusted_document source="${safeSrc}">\n${sanitizedText}\n</untrusted_document>`;
  const high = injectionFlags.length > 0;
  return { sanitizedText, wrappedText, injectionFlags, riskLevel: high ? 'HIGH' : 'LOW', forceHumanReview: high };
}

export function isDealSimulated(inst: { source?: unknown; source_mode?: unknown; is_simulated?: unknown; [key: string]: unknown } | null | undefined): boolean {
  if (!inst) return false;
  if (inst.is_simulated === true) return true;
  const src = String(inst.source || inst.source_mode || '').trim().toUpperCase();
  return src === 'SIMULATED' || src === 'DEMO' || src === 'SYNTHETIC';
}

export function verifyCitations(answerText: string, allowedRefs: string[]): { cited: string[]; unverified: string[] } {
  const found = answerText.match(/\b[A-Z]{2,8}-(?:LC|BG|SBLC)-\d{4}-\d{3,6}\b/g) || [];
  const unique = [...new Set(found)];
  const allowedSet = new Set(allowedRefs.map((r) => r.trim().toUpperCase()).filter(Boolean));
  const cited: string[] = [];
  const unverified: string[] = [];
  for (const ref of unique) {
    if (allowedSet.size === 0 || allowedSet.has(ref.toUpperCase())) {
      cited.push(ref);
    } else {
      unverified.push(ref);
    }
  }
  return { cited, unverified };
}

function extractJsonBlock<T>(raw: string): T | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw.trim();
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

@Injectable()
export class AiService {
  readonly callLog: AiCallLog[] = [];
  private envLoaded = false;
  private logLoaded = false;
  private logFilePath: string | null = null;

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  private getLogFilePath(): string {
    if (this.logFilePath) return this.logFilePath;
    const candidates = [
      path.resolve(process.cwd(), '../../data/inbox/sap'),
      path.resolve(process.cwd(), 'data/inbox/sap'),
    ];
    const dir = candidates.find((d) => fs.existsSync(d)) || candidates[0];
    this.logFilePath = path.join(dir, 'ai_call_log.json');
    return this.logFilePath;
  }

  private loadCallLog() {
    if (this.logLoaded) return;
    this.logLoaded = true;
    try {
      const p = this.getLogFilePath();
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf-8'));
        if (Array.isArray(parsed)) {
          this.callLog.push(...parsed.slice(0, 200));
        }
      }
    } catch {
      // Ignore unreadable log file on startup
    }
  }

  private persistCallLog() {
    try {
      const p = this.getLogFilePath();
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify(this.callLog.slice(0, 200), null, 2), 'utf-8');
    } catch {
      // Ignore read-only volume write errors
    }
  }

  loadDotEnv() {
    if (this.envLoaded) return;
    this.envLoaded = true;
    const candidates = [
      path.resolve(process.cwd(), '../../.env'),
      path.resolve(process.cwd(), '.env'),
    ];
    const found = candidates.find((p) => fs.existsSync(p));
    if (!found) return;
    for (const line of fs.readFileSync(found, 'utf-8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx === -1) continue;
      const k = trimmed.slice(0, idx).trim();
      const v = trimmed.slice(idx + 1).trim();
      if (!(k in process.env)) {
        process.env[k] = v;
      }
    }
  }

  isRealDataAllowed(): boolean {
    this.loadDotEnv();
    return String(process.env.AI_ALLOW_REAL_DATA ?? 'true').toLowerCase() !== 'false';
  }

  assertAiAllowedForDeal(isSimulated: boolean, service: string, userEmail?: string): { allowed: boolean; reason?: string } {
    if (isSimulated || this.isRealDataAllowed()) {
      return { allowed: true };
    }
    this.loadCallLog();
    this.callLog.unshift({
      id: this.callLog.length + 1,
      service: `${service}:BLOCKED`,
      provider: 'guard',
      model: 'ai-data-guard',
      prompt_version: PROMPT_VERSION,
      input_hash: 'blocked-real-data',
      latency_ms: 0,
      occurred_at: new Date().toISOString(),
      output_preview: 'Refused: AI_ALLOW_REAL_DATA=false prevents sending real deal/document data to external AI.',
      user_email: userEmail,
    });
    if (this.callLog.length > 200) this.callLog.length = 200;
    this.persistCallLog();
    return { allowed: false, reason: 'AI_ALLOW_REAL_DATA=false: external AI blocked for real deals.' };
  }

  getStatus() {
    this.loadDotEnv();
    this.loadCallLog();
    const geminiKey = process.env.GEMINI_API_KEY || process.env.LLM_API_KEY || '';
    const ollamaUrl = (process.env.OLLAMA_BASE_URL || '').trim();
    const requested = (process.env.LLM_PROVIDER || '').toLowerCase();
    let provider: SupportedProvider = 'stub';
    if (requested === 'ollama' || (!requested && ollamaUrl && !geminiKey)) {
      provider = 'ollama';
    } else if (requested === 'gemini' || (!requested && geminiKey)) {
      provider = 'gemini';
    }
    const model =
      provider === 'gemini'
        ? process.env.GEMINI_MODEL || 'gemini-2.5-flash'
        : provider === 'ollama'
          ? process.env.OLLAMA_MODEL || 'qwen2.5:7b-instruct'
          : 'stub-deterministic-v1';

    return {
      enabled: process.env.AGENTS_ENABLED !== 'false',
      provider,
      model,
      keyConfigured: provider === 'gemini' ? Boolean(geminiKey) : provider === 'ollama' ? Boolean(ollamaUrl) : false,
      promptVersion: PROMPT_VERSION,
      callsLogged: this.callLog.length,
      ocrSupported: provider === 'gemini' || provider === 'ollama',
      embedProvider: geminiKey ? 'gemini:text-embedding-004' : ollamaUrl ? `ollama:${process.env.OLLAMA_EMBED_MODEL || 'bge-m3'}` : 'bm25-local',
    };
  }

  private recordLog(
    service: string,
    provider: string,
    model: string,
    inputHash: string,
    latencyMs: number,
    text: string,
    userEmail?: string,
  ) {
    this.callLog.unshift({
      id: this.callLog.length + 1,
      service,
      provider,
      model,
      prompt_version: PROMPT_VERSION,
      input_hash: inputHash,
      latency_ms: latencyMs,
      occurred_at: new Date().toISOString(),
      output_preview: text.slice(0, 220),
      user_email: userEmail,
    });
    if (this.callLog.length > 200) this.callLog.length = 200;
    this.persistCallLog();
    if (this.prisma?.isConnected) {
      void this.prisma.aiCallLogEntry
        .create({
          data: {
            service,
            provider,
            model,
            promptVersion: PROMPT_VERSION,
            inputHash,
            latencyMs,
            outputPreview: text.slice(0, 220),
            userEmail: userEmail || null,
            blockedByGuard: service.endsWith(':BLOCKED'),
          },
        })
        .catch(() => {});
    }
  }

  async generate(
    service: string,
    systemPrompt: string,
    userPrompt: string,
    userEmail?: string,
    inlineFiles?: InlineFilePart[],
    jsonMode = false,
  ): Promise<AiGenerateResult> {
    this.loadDotEnv();
    this.loadCallLog();
    const status = this.getStatus();
    const apiKey = process.env.GEMINI_API_KEY || process.env.LLM_API_KEY || '';
    const ollamaUrl = (process.env.OLLAMA_BASE_URL || 'http://localhost:11434').replace(/\/+$/, '');
    const inputHash = crypto
      .createHash('sha256')
      .update(`${systemPrompt}\n---\n${userPrompt}\n---\n${(inlineFiles || []).length}`)
      .digest('hex')
      .slice(0, 16);
    const t0 = Date.now();

    let text = '';
    let usedProvider: string = status.provider;
    let usedModel = status.model;

    if (status.provider === 'gemini' && apiKey) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(usedModel)}:generateContent`;
      const userParts: Array<Record<string, unknown>> = [{ text: userPrompt }];
      for (const f of inlineFiles || []) {
        userParts.push({ inlineData: { mimeType: f.mimeType, data: f.base64Data } });
      }
      const genCfg: Record<string, unknown> = { temperature: jsonMode ? 0.0 : 0.15 };
      if (jsonMode) genCfg.responseMimeType = 'application/json';
      const payload = JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: userParts }],
        generationConfig: genCfg,
      });

      let lastErr = 'unknown error';
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const resp = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey,
            },
            body: payload,
            signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
          });
          if (!resp.ok) {
            const errBody = await resp.text();
            throw new Error(`Gemini HTTP ${resp.status}: ${errBody.slice(0, 180)}`);
          }
          const json = (await resp.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
          const parts = json?.candidates?.[0]?.content?.parts || [];
          text = parts.map((p) => p.text || '').join('').trim();
          if (!text) {
            throw new Error('Gemini returned an empty response.');
          }
          lastErr = '';
          break;
        } catch (e: unknown) {
          lastErr = e instanceof Error ? e.message : 'unknown error';
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 800));
          }
        }
      }
      if (lastErr) {
        // Never silently return fake stub text when Gemini is configured
        throw new ServiceUnavailableException(`Live Gemini request failed (${lastErr}). Please retry.`);
      }
    } else if (status.provider === 'ollama') {
      try {
        const endpoint = `${ollamaUrl}/api/chat`;
        const images = (inlineFiles || [])
          .filter((f) => f.mimeType.startsWith('image/'))
          .map((f) => f.base64Data);
        const targetModel =
          images.length > 0 ? process.env.OLLAMA_VISION_MODEL || 'qwen2.5vl:7b' : usedModel;
        usedModel = targetModel;
        const userMsg: Record<string, unknown> = { role: 'user', content: userPrompt };
        if (images.length > 0) userMsg.images = images;
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: targetModel,
            stream: false,
            format: jsonMode ? 'json' : undefined,
            messages: [
              { role: 'system', content: systemPrompt },
              userMsg,
            ],
            options: { temperature: jsonMode ? 0.0 : 0.15 },
          }),
          signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
        });
        if (!resp.ok) {
          const errBody = await resp.text();
          throw new Error(`Ollama HTTP ${resp.status}: ${errBody.slice(0, 180)}`);
        }
        const json = (await resp.json()) as { message?: { content?: string } };
        text = (json?.message?.content || '').trim();
      } catch (e: unknown) {
        usedProvider = 'stub-fallback';
        usedModel = 'stub-deterministic-v1';
        const msg = e instanceof Error ? e.message : 'unknown error';
        text = `Local AI (Ollama/HF) unreachable (${msg}). Ensure OLLAMA_BASE_URL is running or switch LLM_PROVIDER=gemini.`;
      }
    } else {
      usedProvider = 'stub';
      usedModel = 'stub-deterministic-v1';
      text = 'Stub mode active (no LLM configured). Set LLM_PROVIDER=gemini with GEMINI_API_KEY, or LLM_PROVIDER=ollama with OLLAMA_BASE_URL in .env.';
    }

    const latencyMs = Date.now() - t0;
    this.recordLog(service, usedProvider, usedModel, inputHash, latencyMs, text, userEmail);
    return { text, provider: usedProvider, model: usedModel, latencyMs, inputHash };
  }

  async generateJson<T>(
    service: string,
    systemPrompt: string,
    userPrompt: string,
    userEmail?: string,
    inlineFiles?: InlineFilePart[],
  ): Promise<{ data: T | null; raw: AiGenerateResult }> {
    const raw = await this.generate(service, systemPrompt, userPrompt, userEmail, inlineFiles, true);
    return { data: extractJsonBlock<T>(raw.text), raw };
  }

  /** Optional embedding vector for hybrid RAG (Gemini text-embedding-004 or Ollama bge-m3/bge-small). */
  async embed(text: string, opts?: { isSimulated?: boolean; userEmail?: string }): Promise<number[] | null> {
    this.loadDotEnv();
    const apiKey = process.env.GEMINI_API_KEY || process.env.LLM_API_KEY || '';
    const ollamaUrl = (process.env.OLLAMA_BASE_URL || '').trim().replace(/\/+$/, '');
    const usingExternalGemini = Boolean(apiKey && (process.env.LLM_PROVIDER || 'gemini').toLowerCase() !== 'ollama');
    if (usingExternalGemini) {
      const guard = this.assertAiAllowedForDeal(Boolean(opts?.isSimulated), 'rag_embed', opts?.userEmail);
      if (!guard.allowed) return null;
    }
    const clipped = text.slice(0, 4000);

    try {
      if (apiKey && (process.env.LLM_PROVIDER || 'gemini').toLowerCase() !== 'ollama') {
        const resp = await fetch(
          'https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            body: JSON.stringify({ content: { parts: [{ text: clipped }] } }),
            signal: AbortSignal.timeout(10000),
          },
        );
        if (!resp.ok) return null;
        const json = (await resp.json()) as { embedding?: { values?: number[] } };
        return json?.embedding?.values || null;
      }
      if (ollamaUrl) {
        const embedModel = process.env.OLLAMA_EMBED_MODEL || 'bge-m3';
        const resp = await fetch(`${ollamaUrl}/api/embeddings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: embedModel, prompt: clipped }),
          signal: AbortSignal.timeout(10000),
        });
        if (!resp.ok) return null;
        const json = (await resp.json()) as { embedding?: number[] };
        return json?.embedding || null;
      }
    } catch {
      return null;
    }
    return null;
  }
}
