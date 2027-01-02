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

  private get headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = (process.env.ENGINE_SERVICE_TOKEN || '').trim();
    if (token) h['X-Engine-Token'] = token;
    return h;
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
        headers: this.headers,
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
        headers: this.headers,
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

  /** AR-2 / AR-3: Single rule runner over HTTP (zero duplicated TS rule logic). */
  async evaluateRules<T = { kind: string; results: Array<Record<string, unknown>> }>(
    kind: string,
    inputs: Record<string, unknown>,
  ): Promise<T> {
    if (this.baseUrl) {
      const resp = await fetch(`${this.baseUrl}/rules/evaluate`, {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify({ kind, inputs }),
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) {
        throw new Error(`Engine HTTP /rules/evaluate failed: ${resp.status}`);
      }
      return (await resp.json()) as T;
    }

    const script = [
      'import json, sys',
      'from lcbg_engine.config_engine import evaluate_config_rules',
      'p = json.load(sys.stdin)',
      'res = evaluate_config_rules(str(p.get("kind") or ""), p.get("inputs") or {})',
      'print(json.dumps({"kind": p.get("kind"), "results": [{"rule_id": r.rule_id, "status": r.status, "severity": r.severity, "message": r.message, "fix": r.fix} for r in res]}))',
    ].join('\n');
    return runPythonJson<T>(script, { kind, inputs }, 10000);
  }

  /** AR-2 / AR-3: Derive blockers from the canonical Python engine. */
  async deriveBlockers<T = { deal_no?: string; blockers: Array<Record<string, unknown>> }>(
    state: Record<string, unknown>,
  ): Promise<T> {
    if (this.baseUrl) {
      const resp = await fetch(`${this.baseUrl}/blockers`, {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify(state),
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) {
        throw new Error(`Engine HTTP /blockers failed: ${resp.status}`);
      }
      return (await resp.json()) as T;
    }

    const script = [
      'import json, sys',
      'from lcbg_engine.blockers import derive_blockers',
      's = json.load(sys.stdin)',
      'bs = derive_blockers(s)',
      'print(json.dumps({"deal_no": s.get("deal_no"), "blockers": [{"id": b.id, "deal_no": b.deal_no, "step": b.step, "rule_id": b.rule_id, "why": b.why, "whose_move": b.whose_move, "reason_code": b.reason_code, "days_waiting": b.days_waiting, "normal_days": b.normal_days, "severity": b.severity, "fix_types": b.fix_types, "status": "CLEARED" if b.cleared else "OPEN"} for b in bs]}))',
    ].join('\n');
    return runPythonJson<T>(script, state, 10000);
  }

  /** FND-04: Compute unified deal state via ENGINE_URL HTTP (no `spawn python` in CF Node container). */
  async buildDealState<T = Record<string, unknown>>(payload: {
    inst: Record<string, unknown>;
    as_of: string;
    blockers?: Array<Record<string, unknown>>;
    default_source?: string;
  }): Promise<T> {
    if (this.baseUrl) {
      const resp = await fetch(`${this.baseUrl}/deal-state`, {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) {
        throw new Error(`Engine HTTP /deal-state failed: ${resp.status}`);
      }
      return (await resp.json()) as T;
    }

    const script =
      'import json, sys; from datetime import date; from lcbg_engine.deal_state import build_deal_state; p=json.loads(sys.stdin.read()); print(json.dumps(build_deal_state(p["inst"], as_of=date.fromisoformat(p["as_of"]), blockers=p.get("blockers"), default_source=p.get("default_source","SAP"))))';
    return runPythonJson<T>(script, payload, 10000);
  }

  /** P1 (DAT-01): Fetch the exact 100 curated demo scenarios (S001-S100). */
  async getCuratedScenarios<T = { as_of: string; mode: string; count: number; instruments: Array<Record<string, unknown>> }>(): Promise<T> {
    if (this.baseUrl) {
      const resp = await fetch(`${this.baseUrl}/scenarios/100`, {
        method: 'GET',
        headers: this.headers,
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) {
        throw new Error(`Engine HTTP /scenarios/100 failed: ${resp.status}`);
      }
      return (await resp.json()) as T;
    }
    const script =
      'import json; from lcbg_engine.dummy.scenario_generator import generate_curated_scenarios; print(json.dumps(generate_curated_scenarios()))';
    return runPythonJson<T>(script, {}, 10000);
  }

  /** N-09 / AR-3: Portal-vs-SAP closure reconciliation check. */
  async reconcilePortalVsSap<T = { breaks: Array<Record<string, unknown>> }>(
    instruments: Array<Record<string, unknown>>,
  ): Promise<T> {
    if (this.baseUrl) {
      const resp = await fetch(`${this.baseUrl}/recon/portal-vs-sap`, {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify({ instruments }),
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) {
        throw new Error(`Engine HTTP /recon/portal-vs-sap failed: ${resp.status}`);
      }
      return (await resp.json()) as T;
    }

    const script = [
      'import json, sys',
      'from lcbg_engine.reconcile.engine import reconcile_portal_vs_sap',
      'p = json.load(sys.stdin)',
      'bs = reconcile_portal_vs_sap(p.get("instruments") or [])',
      'print(json.dumps({"breaks": [{"check_id": b.check_id, "break_type": b.break_type, "instrument_id": b.instrument_id, "bank_id": b.bank_id, "field": b.field, "sap_value": b.sap_value, "bank_value": b.bank_value, "diff_inr": str(b.diff_inr)} for b in bs]}))',
    ].join('\n');
    return runPythonJson<T>(script, { instruments }, 10000);
  }

  private async postJson<T>(path: string, body: Record<string, unknown>, timeoutMs = 10000): Promise<T> {
    if (!this.baseUrl) {
      throw new Error(`ENGINE_URL is not configured for ${path}`);
    }
    const resp = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      throw new Error(`Engine HTTP ${path} failed: ${resp.status}`);
    }
    return (await resp.json()) as T;
  }

  /** PW-3: Classify uploaded document text against declared slot. */
  async classifyDocument<T = Record<string, unknown>>(text: string, declaredSlot?: string): Promise<T> {
    return this.postJson<T>('/docs/classify', { text, declared_slot: declaredSlot });
  }

  /** PW-3: Cross-document LC checks (46A / invoice / BL / BoE). */
  async checkDocuments<T = Record<string, unknown>>(
    lc: Record<string, unknown>,
    docs: Array<Record<string, unknown>>,
    requiredDocTypes?: string[],
  ): Promise<T> {
    return this.postJson<T>('/docs/check', { lc, docs, required_doc_types: requiredDocTypes });
  }

  /** PW-3: Parse MT700 46A/47A required documents checklist. */
  async parseMt700_46a<T = Record<string, unknown>>(text: string): Promise<T> {
    return this.postJson<T>('/docs/parse-46a', { text });
  }

  /** PW-4: Intake rules (TRM matching, duplicate check, R02 legal name, 01/02 activities). */
  async evaluateIntake<T = Record<string, unknown>>(payload: {
    candidate: Record<string, unknown>;
    existing_deals: Array<Record<string, unknown>>;
    master_legal_name?: string;
    provided_name?: string;
    activities?: Array<Record<string, unknown>>;
  }): Promise<T> {
    return this.postJson<T>('/intake/check', payload);
  }

  /** PW-9: Deterministic UC orchestrator advance on clock or event. */
  async advanceCase<T = Record<string, unknown>>(deal: Record<string, unknown>, asOf: string, event?: string): Promise<T> {
    return this.postJson<T>('/agents/advance', { deal, as_of: asOf, event });
  }

  /** PW-9: Bank chase day 3/7/12 tracker. */
  async evaluateChase<T = Record<string, unknown>>(sentDate: string, asOf: string, replied = false): Promise<T> {
    return this.postJson<T>('/agents/chase', { sent_date: sentDate, as_of: asOf, replied });
  }

  /** PW-9: Blocker draft letter generator (human sends; never auto-sent). */
  async draftLetter<T = Record<string, unknown>>(payload: {
    blocker_type: string;
    deal: Record<string, unknown>;
    new_expiry_date?: string;
    extend_cost_inr?: number;
  }): Promise<T> {
    return this.postJson<T>('/agents/draft-letter', payload);
  }

  /** PW-10: Group queue items by who must act (BANK/COUNTERPARTY/OUR_TEAM/DATA). */
  async groupQueue<T = Record<string, Array<Record<string, unknown>>>>(
    items: Array<Record<string, unknown>>,
  ): Promise<T> {
    return this.postJson<T>('/agents/group-queue', { items });
  }

  /** PW-11: Month-end tie-out pack per bank with sign-off lock. */
  async getMonthEndPack<T = Record<string, unknown>>(payload: {
    bank_short: string;
    period: string;
    trm_total_inr: number;
    fi_total_inr: number;
    bank_total_inr: number;
    breaks?: Array<Record<string, unknown>>;
    signed_by?: string | null;
  }): Promise<T> {
    return this.postJson<T>('/reports/month-end-pack', payload);
  }

  /** PW-11: Schedule III / Ind AS 37 / Ind AS 109 / Ind AS 7 statutory notes. */
  async getStatutoryNotes<T = Record<string, unknown>>(
    deals: Array<Record<string, unknown>>,
    asOf: string,
  ): Promise<T> {
    return this.postJson<T>('/reports/statutory-notes', { deals, as_of: asOf });
  }

  /** PW-11: 90-day weekly usance maturity ladder. */
  async getMaturityLadder<T = Record<string, unknown>>(
    deals: Array<Record<string, unknown>>,
    asOf: string,
  ): Promise<T> {
    return this.postJson<T>('/reports/maturity-ladder', { deals, as_of: asOf });
  }

  /** PW-12: Partial drawings, IDPMS/EDPMS ageing, FX revaluation, linked PO & invocation flow. */
  async getP5CaseExtras<T = Record<string, unknown>>(payload: Record<string, unknown>): Promise<T> {
    return this.postJson<T>('/p5/case-extras', payload);
  }

  /** Deploy 1 §C: Canonical playbook card from config/playbooks.yaml. */
  async getSituation<T = Record<string, unknown>>(deal: Record<string, unknown>, asOf: string): Promise<T> {
    return this.postJson<T>('/situation', { deal, as_of: asOf });
  }
}
