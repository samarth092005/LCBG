import { Injectable } from '@nestjs/common';
import { runPythonJson } from './common/python-runner';

/**
 * AR-3 / SEC-10: Engine HTTP Client.
 * Prefers `ENGINE_URL` (e.g. http://engine:8001) to avoid fragile `python -c` spawns,
 * with transparent fallback to `runPythonJson` for local dev when no HTTP engine is running.
 */
@Injectable()
export class EngineClientService {
  private get baseUrl(): string {
    return (process.env.ENGINE_URL || '').trim().replace(/\/+$/, '');
  }

  async checkHealth(): Promise<{ ok: boolean; mode: 'http' | 'subprocess'; detail?: unknown }> {
    if (!this.baseUrl) {
      return { ok: true, mode: 'subprocess' };
    }
    try {
      const resp = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(3000) });
      if (!resp.ok) return { ok: false, mode: 'http', detail: `HTTP ${resp.status}` };
      return { ok: true, mode: 'http', detail: await resp.json() };
    } catch (e: unknown) {
      return { ok: false, mode: 'http', detail: e instanceof Error ? e.message : 'unreachable' };
    }
  }

  async evaluateGuardrails<T = Record<string, unknown>>(context: Record<string, unknown>): Promise<T> {
    if (this.baseUrl) {
      const resp = await fetch(`${this.baseUrl}/guardrails`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(context),
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) {
        throw new Error(`Engine HTTP /guardrails failed: ${resp.status}`);
      }
      return (await resp.json()) as T;
    }

    const script = [
      'import json, sys',
      'from datetime import date',
      'from lcbg_engine.agents.guardrails import evaluate_guardrails',
      'ctx = json.load(sys.stdin)',
      'for k in ("lc_end_date","latest_shipment_date","bg_end_date","contract_end_date","claim_expiry_date"):',
      '    v = ctx.get(k)',
      '    if isinstance(v, str) and len(v) >= 10:',
      '        try: ctx[k] = date.fromisoformat(v[:10])',
      '        except Exception: pass',
      'print(json.dumps(evaluate_guardrails(ctx)))',
    ].join('\n');
    return runPythonJson<T>(script, context, 10000);
  }

  async evaluateDailyExceptions<T = Record<string, unknown>>(
    deals: Array<Record<string, unknown>>,
    asOf: string,
  ): Promise<T> {
    if (this.baseUrl) {
      const resp = await fetch(`${this.baseUrl}/exceptions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deals, as_of: asOf }),
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) {
        throw new Error(`Engine HTTP /exceptions failed: ${resp.status}`);
      }
      return (await resp.json()) as T;
    }

    const script = [
      'import json, sys',
      'from datetime import date',
      'from lcbg_engine.exceptions import evaluate_daily_exceptions',
      'p = json.load(sys.stdin)',
      'as_of = date.fromisoformat(str(p.get("as_of"))[:10]) if p.get("as_of") else date.today()',
      'print(json.dumps({"as_of": as_of.isoformat(), "exceptions": evaluate_daily_exceptions(p.get("deals") or [], as_of)}))',
    ].join('\n');
    return runPythonJson<T>(script, { deals, as_of: asOf }, 10000);
  }
}
