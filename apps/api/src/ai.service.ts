import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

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

const PROMPT_VERSION = 'v1.0.0';

@Injectable()
export class AiService {
  readonly callLog: AiCallLog[] = [];
  private envLoaded = false;
  private logLoaded = false;
  private logFilePath: string | null = null;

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

  private loadDotEnv() {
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

  getStatus() {
    this.loadDotEnv();
    this.loadCallLog();
    const key = process.env.GEMINI_API_KEY || process.env.LLM_API_KEY || '';
    const provider = (process.env.LLM_PROVIDER || (key ? 'gemini' : 'stub')).toLowerCase();
    const model = provider === 'gemini' ? (process.env.GEMINI_MODEL || 'gemini-2.5-flash') : 'stub-deterministic-v1';
    return {
      enabled: process.env.AGENTS_ENABLED !== 'false',
      provider,
      model,
      keyConfigured: Boolean(key),
      promptVersion: PROMPT_VERSION,
      callsLogged: this.callLog.length,
    };
  }

  async generate(
    service: string,
    systemPrompt: string,
    userPrompt: string,
    userEmail?: string,
  ): Promise<{ text: string; provider: string; model: string; latencyMs: number; inputHash: string }> {
    this.loadDotEnv();
    this.loadCallLog();
    const status = this.getStatus();
    const apiKey = process.env.GEMINI_API_KEY || process.env.LLM_API_KEY || '';
    const inputHash = crypto.createHash('sha256').update(`${systemPrompt}\n---\n${userPrompt}`).digest('hex').slice(0, 16);
    const t0 = Date.now();

    let text = '';
    let usedProvider = status.provider;
    let usedModel = status.model;

    if (status.provider === 'gemini' && apiKey) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(usedModel)}:generateContent`;
        const resp = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
            generationConfig: { temperature: 0.15 },
          }),
        });
        if (!resp.ok) {
          const errBody = await resp.text();
          throw new Error(`Gemini HTTP ${resp.status}: ${errBody.slice(0, 180)}`);
        }
        const json: any = await resp.json();
        const parts = json?.candidates?.[0]?.content?.parts || [];
        text = parts.map((p: any) => p.text || '').join('').trim();
      } catch (e: any) {
        usedProvider = 'stub-fallback';
        usedModel = 'stub-deterministic-v1';
        text = `AI temporarily fell back to stub (${e.message}). Please review the live data directly in the portal.`;
      }
    } else {
      usedProvider = 'stub';
      usedModel = 'stub-deterministic-v1';
      text = 'Stub mode active (no Gemini key configured). Set LLM_PROVIDER=gemini and GEMINI_API_KEY in .env to enable live answers.';
    }

    const latencyMs = Date.now() - t0;
    this.callLog.unshift({
      id: this.callLog.length + 1,
      service,
      provider: usedProvider,
      model: usedModel,
      prompt_version: PROMPT_VERSION,
      input_hash: inputHash,
      latency_ms: latencyMs,
      occurred_at: new Date().toISOString(),
      output_preview: text.slice(0, 220),
      user_email: userEmail,
    });
    if (this.callLog.length > 200) this.callLog.length = 200;
    this.persistCallLog();
    if (this.callLog.length > 200) this.callLog.length = 200;

    return { text, provider: usedProvider, model: usedModel, latencyMs, inputHash };
  }
}
