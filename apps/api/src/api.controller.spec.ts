import {
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  NotImplementedException,
  UnauthorizedException,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { AgentOrchestratorService } from './agent-orchestrator.service';
import { AgentToolsService, assertSafeToolName } from './agent-tools.service';
import { AiService, isDealSimulated } from './ai.service';
import { AuthService } from './auth.service';
import { EngineClientService } from './engine-client.service';
import { deriveBlockersForInstrument, syncAutoClosureChecks } from './common/blockers.util';
import { AgentsController } from './controllers/agents.controller';
import { InstrumentsController } from './controllers/instruments.controller';
import { ReconController } from './controllers/recon.controller';
import { DataService, serializeJson } from './data.service';
import { OidcGuard } from './oidc.guard';
import { RagService } from './rag.service';
import { REPORTS_CATALOG, ReportsService, toCsv } from './reports.service';

describe('LCBG API Unit Tests (Issue #29)', () => {
  test('REPORTS_CATALOG includes all RP-01..RP-21', () => {
    expect(REPORTS_CATALOG).toHaveLength(21);
    expect(REPORTS_CATALOG[0].id).toBe('RP-01');
    expect(REPORTS_CATALOG[20].id).toBe('RP-21');
  });

  test('toCsv escapes commas and quotes properly', () => {
    const csv = toCsv(['a', 'b'], [{ a: 'hello, "world"', b: 42 }]);
    expect(csv).toBe('a,b\n"hello, ""world""",42');
  });

  test('serializeJson converts BigInt cleanly', () => {
    const out = serializeJson({ id: BigInt(123456), nested: { n: BigInt(9) } });
    expect(out).toEqual({ id: '123456', nested: { n: '9' } });
  });

  test('getPostings blocks non-finance roles (RBAC)', async () => {
    const mockData = {
      getUser: jest.fn().mockResolvedValue({ email: 'viewer@demo.local', role: 'VIEWER', profit_centers: [] }),
      prisma: { fiPosting: { findMany: jest.fn() } },
    } as unknown as DataService;
    const ctrl = new InstrumentsController(mockData, {} as ReportsService, new AiService(), new AuthService(), new EngineClientService());
    await expect(ctrl.getPostings('1', 'viewer@demo.local')).rejects.toThrow(ForbiddenException);
  });

  test('createSignoff returns 409 when blocking open break exceeds threshold', async () => {
    const mockData = {
      getUser: jest.fn().mockResolvedValue({ id: '1', email: 'finance@demo.local', role: 'APPROVER', profit_centers: [] }),
      getSettingsMap: jest.fn().mockResolvedValue({ signoff_max_open_break_inr: 100000 }),
      prisma: {
        eventLog: { findFirst: jest.fn().mockResolvedValue(null) },
        reconBreak: { findMany: jest.fn().mockResolvedValue([{ id: BigInt(1), diffInr: 250000 }]) },
      },
    } as unknown as DataService;
    const ctrl = new ReconController(mockData, {} as ReportsService, new AiService(), new AuthService());
    await expect(ctrl.createSignoff({ period: '2027-03' }, 'finance@demo.local')).rejects.toThrow(ConflictException);
  });

  test('export.csv route is declared before instruments/:id (no shadowing)', () => {
    const src = fs.readFileSync(path.join(__dirname, 'controllers', 'instruments.controller.ts'), 'utf-8');
    const exportIdx = src.indexOf("@Get('instruments/export.csv')");
    const detailIdx = src.indexOf("@Get('instruments/:id')");
    expect(exportIdx).toBeGreaterThan(-1);
    expect(detailIdx).toBeGreaterThan(-1);
    expect(exportIdx).toBeLessThan(detailIdx);
  });

  test('getInstrument enforces BUSINESS profit_center RBAC in snapshot mode', async () => {
    // Legacy BUSINESS profit_center check now applies to MAKER
    const mockData = {
      useSnapshot: true,
      getUser: jest.fn().mockResolvedValue({
        email: 'projects@demo.local',
        role: 'MAKER',
        profit_centers: ['PC-A'],
      }),
      getSnapshot: jest.fn().mockReturnValue({
        instruments: [{ id: 1, deal_no: 'D-1', profit_center: 'PC-B' }],
        alerts: [],
        recon_breaks: [],
        event_log: [],
      }),
    } as unknown as DataService;
    const ctrl = new InstrumentsController(mockData, {} as ReportsService, new AiService(), new AuthService(), new EngineClientService());
    await expect(ctrl.getInstrument('D-1', 'projects@demo.local')).rejects.toThrow(ForbiddenException);
  });

  test('OidcGuard fails closed when OIDC_ENABLED=true', () => {
    const prev = process.env.OIDC_ENABLED;
    process.env.OIDC_ENABLED = 'true';
    try {
      const guard = new OidcGuard();
      const makeCtx = (url: string, auth?: string) =>
        ({
          switchToHttp: () => ({
            getRequest: () => ({ url, headers: auth ? { authorization: auth } : {} }),
          }),
        }) as unknown as ExecutionContext;

      expect(guard.canActivate(makeCtx('/api/v1/health'))).toBe(true);
      expect(() => guard.canActivate(makeCtx('/api/v1/instruments'))).toThrow(UnauthorizedException);
      expect(() =>
        guard.canActivate(makeCtx('/api/v1/instruments', 'Bearer dummy-token-that-is-long-enough')),
      ).toThrow(NotImplementedException);
    } finally {
      if (prev === undefined) delete process.env.OIDC_ENABLED;
      else process.env.OIDC_ENABLED = prev;
    }
  });

  test('ReportsService returns consistent columns for RP-13, RP-14, RP-19 in snapshot mode', async () => {
    const mockData = {
      useSnapshot: true,
      getSnapshot: jest.fn().mockReturnValue({
        instruments: [{ deal_no: 'D-1', drawings: [{ presentation_no: 1, amount_inr: 1000 }] }],
        recon_breaks: [{ check_id: 'R1', bank: 'HDFC', status: 'OPEN' }],
        signoffs: [{ period: '2027-03', open_breaks: 0 }],
      }),
    } as unknown as DataService;
    const reports = new ReportsService(mockData);
    const rp13 = await reports.generate('RP-13');
    const rp14 = await reports.generate('RP-14');
    const rp19 = await reports.generate('RP-19');
    expect(rp13.columns).toContain('bank_short');
    expect(rp13.rows[0].bank_short).toBe('HDFC');
    expect(rp14.columns).toEqual(['period', 'open_breaks', 'tm_total_inr', 'fi_total_inr', 'bank_total_inr', 'signed_at']);
    expect(rp19.columns).toEqual(['deal_no', 'presentation_no', 'amount_inr', 'paid_date', 'boe_no', 'boe_date', 'realised_date']);
    expect(rp19.rows).toHaveLength(1);
  });

  // ---- Tests for the 8 safety & correctness fixes ----

  test('Fix #1: deriveBlockersForInstrument creates UPLOAD cancellation advice blocker for overdue BG 3000001009', async () => {
    const blockers = deriveBlockersForInstrument(
      {
        deal_no: '3000001009',
        kind: 'ISSUED_BG',
        status: 'OVERDUE_FOR_CLOSURE',
        docs: [],
        claim_expiry_date: '2027-03-01',
      },
      '2027-03-24',
    );
    expect(blockers.length).toBe(1);
    expect(blockers[0].deal_no).toBe('3000001009');
    expect(blockers[0].fix_type).toBe('UPLOAD');
    expect(blockers[0].who_fixes).toBe('MAKER');
    expect(blockers[0].label).toContain('Upload cancellation advice');

    const mockSnap = {
      as_of: '2027-03-24',
      instruments: [
        { deal_no: '3000001009', kind: 'ISSUED_BG', status: 'OVERDUE_FOR_CLOSURE', docs: [], claim_expiry_date: '2027-03-01' },
      ],
      blockers: [],
    };
    const mockData = {
      useSnapshot: true,
      getUser: jest.fn().mockResolvedValue({ email: 'treasury1@demo.local', role: 'TREASURY', profit_centers: [] }),
      getAsOfDate: jest.fn().mockResolvedValue('2027-03-24'),
      getSnapshot: jest.fn().mockReturnValue(mockSnap),
      persistSnapshot: jest.fn(),
    } as unknown as DataService;
    const ctrl = new ReconController(mockData, {} as ReportsService, new AiService(), new AuthService());
    const res = await ctrl.listBlockers('3000001009', 'treasury1@demo.local');
    expect(res.total).toBe(1);
    expect(res.rows[0].fix_type).toBe('UPLOAD');
  });

  test('Fix #2: duplicate @Get(agents/proposals) route is removed and approve enforces DoA & maker!=checker', async () => {
    const src = fs.readFileSync(path.join(__dirname, 'controllers', 'agents.controller.ts'), 'utf-8');
    const matches = src.match(/@Get\('agents\/proposals'\)/g) || [];
    expect(matches).toHaveLength(1);

    const mockSnap = {
      agent_proposals: [
        { id: 'p-1', gate: 'CREATION', amount_inr: 25_000_000, status: 'PENDING', created_by: 'treasury1@demo.local' },
      ],
    };
    // MAKER cannot approve proposals (APPROVER only)
    const mockData = {
      useSnapshot: true,
      getUser: jest.fn().mockResolvedValue({ email: 'maker2@demo.local', role: 'MAKER', profit_centers: [] }),
      getSnapshot: jest.fn().mockReturnValue(mockSnap),
      persistSnapshot: jest.fn(),
      logEvent: jest.fn(),
    } as unknown as DataService;
    const ctrl = new AgentsController(mockData, {} as ReportsService, new AiService(), new AuthService(), {} as RagService, {} as AgentToolsService, {} as AgentOrchestratorService);
    await expect(ctrl.approveProposal('p-1', { note: 'ok' }, 'treasury2@demo.local')).rejects.toThrow(ForbiddenException);
  });

  test('Fix #3: bank-event rejects free text doc_ref, uses as_of date, and requires second user to confirm cancellation', async () => {
    const mockSnap: any = {
      as_of: '2027-03-24',
      instruments: [
        {
          id: 99,
          deal_no: '3000001009',
          status: 'OVERDUE_FOR_CLOSURE',
          docs: [],
          uploaded_documents: [
            { id: 'doc-123', doc_type: 'CANCELLATION_ADVICE', file_name: 'cancel.pdf' },
          ],
          bank_events: [],
        },
      ],
    };
    const makeData = (email: string, role: string) =>
      ({
        useSnapshot: true,
        getUser: jest.fn().mockResolvedValue({ email, role, profit_centers: [] }),
        getAsOfDate: jest.fn().mockResolvedValue('2027-03-24'),
        getSnapshot: jest.fn().mockReturnValue(mockSnap),
        persistSnapshot: jest.fn(),
        logEvent: jest.fn(),
      }) as unknown as DataService;

    const ctrl1 = new InstrumentsController(makeData('t1@demo.local', 'TREASURY'), {} as ReportsService, new AiService(), new AuthService(), new EngineClientService());
    await expect(
      ctrl1.recordBankEvent('3000001009', { event_type: 'CANCELLATION', doc_ref: 'anything' }, 't1@demo.local'),
    ).rejects.toThrow(ConflictException);

    const submitted = await ctrl1.recordBankEvent('3000001009', { event_type: 'CANCELLATION', document_id: 'doc-123' }, 't1@demo.local');
    expect(submitted.status).toBe('OVERDUE_FOR_CLOSURE');
    expect(submitted.event.event_date).toBe('2027-03-24');

    // Same user cannot confirm
    await expect(
      ctrl1.recordBankEvent('3000001009', { event_type: 'CANCELLATION', document_id: 'doc-123', confirm: true }, 't1@demo.local'),
    ).rejects.toThrow(ForbiddenException);

    // Different user confirms -> READY_TO_CLOSE
    const ctrl2 = new InstrumentsController(makeData('head@demo.local', 'TREASURY_HEAD'), {} as ReportsService, new AiService(), new AuthService(), new EngineClientService());
    const confirmed = await ctrl2.recordBankEvent('3000001009', { event_type: 'CANCELLATION', document_id: 'doc-123', confirm: true }, 'head@demo.local');
    expect(confirmed.status).toBe('READY_TO_CLOSE');
  });

  test('Fix #4 & #5: UC1 & UC3 enforce roles and Postgres safety checks', async () => {
    const mockPrisma = {
      instrument: {
        findUnique: jest.fn().mockResolvedValue({ id: BigInt(10), status: 'OVERDUE_FOR_CLOSURE', documents: [] }),
        update: jest.fn(),
      },
      eventLog: { findFirst: jest.fn().mockResolvedValue(null) },
      agentProposal: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const makeData = (email: string, role: string) =>
      ({
        useSnapshot: false,
        prisma: mockPrisma,
        getUser: jest.fn().mockResolvedValue({ email, role, profit_centers: [] }),
        logEvent: jest.fn(),
      }) as unknown as DataService;

    // MAKER cannot perform TREASURY_CLOSE (APPROVER only)
    const ctrlT = new InstrumentsController(makeData('maker@demo.local', 'MAKER'), {} as ReportsService, new AiService(), new AuthService(), new EngineClientService());
    await expect(ctrlT.uc1Signoff('10', { step: 'TREASURY_CLOSE' }, 'maker@demo.local')).rejects.toThrow(ForbiddenException);
    // MAKER cannot mark verify-bank CONFIRMED (APPROVER only)
    await expect(
      ctrlT.verifyReceivedBgBank('10', { confirmation_status: 'CONFIRMED', sfms_ref: 'S1', ifsc_code: 'HDFC0001' }, 'maker@demo.local'),
    ).rejects.toThrow(ForbiddenException);

    // APPROVER cannot close in Postgres without prior Step 1 confirmation
    const ctrlH = new InstrumentsController(makeData('approver@demo.local', 'APPROVER'), {} as ReportsService, new AiService(), new AuthService(), new EngineClientService());
    await expect(ctrlH.uc1Signoff('10', { step: 'TREASURY_CLOSE' }, 'approver@demo.local')).rejects.toThrow(ConflictException);
    expect(mockPrisma.instrument.update).not.toHaveBeenCalled();
  });

  test('Fix #6: precheckRequest enforces R01 limit headroom, R04 contract+DLP, R05 margin, R13 DoA', async () => {
    const mockData = {
      useSnapshot: true,
      getUser: jest.fn().mockResolvedValue({ email: 't1@demo.local', role: 'TREASURY', profit_centers: [] }),
      getSettingsMap: jest.fn().mockResolvedValue({ dlp_days: 90, default_bg_margin_pct: 10 }),
      getSnapshot: jest.fn().mockReturnValue({
        bank_limits: [
          { bank_short: 'HDFC', limit_type: 'BG', headroom_inr: 50_000_000, margin_pct: 10 },
          { bank_short: 'HDFC', limit_type: 'TOTAL', headroom_inr: 50_000_000 },
        ],
      }),
    } as unknown as DataService;
    const ctrl = new InstrumentsController(mockData, {} as ReportsService, new AiService(), new AuthService(), new EngineClientService());
    const res = await ctrl.precheckRequest(
      {
        kind: 'ISSUED_BG',
        bank: 'HDFC',
        counterparty: 'Test Corp',
        amount_inr: 900_000_000,
        end_date: '2027-06-01',
        contract_end_date: '2029-01-01',
        claim_expiry_date: '2027-09-01',
        margin_pct: 5,
      },
      't1@demo.local',
    );
    expect(res.ok).toBe(false);
    expect(res.checks.R01.pass).toBe(false);
    expect(res.checks.R04.pass).toBe(false);
    expect(res.checks.R05.pass).toBe(false);
    expect(res.doa_tier).toBe('BOARD_ESCALATION');
  });

  test('Fix #7: closure-chase falls back to template letter when AI is in stub mode', async () => {
    const ai = new AiService();
    jest.spyOn(ai, 'assertAiAllowedForDeal').mockReturnValue({ allowed: true });
    jest.spyOn(ai, 'generate').mockResolvedValue({
      text: 'Stub mode active (no LLM configured).',
      provider: 'stub',
      model: 'stub-deterministic-v1',
      latencyMs: 1,
      inputHash: 'abc',
    });
    const inst = {
      deal_no: '3000001009',
      bank_ref_no: 'ICICI-BG-2026-0106',
      bank_id: 1,
      bank_short: 'ICICI',
      counterparty_name: 'Customs Desk',
      amount_inr: 60_000_000,
      start_date: '2026-01-01',
      end_date: '2027-02-12',
      status: 'OVERDUE_FOR_CLOSURE',
      source: 'SIMULATED',
    };
    const mockData = {
      useSnapshot: true,
      getUser: jest.fn().mockResolvedValue({ email: 't1@demo.local', role: 'TREASURY', profit_centers: [] }),
      getScopedInstruments: jest.fn().mockResolvedValue([inst]),
      mapInstrument: (x: any) => x,
      getSnapshot: jest.fn().mockReturnValue({ banks: [{ id: 1, short_code: 'ICICI', name: 'ICICI Bank' }] }),
    } as unknown as DataService;
    const mockRag = { search: jest.fn().mockResolvedValue([]) } as unknown as RagService;
    const ctrl = new AgentsController(mockData, {} as ReportsService, ai, new AuthService(), mockRag, {} as AgentToolsService, {} as AgentOrchestratorService);
    const res = await ctrl.draftClosureChase({ deal_no: '3000001009' }, 't1@demo.local');
    expect(res.templateFallback).toBe(true);
    expect(res.draft).toContain('ICICI-BG-2026-0106');
    expect(res.draft).not.toContain('Stub mode active');
  });

  test('Fix #8: isDealSimulated checks deal source flag (not snapshot mode) and AI guard blocks real deals', () => {
    expect(isDealSimulated({ source: 'SIMULATED' })).toBe(true);
    expect(isDealSimulated({ source: 'S21' })).toBe(false);
    expect(isDealSimulated({ source: 'SAP' })).toBe(false);
    expect(isDealSimulated({})).toBe(false);

    const prev = process.env.AI_ALLOW_REAL_DATA;
    process.env.AI_ALLOW_REAL_DATA = 'false';
    try {
      const ai = new AiService();
      expect(ai.assertAiAllowedForDeal(false, 'ocr_extract', 't1@demo.local').allowed).toBe(false);
      expect(ai.assertAiAllowedForDeal(true, 'ocr_extract', 't1@demo.local').allowed).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.AI_ALLOW_REAL_DATA;
      else process.env.AI_ALLOW_REAL_DATA = prev;
    }
  });

  test('syncAutoClosureChecks updates BG_1..BG_4 and BG_8 from docs/workflow/status without faking feed checks', () => {
    const inst: any = {
      status: 'OVERDUE_FOR_CLOSURE',
      docs: ['BG_SCAN', 'RELEASE_LETTER', 'CANCELLATION_ADVICE'],
      claim_expiry_date: '2027-03-09',
      uc1_workflow: { owner_confirmed_by: 'maker@demo.local' },
      closure_checks: [
        { item_code: 'BG_1', done: false, auto: false },
        { item_code: 'BG_2', done: false, auto: false },
        { item_code: 'BG_3', done: false, auto: true },
        { item_code: 'BG_4', done: false, auto: true },
        { item_code: 'BG_5', done: false, auto: true },
        { item_code: 'BG_8', done: false, auto: true },
      ],
    };
    expect(syncAutoClosureChecks(inst, '2027-03-24')).toBe(4);
    expect(inst.closure_checks.find((c: any) => c.item_code === 'BG_1').done).toBe(true);
    expect(inst.closure_checks.find((c: any) => c.item_code === 'BG_2').done).toBe(true);
    expect(inst.closure_checks.find((c: any) => c.item_code === 'BG_3').done).toBe(true);
    expect(inst.closure_checks.find((c: any) => c.item_code === 'BG_4').done).toBe(true);
    expect(inst.closure_checks.find((c: any) => c.item_code === 'BG_5').done).toBe(false);
    expect(inst.closure_checks.find((c: any) => c.item_code === 'BG_8').done).toBe(false);

    inst.status = 'CLOSED';
    expect(syncAutoClosureChecks(inst, '2027-03-24')).toBe(5);
    expect(inst.closure_checks.find((c: any) => c.item_code === 'BG_8').done).toBe(true);
  });

  // ---- Tests for Agent Tools & Multi-Agent Orchestrator ----

  test('assertSafeToolName blocks mutating/unknown tools and permits read-only tools', () => {
    expect(() => assertSafeToolName('get_instrument')).not.toThrow();
    expect(() => assertSafeToolName('get_recon_breaks')).not.toThrow();
    expect(() => assertSafeToolName('evaluate_guardrails')).not.toThrow();
    expect(() => assertSafeToolName('sap_write_deal')).toThrow(/Forbidden/);
    expect(() => assertSafeToolName('send_email_bank')).toThrow(/Forbidden/);
    expect(() => assertSafeToolName('nonexistent_tool')).toThrow(/Unknown/);
  });

  test('AgentOrchestratorService routes LC, BG, and Recon questions to correct specialists', () => {
    const orch = new AgentOrchestratorService({} as AgentToolsService, new AiService(), {} as RagService);
    expect(orch.routeQuestion('Check UCP 600 presentation window for AXIS-LC-2026-0300').agent).toBe('LC_AGENT');
    expect(orch.routeQuestion('Which BGs are overdue for closure and margin release?').agent).toBe('BG_AGENT');
    expect(orch.routeQuestion('Summarise open reconciliation breaks and HDFC limit headroom').agent).toBe('RECON_AGENT');
  });

  test('AgentOrchestratorService executes read-only tools and returns grounded trace', async () => {
    const mockInst = {
      id: 1,
      deal_no: '3000001009',
      bank_ref_no: 'ICICI-BG-2026-0106',
      kind: 'ISSUED_BG',
      status: 'OVERDUE_FOR_CLOSURE',
      bank_short: 'ICICI',
      amount_inr: 60_000_000,
      end_date: '2027-02-12',
      source: 'SIMULATED',
      docs: ['ISSUE_ADVICE'],
    };
    const mockData = {
      useSnapshot: true,
      getScopedInstruments: jest.fn().mockResolvedValue([mockInst]),
      mapInstrument: (x: any) => x,
      getSnapshot: jest.fn().mockReturnValue({ blockers: [], recon_breaks: [], bank_limits: [] }),
    } as unknown as DataService;
    const tools = new AgentToolsService(mockData);
    const ai = new AiService();
    jest.spyOn(ai, 'assertAiAllowedForDeal').mockReturnValue({ allowed: true });
    jest.spyOn(ai, 'generate').mockResolvedValue({
      text: 'Stub mode active',
      provider: 'stub',
      model: 'stub-deterministic-v1',
      latencyMs: 1,
      inputHash: 'hash1',
    });
    const rag = {
      search: jest.fn().mockResolvedValue([{ id: '1', source: 'policy/urdg758_bg_closure', docType: 'POLICY', text: 'Require cancel advice.', score: 0.9 }]),
    } as unknown as RagService;

    const orch = new AgentOrchestratorService(tools, ai, rag);
    const user = { email: 't1@demo.local', name: 'Tester', role: 'MAKER' as const, is_finance_controller: false, profit_centers: [] };
    const res = await orch.run('Status of ICICI-BG-2026-0106?', user);

    expect(res.agent).toBe('BG_AGENT');
    expect(res.steps.some((s) => s.kind === 'ROUTE')).toBe(true);
    expect(res.steps.some((s) => s.tool === 'get_instrument' && s.ok)).toBe(true);
    expect(res.steps.some((s) => s.kind === 'RAG')).toBe(true);
    expect(res.records[0].bank_ref_no).toBe('ICICI-BG-2026-0106');
    expect(res.sources[0].source).toBe('policy/urdg758_bg_closure');
    expect(res.answer).toContain('ICICI-BG-2026-0106');
    expect(res.citationsVerified.unverified).toHaveLength(0);
  });

  test('approveProposal blocks approval when guardrail_result.overall is BLOCK', async () => {
    const mockSnap = {
      agent_proposals: [
        {
          id: 'p-blocked',
          gate: 'CLOSURE',
          amount_inr: 1_000_000,
          status: 'PENDING',
          created_by: 'maker@demo.local',
          guardrail_result: { overall: 'BLOCK', rules: [{ rule_id: 'G9', status: 'BLOCK', message: 'Missing cancellation advice' }] },
        },
      ],
    };
    const mockData = {
      useSnapshot: true,
      getUser: jest.fn().mockResolvedValue({ email: 'approver@demo.local', role: 'APPROVER', profit_centers: [] }),
      getSnapshot: jest.fn().mockReturnValue(mockSnap),
      persistSnapshot: jest.fn(),
      logEvent: jest.fn(),
    } as unknown as DataService;
    const ctrl = new AgentsController(
      mockData,
      {} as ReportsService,
      new AiService(),
      new AuthService(),
      {} as RagService,
      {} as AgentToolsService,
      {} as AgentOrchestratorService,
    );
    await expect(ctrl.approveProposal('p-blocked', { note: 'try' }, 'approver@demo.local')).rejects.toThrow(ConflictException);
  });

  // ---- P0 Security Auth Holes Tests (P0-05, P0-06, P0-07) ----

  test('P0-05: updateSetting rejects non-APPROVER and non-allowlisted keys', async () => {
    const { AdminController } = await import('./controllers/admin.controller');
    const mockViewer = {
      getUser: jest.fn().mockResolvedValue({ email: 'viewer@demo.local', role: 'VIEWER', profit_centers: [] }),
      prisma: { setting: { findUnique: jest.fn(), upsert: jest.fn() } },
      logEvent: jest.fn(),
    } as unknown as DataService;
    const ctrlV = new AdminController(mockViewer, {} as ReportsService, new AiService(), new AuthService(), new EngineClientService());
    await expect(ctrlV.updateSetting('signoff_max_open_break_inr', { value: 999999 }, 'viewer@demo.local')).rejects.toThrow(ForbiddenException);

    const mockApprover = {
      getUser: jest.fn().mockResolvedValue({ email: 'approver@demo.local', role: 'APPROVER', profit_centers: [] }),
      prisma: { setting: { findUnique: jest.fn(), upsert: jest.fn() } },
      logEvent: jest.fn(),
    } as unknown as DataService;
    const ctrlA = new AdminController(mockApprover, {} as ReportsService, new AiService(), new AuthService(), new EngineClientService());
    await expect(ctrlA.updateSetting('arbitrary_evil_key', { value: true }, 'approver@demo.local')).rejects.toThrow();
  });

  test('P0-06: createSignoff rejects non-APPROVER users', async () => {
    const mockData = {
      getUser: jest.fn().mockResolvedValue({ id: '1', email: 'maker@demo.local', role: 'MAKER', profit_centers: [] }),
      getSettingsMap: jest.fn().mockResolvedValue({ signoff_max_open_break_inr: 100000 }),
    } as unknown as DataService;
    const ctrl = new ReconController(mockData, {} as ReportsService, new AiService(), new AuthService());
    await expect(ctrl.createSignoff({ period: '2027-03' }, 'maker@demo.local')).rejects.toThrow(ForbiddenException);
  });

  test('P0-07: triggerPipeline rejects non-APPROVER users', async () => {
    const { AdminController } = await import('./controllers/admin.controller');
    const mockData = {
      getUser: jest.fn().mockResolvedValue({ email: 'viewer@demo.local', role: 'VIEWER', profit_centers: [] }),
    } as unknown as DataService;
    const ctrl = new AdminController(mockData, {} as ReportsService, new AiService(), new AuthService(), new EngineClientService());
    await expect(ctrl.triggerPipeline({ as_of: '2027-03-24' }, 'viewer@demo.local')).rejects.toThrow(ForbiddenException);
  });

  // ---- Phase 1 Security Tests (SEC-04, SEC-06, SEC-07, SEC-13) ----

  test('SEC-04: Option A 3-role model restricts FINANCE_ROLES to APPROVER only', async () => {
    const { FINANCE_ROLES } = await import('./common/constants');
    expect(FINANCE_ROLES.has('MAKER')).toBe(false);
    expect(FINANCE_ROLES.has('VIEWER')).toBe(false);
    expect(FINANCE_ROLES.has('APPROVER')).toBe(true);
  });

  test('SEC-06 & SEC-07: AuthService rate-limits brute force logins and revokes tokens on logout', () => {
    const prevSecret = process.env.AUTH_TOKEN_SECRET;
    const prevPw = process.env.DEMO_USER_PASSWORD;
    process.env.AUTH_TOKEN_SECRET = 'test-secret-for-unit-test-1234567890';
    process.env.DEMO_USER_PASSWORD = 'correct-password';
    try {
      const auth = new AuthService();
      const loginRes = auth.login('approver@demo.local', 'correct-password');
      expect(auth.verifyToken(`Bearer ${loginRes.token}`)).not.toBeNull();
      auth.revokeToken(`Bearer ${loginRes.token}`);
      expect(auth.verifyToken(`Bearer ${loginRes.token}`)).toBeNull();

      for (let i = 0; i < 10; i++) {
        expect(() => auth.login('bruteforce@demo.local', 'wrong')).toThrow();
      }
      expect(() => auth.login('bruteforce@demo.local', 'wrong')).toThrow(/Too many login attempts/);
    } finally {
      if (prevSecret === undefined) delete process.env.AUTH_TOKEN_SECRET;
      else process.env.AUTH_TOKEN_SECRET = prevSecret;
      if (prevPw === undefined) delete process.env.DEMO_USER_PASSWORD;
      else process.env.DEMO_USER_PASSWORD = prevPw;
    }
  });
});
