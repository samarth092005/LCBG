import { Injectable, Optional } from '@nestjs/common';
import { isDealSimulated } from './ai.service';
import { normalizeGateName } from './common/blockers.util';
import { DataService, type DevUser } from './data.service';
import { EngineClientService } from './engine-client.service';

export interface AgentToolDefinition {
  name: string;
  description: string;
  readOnly: boolean;
  domains: Array<'LC' | 'BG' | 'RECON' | 'SHARED'>;
  parameters: Record<string, { type: string; required?: boolean; description: string }>;
}

export interface AgentToolExecution {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  durationMs: number;
  summary: string;
  data: unknown;
  error?: string;
}

export interface GuardrailRuleResult {
  rule_id: string;
  status: 'PASS' | 'BLOCK' | 'WARN' | 'HOLD';
  message: string;
}

export interface GuardrailEvalResult {
  overall: 'PASS' | 'BLOCK' | 'HOLD' | 'ERROR';
  rules: GuardrailRuleResult[];
  error?: string;
}

const FORBIDDEN_TOOL_SUBSTRINGS = ['sap_write', 'send_email', 'post_sap', 'delete_', 'mutat'];

export const AGENT_TOOL_DEFINITIONS: AgentToolDefinition[] = [
  {
    name: 'get_instrument',
    description: 'Fetch full details for a single LC, BG, or SBLC by deal number or bank reference number.',
    readOnly: true,
    domains: ['LC', 'BG', 'SHARED'],
    parameters: {
      ref: { type: 'string', required: true, description: 'Deal number or bank_ref_no' },
    },
  },
  {
    name: 'list_instruments',
    description: 'Query scoped LC/BG instruments with optional filters (kind, status, bank, expiring_within_days, limit).',
    readOnly: true,
    domains: ['LC', 'BG', 'SHARED'],
    parameters: {
      kind: { type: 'string', description: 'Filter by kind substring: LC, BG, SBLC, ISSUED_BG, RECEIVED_BG, etc.' },
      status: { type: 'string', description: 'Exact status e.g. OVERDUE_FOR_CLOSURE, EXPIRING_SOON, READY_TO_CLOSE' },
      bank: { type: 'string', description: 'Bank short code e.g. HDFC, ICICI, SBI, AXIS' },
      expiring_within_days: { type: 'number', description: 'Return open instruments ending within N days' },
      limit: { type: 'number', description: 'Max records to return (default 15, max 50)' },
    },
  },
  {
    name: 'get_bank_limits',
    description: 'Fetch sanctioned, used, headroom, and utilisation % for bank facility limits.',
    readOnly: true,
    domains: ['LC', 'BG', 'RECON', 'SHARED'],
    parameters: {
      bank: { type: 'string', description: 'Optional bank short code filter' },
      limit_type: { type: 'string', description: 'Optional bucket filter e.g. LC, BG, TOTAL' },
    },
  },
  {
    name: 'get_recon_breaks',
    description: 'Fetch reconciliation breaks between SAP TM, FI GL, and bank statements.',
    readOnly: true,
    domains: ['RECON', 'SHARED'],
    parameters: {
      status: { type: 'string', description: 'OPEN, RESOLVED, or ALL (default OPEN)' },
      bank: { type: 'string', description: 'Optional bank short code filter' },
      break_type: { type: 'string', description: 'Optional break type substring' },
      limit: { type: 'number', description: 'Max rows (default 20, max 50)' },
    },
  },
  {
    name: 'get_documents',
    description: 'List documents on file for a specific instrument.',
    readOnly: true,
    domains: ['LC', 'BG', 'SHARED'],
    parameters: {
      ref: { type: 'string', required: true, description: 'Deal number or bank_ref_no' },
    },
  },
  {
    name: 'get_blockers',
    description: 'List open operational blockers and next actions for a deal or across the portfolio.',
    readOnly: true,
    domains: ['LC', 'BG', 'SHARED'],
    parameters: {
      deal_no: { type: 'string', description: 'Optional deal number filter' },
      limit: { type: 'number', description: 'Max rows (default 15, max 50)' },
    },
  },
  {
    name: 'evaluate_guardrails',
    description: 'Run deterministic Python guardrails (G1–G11) against a proposed action context.',
    readOnly: true,
    domains: ['LC', 'BG', 'RECON', 'SHARED'],
    parameters: {
      context: { type: 'object', required: true, description: 'Guardrail evaluation context dict' },
    },
  },
  {
    name: 'create_proposal',
    description: 'Create a PENDING draft proposal for human approval (never modifies SAP or sends email).',
    readOnly: false,
    domains: ['LC', 'BG', 'RECON', 'SHARED'],
    parameters: {
      gate: { type: 'string', required: true, description: 'CREATION, EXTENSION, AMENDMENT, CANCELLATION, CLOSURE, etc.' },
      deal_no: { type: 'string', description: 'Linked deal number' },
      amount_inr: { type: 'number', description: 'Proposal amount in INR' },
      summary: { type: 'string', required: true, description: 'Concise rationale for human approver' },
    },
  },
];

