import { Body, Controller, ForbiddenException, ConflictException, Get, Headers, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { DataService } from './data.service';
import { renderDraftLetter } from './mail/templates';

const FINANCE_ROLES = new Set(['FINANCE', 'TREASURY_HEAD']);

const REPORTS_CATALOG = [
  { id: 'RP-01', name: 'BG register (issued)', audience: 'Treasury, CFO' },
  { id: 'RP-02', name: 'Received BG register', audience: 'Purchase, projects, treasury' },
  { id: 'RP-03', name: 'LC register', audience: 'Treasury, purchase' },
  { id: 'RP-04', name: 'Export LC register', audience: 'Sales, treasury' },
  { id: 'RP-05', name: 'Contingent liability statement', audience: 'Finance, auditors' },
  { id: 'RP-06', name: 'Limit utilisation', audience: 'Treasury head, CFO' },
  { id: 'RP-07', name: 'Cost of trade finance', audience: 'CFO, finance' },
  { id: 'RP-08', name: 'Maturity ladder', audience: 'Treasury, cash management' },
  { id: 'RP-09', name: 'Expiry ladder', audience: 'Treasury' },
  { id: 'RP-10', name: 'Overdue for closure', audience: 'Treasury head' },
  { id: 'RP-11', name: 'Money released', audience: 'CFO' },
  { id: 'RP-12', name: 'Extension and amendment log', audience: 'Treasury, audit' },
  { id: 'RP-13', name: 'Reconciliation break log', audience: 'Finance, audit' },
  { id: 'RP-14', name: 'Period tie-out (sign-off)', audience: 'Finance controller, auditors' },
  { id: 'RP-15', name: 'Commission audit', audience: 'Treasury head' },
  { id: 'RP-16', name: 'Invocation and claims', audience: 'CFO, legal' },
  { id: 'RP-17', name: 'BG by beneficiary / concentration', audience: 'CFO' },
  { id: 'RP-18', name: 'Data quality', audience: 'Treasury, admin' },
  { id: 'RP-19', name: 'Bill of Entry / realisation follow-up', audience: 'Treasury, compliance' },
  { id: 'RP-20', name: 'Audit pack (zip)', audience: 'Auditors' },
  { id: 'RP-21', name: 'Pipeline and sync log', audience: 'Admin' },
];

@ApiTags('Control Tower')
@Controller()
export class ApiController {
  constructor(private readonly data: DataService) {}

  private scopeInstruments(email?: string): any[] {
    const user = this.data.getUser(email);
    const all: any[] = this.data.dataset.instruments || [];
    if (user.role === 'BUSINESS' && user.profit_centers.length > 0) {
      return all.filter((i) => user.profit_centers.includes(i.profit_center));
    }
    return all;
  }

  @Get('dashboard/summary')
  getDashboard(@Headers('x-dev-user') email?: string, @Query('business') business?: string) {
    let insts = this.scopeInstruments(email);
    if (business && business !== 'All') insts = insts.filter((i) => i.business === business);
    const open = insts.filter((i) => i.status !== 'CLOSED' && i.status !== 'DATA_ISSUE' && i.direction === 'ISSUED');
    const bgs = open.filter((i) => i.kind === 'ISSUED_BG' || i.kind === 'SBLC');
    const lcs = open.filter((i) => i.kind.includes('LC'));
    const overdue = open.filter((i) => i.status === 'OVERDUE_FOR_CLOSURE');
    const closed = insts.filter((i) => i.status === 'CLOSED');
    const payDue = open.filter((i) => i.status === 'PAYMENT_DUE');
    const limits: any[] = this.data.dataset.bank_limits || [];
    const totals = limits.filter((l) => l.limit_type === 'TOTAL');
    const sumSanctioned = totals.reduce((a, b) => a + Number(b.sanctioned_inr || 0), 0);
    const sumUsed = totals.reduce((a, b) => a + Number(b.used_inr || 0), 0);
    const topSub = limits
      .filter((l) => l.limit_type !== 'TOTAL')
      .sort((a, b) => b.utilisation_pct - a.utilisation_pct)[0];
    const openBreaks = this.data.reconBreaks.filter((b) => b.status === 'OPEN' || b.status === 'IN_PROGRESS');

    const statusCounts: Record<string, number> = {};
    for (const i of insts) statusCounts[i.status] = (statusCounts[i.status] || 0) + 1;

    return {
      asOf: this.data.dataset.as_of,
      lastSyncAt: `${this.data.dataset.as_of}T01:07:12+05:30`,
      tiles: {
        openExposure: {
          lcCount: lcs.length,
          lcValueInr: lcs.reduce((a, b) => a + Number(b.amount_inr || 0), 0),
          bgCount: bgs.length,
          bgValueInr: bgs.reduce((a, b) => a + Number(b.amount_inr || 0), 0),
        },
        limitUsed: {
          overallPct: sumSanctioned > 0 ? Math.round((sumUsed / sumSanctioned) * 1000) / 10 : 0,
          topSubLimit: topSub ? { bank: topSub.bank_short, type: topSub.limit_type, pct: topSub.utilisation_pct } : null,
        },
        overdueForClosure: {
          count: overdue.length,
          valueInr: overdue.reduce((a, b) => a + Number(b.amount_inr || 0), 0),
          commissionWastedInr: overdue.reduce((a, b) => a + Number(b.commission_wasted_to_date || 0), 0),
        },
        moneyReleasedYtd: {
          limitInr: closed.reduce((a, b) => a + Number(b.amount_inr || 0), 0),
          marginInr: closed.reduce((a, b) => a + Number(b.required_margin_inr || 0), 0),
          yearlyCommissionInr: closed.reduce((a, b) => a + Number(b.amount_inr || 0) * Number(b.commission_rate || 0.012) * 1.18, 0),
        },
        reconciliation: {
          openBreaks: openBreaks.length,
          valueInr: openBreaks.reduce((a, b) => a + Math.abs(Number(b.diff_inr || 0)), 0),
          oldestDays: openBreaks.reduce((a, b) => Math.max(a, Number(b.age_days || 0)), 0),
        },
        paymentsDue30d: {
          count: payDue.length,
          valueInr: payDue.reduce((a, b) => a + Number(b.amount_inr || 0), 0),
        },
      },
      exposureByBank: (this.data.dataset.banks || []).map((b: any) => {
        const lc = limits.find((l) => l.bank_id === b.id && l.limit_type === 'LC');
        const bg = limits.find((l) => l.bank_id === b.id && l.limit_type === 'BG');
        return {
          bank: b.short_code,
          lcUsedInr: lc?.used_inr || 0,
          bgUsedInr: bg?.used_inr || 0,
          lcLimitInr: lc?.sanctioned_inr || 0,
          bgLimitInr: bg?.sanctioned_inr || 0,
        };
      }),
      statusMix: Object.entries(statusCounts)
        .map(([status, count]) => ({ status, count }))
        .sort((a, b) => b.count - a.count),
      todaysActions: this.data.alerts.filter((a) => a.status === 'OPEN').slice(0, 10),
    };
  }

  @Get('instruments')
  listInstruments(
    @Headers('x-dev-user') email?: string,
    @Query('status') status?: string,
    @Query('kind') kind?: string,
    @Query('bank') bank?: string,
    @Query('q') q?: string,
    @Query('dataIssue') dataIssue?: string,
  ) {
    let rows = this.scopeInstruments(email);
    if (status) rows = rows.filter((i) => status.split(',').includes(i.status));
    if (kind) rows = rows.filter((i) => kind.split(',').includes(i.kind));
    if (bank) rows = rows.filter((i) => i.bank_short === bank);
    if (dataIssue === 'true') rows = rows.filter((i) => i.data_issue);
    if (q) {
      const ql = q.toLowerCase();
      rows = rows.filter(
        (i) =>
          (i.deal_no || '').toLowerCase().includes(ql) ||
          (i.bank_ref_no || '').toLowerCase().includes(ql) ||
          (i.counterparty_name || '').toLowerCase().includes(ql),
      );
    }
    return { asOf: this.data.dataset.as_of, total: rows.length, rows };
  }

  @Get('instruments/:id')
  getInstrument(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    const inst = this.scopeInstruments(email).find((i) => String(i.id) === id || i.deal_no === id);
    if (!inst) throw new NotFoundException('Instrument not found');
    const bank = (this.data.dataset.banks || []).find((b: any) => b.id === inst.bank_id);
    return {
      ...inst,
      bank_name: bank?.name,
      bank_swift: bank?.swift_bic,
      alerts: this.data.alerts.filter((a) => a.deal_no === inst.deal_no),
      breaks: this.data.reconBreaks.filter((b) => b.deal_no === inst.deal_no),
      history: this.data.eventLog.filter((e) => e.entity_id === String(inst.id)),
    };
  }

  @Get('instruments/:id/postings')
  getPostings(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    const user = this.data.getUser(email);
    if (!FINANCE_ROLES.has(user.role)) {
      throw new ForbiddenException('FI postings and reference keys are restricted to FINANCE and TREASURY_HEAD');
    }
    return {
      instrumentId: id,
      postings: [
        { fi_doc_no: '510001024', fiscal_year: 2026, line_no: 1, gl_account: '460210', amount: 149589.04, currency: 'INR', tax_code: 'V1', posting_date: '2026-04-01', reference_key: `INTERNAL-${id}-001` },
        { fi_doc_no: '510001024', fiscal_year: 2026, line_no: 2, gl_account: '130510', amount: 13463.02, currency: 'INR', tax_code: 'V1', posting_date: '2026-04-01', reference_key: `INTERNAL-${id}-002` },
      ],
    };
  }

  @Patch('instruments/:id/portal-fields')
  patchPortalFields(@Param('id') id: string, @Body() body: any, @Headers('x-dev-user') email?: string) {
    const user = this.data.getUser(email);
    const inst = (this.data.dataset.instruments || []).find((i: any) => String(i.id) === id);
    if (!inst) throw new NotFoundException('Instrument not found');
    const allowed = ['claim_expiry_date', 'bank_ref_no', 'contract_end_date', 'margin_fd_no', 'bg_type', 'first_demand'];
    const before: any = {};
    const after: any = {};
    for (const k of allowed) {
      if (k in body) {
        before[k] = inst[k];
        inst[k] = body[k];
        after[k] = body[k];
      }
    }
    this.data.logEvent(user, 'PORTAL_FIELD_UPDATED', 'instrument', String(inst.id), before, after);
    return inst;
  }

  @Get('instruments/:id/draft-letter')
  getDraftLetter(@Param('id') id: string, @Query('type') type = 'CANCELLATION') {
    const inst = (this.data.dataset.instruments || []).find((i: any) => String(i.id) === id);
    if (!inst) throw new NotFoundException('Instrument not found');
    const bank = (this.data.dataset.banks || []).find((b: any) => b.id === inst.bank_id);
    return renderDraftLetter(type, inst, bank);
  }

  @Get('deals')
  getDeals(@Query('ref') ref?: string) {
    const all: any[] = this.data.dataset.instruments || [];
    const linked = ref ? all.filter((i) => (i.links || []).some((l: string) => l.includes(ref))) : all.filter((i) => (i.links || []).some((l: string) => l.startsWith('45000')));
    return { asOf: this.data.dataset.as_of, ref: ref || null, instruments: linked };
  }

  @Get('limits')
  getLimits() {
    return { asOf: this.data.dataset.as_of, banks: this.data.dataset.banks, limits: this.data.dataset.bank_limits };
  }

  @Post('limits/what-if')
  whatIf(@Body() body: { bankId: number; type: 'LC' | 'BG'; amountInr: number }) {
    const limits: any[] = this.data.dataset.bank_limits || [];
    const sub = limits.find((l) => l.bank_id === Number(body.bankId) && l.limit_type === body.type);
    const tot = limits.find((l) => l.bank_id === Number(body.bankId) && l.limit_type === 'TOTAL');
    const req = Number(body.amountInr || 0);
    const subHead = Number(sub?.headroom_inr || 0);
    const totHead = Number(tot?.headroom_inr || 0);
    const pass = subHead >= req && totHead >= req;
    const closable = (this.data.dataset.instruments || []).filter(
      (i: any) => i.bank_id === Number(body.bankId) && (i.status === 'OVERDUE_FOR_CLOSURE' || i.status === 'READY_TO_CLOSE'),
    );
    const suggestions: any[] = [];
    if (!pass && closable.length > 0) {
      suggestions.push({
        kind: 'CLOSE_OVERDUE',
        freesInr: closable.reduce((a: number, b: any) => a + Number(b.amount_inr || 0), 0),
        instruments: closable.map((c: any) => ({ deal_no: c.deal_no, bank_ref_no: c.bank_ref_no, amount_inr: c.amount_inr, status: c.status })),
      });
    }
    if (!pass) {
      for (const b of this.data.dataset.banks || []) {
        if (b.id === Number(body.bankId)) continue;
        const oSub = limits.find((l) => l.bank_id === b.id && l.limit_type === body.type);
        if (Number(oSub?.headroom_inr || 0) >= req) {
          suggestions.push({ kind: 'OTHER_BANK', bank: b.short_code, headroomInr: oSub.headroom_inr });
        }
      }
    }
    return { pass, headroomAfterSublimit: subHead - req, headroomAfterTotal: totHead - req, suggestions };
  }

  @Get('recon/summary')
  getReconSummary() {
    const open = this.data.reconBreaks.filter((b) => b.status === 'OPEN' || b.status === 'IN_PROGRESS');
    return { asOf: this.data.dataset.as_of, totalBreaks: this.data.reconBreaks.length, openBreaks: open.length, statements: this.data.dataset.statements?.length || 0 };
  }

  @Get('recon/breaks')
  getBreaks() {
    return { asOf: this.data.dataset.as_of, rows: this.data.reconBreaks };
  }

  @Post('recon/breaks/:id/note')
  noteBreak(@Param('id') id: string, @Body() body: { note: string }, @Headers('x-dev-user') email?: string) {
    const user = this.data.getUser(email);
    const brk = this.data.reconBreaks.find((b) => String(b.id) === id);
    if (!brk) throw new NotFoundException('Break not found');
    brk.note = body.note;
    brk.status = 'IN_PROGRESS';
    this.data.logEvent(user, 'BREAK_NOTE', 'recon_break', id, null, { note: body.note });
    return brk;
  }

  @Post('recon/breaks/:id/accept')
  acceptBreak(@Param('id') id: string, @Body() body: { reason: string }, @Headers('x-dev-user') email?: string) {
    const user = this.data.getUser(email);
    if (!FINANCE_ROLES.has(user.role)) throw new ForbiddenException('Only FINANCE or TREASURY_HEAD can accept breaks');
    const brk = this.data.reconBreaks.find((b) => String(b.id) === id);
    if (!brk) throw new NotFoundException('Break not found');
    brk.accepted_reason = body.reason;
    brk.status = 'ACCEPTED';
    this.data.logEvent(user, 'BREAK_ACCEPTED', 'recon_break', id, null, { reason: body.reason });
    return brk;
  }

  @Get('recon/signoffs')
  getSignoffs() {
    return { rows: this.data.signoffs };
  }

  @Post('recon/signoffs')
  createSignoff(@Body() body: { period: string }, @Headers('x-dev-user') email?: string) {
    const user = this.data.getUser(email);
    const maxInr = Number(this.data.settings.signoff_max_open_break_inr || 100000);
    const blocking = this.data.reconBreaks.filter((b) => b.status === 'OPEN' && Math.abs(Number(b.diff_inr || 0)) > maxInr);
    if (blocking.length > 0) {
      throw new ConflictException(`Cannot sign off ${body.period}: ${blocking.length} open break(s) exceed Rs 1 lakh`);
    }
    const row = { id: this.data.signoffs.length + 1, period: body.period, signed_by: user.name, signed_at: new Date().toISOString(), open_breaks: 0 };
    this.data.signoffs.push(row);
    this.data.logEvent(user, 'PERIOD_SIGNOFF', 'period_signoff', body.period, null, row);
    return row;
  }

  @Get('closure')
  getClosure(@Query('view') view = 'overdue') {
    const all: any[] = this.data.dataset.instruments || [];
    const filterMap: Record<string, string> = { overdue: 'OVERDUE_FOR_CLOSURE', ready: 'READY_TO_CLOSE', closed: 'CLOSED' };
    const status = filterMap[view] || 'OVERDUE_FOR_CLOSURE';
    const rows = all.filter((i) => i.status === status).sort((a, b) => (b.commission_wasted_to_date || 0) - (a.commission_wasted_to_date || 0));
    return { asOf: this.data.dataset.as_of, view, rows };
  }

  @Get('alerts')
  getAlerts() {
    return { asOf: this.data.dataset.as_of, rows: this.data.alerts };
  }

  @Post('alerts/:id/decision')
  decideAlert(@Param('id') id: string, @Body() body: { decision: string; note: string }, @Headers('x-dev-user') email?: string) {
    const user = this.data.getUser(email);
    const alert = this.data.alerts.find((a) => String(a.id) === id);
    if (!alert) throw new NotFoundException('Alert not found');
    alert.decision = body.decision;
    alert.decision_note = body.note;
    alert.status = 'ACTIONED';
    this.data.logEvent(user, 'ALERT_DECISION', 'alert', id, null, body);
    return alert;
  }

  @Get('reports')
  listReports() {
    return { asOf: this.data.dataset.as_of, catalog: REPORTS_CATALOG };
  }

  @Get('admin/users')
  getUsers() {
    return { rows: this.data.dataset.users || [] };
  }

  @Get('admin/settings')
  getSettings() {
    return this.data.settings;
  }

  @Get('admin/runs')
  getRuns() {
    return {
      rows: [
        { id: 1, as_of: this.data.dataset.as_of, source_mode: 'dummy', status: 'SUCCESS', rows_loaded: (this.data.dataset.instruments || []).length, finished_at: `${this.data.dataset.as_of}T01:07:12+05:30` },
      ],
    };
  }

  @Get('agents/proposals')
  getProposals() {
    return {
      enabled: this.data.settings.agents_enabled,
      rows: [
        { id: 1, agent: 'DOCUMENT', proposal_type: 'EXTRACTED_FIELDS', instrument: 'HDFC-BG-2026-0118', confidence: 0.88, guardrail_result: { overall: 'PASS' }, status: 'PENDING' },
      ],
    };
  }

  @Post('agents/ask')
  askAgent(@Body() body: { question: string }) {
    return {
      question: body.question,
      answer: 'Stub mode active (LLM_PROVIDER=stub). Review the Limits and Dashboard screens for live headroom and overdue exposure.',
      citations: [{ entity: 'limit_snapshot', id: 'latest' }],
    };
  }
}