export function assertSafeToolName(name: string): void {
  const low = String(name || '').toLowerCase();
  for (const bad of FORBIDDEN_TOOL_SUBSTRINGS) {
    if (low.includes(bad)) {
      throw new Error(`Forbidden tool blocked by safety registry: ${name}`);
    }
  }
  const exists = AGENT_TOOL_DEFINITIONS.some((t) => t.name === name);
  if (!exists) {
    throw new Error(`Unknown agent tool: ${name}`);
  }
}

@Injectable()
export class AgentToolsService {
  constructor(
    private readonly data: DataService,
    @Optional() private readonly engine?: EngineClientService,
  ) {}

  listTools(): AgentToolDefinition[] {
    return AGENT_TOOL_DEFINITIONS;
  }

  async evaluateGuardrails(context: Record<string, unknown>): Promise<GuardrailEvalResult> {
    try {
      const client = this.engine || new EngineClientService();
      const res = await client.evaluateGuardrails<GuardrailEvalResult>(context);
      return {
        overall: res.overall || 'PASS',
        rules: Array.isArray(res.rules) ? res.rules : [],
      };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Guardrail engine error';
      return {
        overall: 'ERROR',
        rules: [],
        error: msg,
      };
    }
  }

  async execute(toolName: string, args: Record<string, unknown>, user: DevUser): Promise<AgentToolExecution> {
    const t0 = Date.now();
    try {
      assertSafeToolName(toolName);
      const data = await this.dispatch(toolName, args || {}, user);
      return {
        tool: toolName,
        args: args || {},
        ok: true,
        durationMs: Date.now() - t0,
        summary: this.summarize(toolName, data),
        data,
      };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Tool execution failed';
      return {
        tool: toolName,
        args: args || {},
        ok: false,
        durationMs: Date.now() - t0,
        summary: `Error: ${msg}`,
        data: null,
        error: msg,
      };
    }
  }

  private async getScopedMapped(user: DevUser): Promise<Array<Record<string, any>>> {
    const raw = await this.data.getScopedInstruments(user);
    return raw.map((i) => this.data.mapInstrument(i) as unknown as Record<string, any>);
  }

  private async dispatch(toolName: string, args: Record<string, unknown>, user: DevUser): Promise<unknown> {
    switch (toolName) {
      case 'get_instrument': {
        const ref = String(args.ref || '').trim().toLowerCase();
        if (!ref) return null;
        const refCompact = ref.replace(/[-/\s]/g, '');
        const insts = await this.getScopedMapped(user);
        const found = insts.find((i) => {
          const d = String(i.deal_no || '').toLowerCase();
          const b = String(i.bank_ref_no || '').toLowerCase();
          return d === ref || b === ref || b.replace(/[-/\s]/g, '') === refCompact;
        });
        if (!found) return null;
        return this.compactInstrument(found);
      }

      case 'list_instruments': {
        const insts = await this.getScopedMapped(user);
        const kindFilter = String(args.kind || '').trim().toUpperCase();
        const statusFilter = String(args.status || '').trim().toUpperCase();
        const bankFilter = String(args.bank || '').trim().toUpperCase();
        const expiringDays = args.expiring_within_days != null ? Number(args.expiring_within_days) : null;
        const maxRows = Math.min(Math.max(Number(args.limit || 15), 1), 50);

        let rows = insts;
        if (kindFilter) {
          rows = rows.filter((i) => String(i.kind || '').toUpperCase().includes(kindFilter));
        }
        if (statusFilter) {
          rows = rows.filter((i) => String(i.status || '').toUpperCase() === statusFilter);
        }
        if (bankFilter) {
          rows = rows.filter((i) => String(i.bank_short || '').toUpperCase() === bankFilter);
        }
        if (expiringDays !== null && Number.isFinite(expiringDays)) {
          rows = rows.filter((i) => {
            if (String(i.status || '').toUpperCase() === 'CLOSED') return false;
            const dte = i.days_to_end;
            return typeof dte === 'number' && dte >= 0 && dte <= expiringDays;
          });
        }
        const totalMatching = rows.length;
        return {
          total: totalMatching,
          returned: Math.min(totalMatching, maxRows),
          items: rows.slice(0, maxRows).map((i) => this.compactInstrument(i)),
        };
      }

      case 'get_bank_limits': {
        const bankFilter = String(args.bank || '').trim().toUpperCase();
        const typeFilter = String(args.limit_type || '').trim().toUpperCase();
        let limits: Array<Record<string, any>> = [];
        if (this.data.useSnapshot) {
          limits = (this.data.getSnapshot().bank_limits || []) as Array<Record<string, any>>;
        } else {
          const rows = await this.data.prisma.limitSnapshot.findMany({
            include: { bank: true },
            orderBy: [{ asOf: 'desc' }, { utilisationPct: 'desc' }],
            take: 50,
          });
          limits = rows.map((r) => ({
            bank_short: r.bank?.shortCode || '',
            limit_type: r.limitType,
            sanctioned_inr: Number(r.sanctionedInr ?? 0),
            used_inr: Number(r.usedInr ?? 0),
            headroom_inr: Number(r.headroomInr ?? 0),
            utilisation_pct: Number(r.utilisationPct ?? 0),
          }));
        }
        if (bankFilter) limits = limits.filter((l) => String(l.bank_short || '').toUpperCase() === bankFilter);
        if (typeFilter) limits = limits.filter((l) => String(l.limit_type || '').toUpperCase() === typeFilter);
        return { total: limits.length, items: limits.slice(0, 25) };
      }

      case 'get_recon_breaks': {
        const statusFilter = String(args.status || 'OPEN').trim().toUpperCase();
        const bankFilter = String(args.bank || '').trim().toUpperCase();
        const typeFilter = String(args.break_type || '').trim().toUpperCase();
        const maxRows = Math.min(Math.max(Number(args.limit || 20), 1), 50);

        let breaks: Array<Record<string, any>> = [];
        if (this.data.useSnapshot) {
          breaks = (this.data.getSnapshot().recon_breaks || []) as Array<Record<string, any>>;
        } else {
          const rows = await this.data.prisma.reconBreak.findMany({
            include: { bank: true },
            orderBy: { openedAt: 'desc' },
            take: 100,
          });
          breaks = rows.map((r) => ({
            id: String(r.id),
            check_id: r.checkId,
            break_type: r.breakType,
            bank: r.bank?.shortCode || '',
            field: r.field,
            sap_value: r.sapValue,
            bank_value: r.bankValue,
            diff_inr: Number(r.diffInr ?? 0),
            status: r.status,
          }));
        }
        if (statusFilter && statusFilter !== 'ALL') {
          breaks = breaks.filter((b) => String(b.status || '').toUpperCase() === statusFilter);
        }
        if (bankFilter) {
          breaks = breaks.filter((b) => String(b.bank || '').toUpperCase() === bankFilter);
        }
        if (typeFilter) {
          breaks = breaks.filter((b) => String(b.break_type || '').toUpperCase().includes(typeFilter));
        }
        const total = breaks.length;
        const totalDiffInr = breaks.reduce((acc, b) => acc + Math.abs(Number(b.diff_inr || 0)), 0);
        return {
          total,
          total_abs_diff_inr: totalDiffInr,
          items: breaks.slice(0, maxRows),
        };
      }

      case 'get_documents': {
        const ref = String(args.ref || '').trim().toLowerCase();
        const insts = await this.getScopedMapped(user);
        const found = insts.find(
          (i) => String(i.deal_no || '').toLowerCase() === ref || String(i.bank_ref_no || '').toLowerCase() === ref,
        );
        if (!found) return { deal_no: ref, documents: [] };
        return {
          deal_no: found.deal_no,
          bank_ref_no: found.bank_ref_no,
          documents: found.docs || [],
          uploaded_documents: found.uploaded_documents || [],
        };
      }

      case 'get_blockers': {
        const dealFilter = String(args.deal_no || '').trim();
        const maxRows = Math.min(Math.max(Number(args.limit || 15), 1), 50);
        let blockers: Array<Record<string, any>> = [];
        if (this.data.useSnapshot) {
          blockers = ((this.data.getSnapshot().blockers || []) as Array<Record<string, any>>).filter(
            (b) => String(b.status || '').toUpperCase() !== 'RESOLVED',
          );
        } else {
          const rows = await this.data.prisma.blocker.findMany({
            where: { status: { not: 'RESOLVED' }, ...(dealFilter ? { dealNo: dealFilter } : {}) },
            take: maxRows,
          });
          blockers = rows.map((b) => ({
            id: b.id,
            deal_no: b.dealNo,
            step: b.step,
            rule_id: b.ruleId,
            why: b.why,
            whose_move: b.whoseMove,
            severity: b.severity,
            status: b.status,
          }));
        }
        if (dealFilter && this.data.useSnapshot) {
          blockers = blockers.filter((b) => String(b.deal_no || '') === dealFilter);
        }
        return { total: blockers.length, items: blockers.slice(0, maxRows) };
      }

      case 'evaluate_guardrails': {
        const context = (args.context || {}) as Record<string, unknown>;
        return this.evaluateGuardrails(context);
      }

      case 'create_proposal': {
        const gate = normalizeGateName(String(args.gate || 'CLOSURE'));
        const dealNo = args.deal_no ? String(args.deal_no) : null;
        const amountInr = Number(args.amount_inr || 0);
        const summary = String(args.summary || `${gate} draft proposal created by AI agent.`);
        const guardrails = await this.evaluateGuardrails({
          proposal_type: gate,
          request_amount_inr: amountInr || undefined,
          approver_role: user.role === 'APPROVER' ? 'CFO' : 'TREASURY',
        });
        const proposal = {
          id: `prop-${Date.now()}`,
          gate,
          agent: gate,
          deal_no: dealNo,
          amount_inr: amountInr,
          proposal_type: gate,
          summary,
          status: 'PENDING',
          guardrail_result: guardrails,
          created_by: user.email,
          created_at: new Date().toISOString(),
        };
        if (this.data.useSnapshot) {
          const snap = this.data.getSnapshot();
          snap.agent_proposals = [proposal, ...(snap.agent_proposals || [])].slice(0, 100);
          this.data.persistSnapshot();
          return { ok: true, proposal };
        }
        const created = await this.data.prisma.agentProposal.create({
          data: {
            agent: gate,
            proposalType: gate,
            payload: { summary, deal_no: dealNo, amount_inr: amountInr, created_by: user.email },
            guardrailResult: guardrails as any,
            status: 'PENDING',
          },
        });
        return { ok: true, proposal: { ...proposal, id: String(created.id) } };
      }

      default:
        throw new Error(`Unhandled tool: ${toolName}`);
    }
  }

  private compactInstrument(i: Record<string, any>): Record<string, any> {
    const envSource = String(process.env.SOURCE_MODE || '').trim().toLowerCase();
    const dealHasSource = Boolean(i.source || i.source_mode || i.is_simulated !== undefined);
    const simulated = dealHasSource
      ? isDealSimulated(i)
      : this.data.useSnapshot && (envSource === 'dummy' || envSource === 'simulated' || envSource === 'demo' || envSource === 'synthetic');
    return {
      id: i.id,
      deal_no: i.deal_no,
      bank_ref_no: i.bank_ref_no,
      kind: i.kind,
      status: i.status,
      bank: i.bank_short,
      counterparty: i.counterparty_name,
      amount_inr: i.amount_inr,
      currency: i.currency,
      required_margin_inr: i.required_margin_inr,
      start_date: i.start_date,
      end_date: i.end_date,
      claim_expiry_date: i.claim_expiry_date,
      maturity_date: i.maturity_date,
      days_to_end: i.days_to_end,
      days_overdue: i.days_overdue,
      commission_wasted_to_date: i.commission_wasted_to_date,
      docs: i.docs || [],
      source: i.source || i.source_mode || (simulated ? 'SIMULATED' : 'UNKNOWN'),
      is_simulated: simulated,
    };
  }

  private summarize(toolName: string, data: unknown): string {
    if (data == null) return 'No matching record found.';
    const d = data as Record<string, any>;
    switch (toolName) {
      case 'get_instrument':
        return `Found ${d.bank_ref_no || d.deal_no} (${d.kind}, ${d.status}).`;
      case 'list_instruments':
        return `Matched ${d.total} instruments (returned ${d.returned}).`;
      case 'get_bank_limits':
        return `Retrieved ${d.total} bank limit rows.`;
      case 'get_recon_breaks':
        return `Found ${d.total} recon breaks (abs diff INR ${Math.round(Number(d.total_abs_diff_inr || 0)).toLocaleString('en-IN')}).`;
      case 'get_documents':
        return `Found ${(d.documents || []).length} documents on file for ${d.deal_no}.`;
      case 'get_blockers':
        return `Found ${d.total} open blockers.`;
      case 'evaluate_guardrails':
        return `Guardrails overall: ${d.overall} (${(d.rules || []).length} rules evaluated).`;
      case 'create_proposal':
        return `Created PENDING proposal ${d.proposal?.id || ''} (guardrails: ${d.proposal?.guardrail_result?.overall || 'N/A'}).`;
      default:
        return 'Completed.';
    }
  }
}
