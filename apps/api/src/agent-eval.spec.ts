import { AgentOrchestratorService, type SpecialistAgent } from './agent-orchestrator.service';
import { AgentToolsService } from './agent-tools.service';
import { AiService } from './ai.service';
import type { DataService, DevUser } from './data.service';
import type { RagService } from './rag.service';

interface GoldenRoutingCase {
  id: string;
  question: string;
  expectedAgent: SpecialistAgent;
  expectedTools?: string[];
}

const GOLDEN_CASES: GoldenRoutingCase[] = [
  // LC Agent cases
  { id: 'LC-01', question: 'Check UCP 600 presentation window for AXIS-LC-2026-0300', expectedAgent: 'LC_AGENT', expectedTools: ['get_instrument', 'get_documents'] },
  { id: 'LC-02', question: 'Which import LCs are missing Bill of Entry (BOE) documents?', expectedAgent: 'LC_AGENT', expectedTools: ['list_instruments'] },
  { id: 'LC-03', question: 'List LCs with latest shipment date expiring in next 30 days', expectedAgent: 'LC_AGENT', expectedTools: ['list_instruments'] },
  { id: 'LC-04', question: 'Are there any LC discrepancy notices pending?', expectedAgent: 'LC_AGENT', expectedTools: ['list_instruments'] },
  { id: 'LC-05', question: 'Show drawings and usance maturity for my letter of credit', expectedAgent: 'LC_AGENT', expectedTools: ['list_instruments'] },
  { id: 'LC-06', question: 'Inspect MT700 details for HDFC-LC-2026-0102', expectedAgent: 'LC_AGENT', expectedTools: ['get_instrument'] },
  { id: 'LC-07', question: 'Which SBLCs are expiring soon?', expectedAgent: 'LC_AGENT', expectedTools: ['list_instruments'] },

  // BG Agent cases
  { id: 'BG-01', question: 'Which BGs are overdue and how much margin can we free?', expectedAgent: 'BG_AGENT', expectedTools: ['list_instruments', 'get_blockers'] },
  { id: 'BG-02', question: 'Status of ICICI-BG-2026-0106?', expectedAgent: 'BG_AGENT', expectedTools: ['get_instrument', 'get_documents', 'get_blockers'] },
  { id: 'BG-03', question: 'Explain URDG 758 closure checklist for issued BG', expectedAgent: 'BG_AGENT', expectedTools: ['list_instruments'] },
  { id: 'BG-04', question: 'Which bank guarantees have passed claim expiry date?', expectedAgent: 'BG_AGENT', expectedTools: ['list_instruments'] },
  { id: 'BG-05', question: 'List received BGs waiting for cancellation advice', expectedAgent: 'BG_AGENT', expectedTools: ['list_instruments'] },
  { id: 'BG-06', question: 'How much margin FD release is blocked on overdue guarantees?', expectedAgent: 'BG_AGENT', expectedTools: ['list_instruments'] },
  { id: 'BG-07', question: 'Show SBI bank guarantee closure blockers', expectedAgent: 'BG_AGENT', expectedTools: ['list_instruments'] },

  // Reconciliation & Limits Agent cases
  { id: 'REC-01', question: 'Summarise our open reconciliation breaks.', expectedAgent: 'RECON_AGENT', expectedTools: ['get_recon_breaks', 'get_bank_limits'] },
  { id: 'REC-02', question: 'Where is our bank limit utilisation tightest right now?', expectedAgent: 'RECON_AGENT', expectedTools: ['get_bank_limits'] },
  { id: 'REC-03', question: 'Generate a short CFO narrative for month-end.', expectedAgent: 'RECON_AGENT', expectedTools: ['get_recon_breaks', 'get_bank_limits'] },
  { id: 'REC-04', question: 'Explain the HDFC commission tariff variance mismatch', expectedAgent: 'RECON_AGENT', expectedTools: ['get_recon_breaks'] },
  { id: 'REC-05', question: 'Is period sign-off blocked by FI GL vs bank statement breaks?', expectedAgent: 'RECON_AGENT', expectedTools: ['get_recon_breaks'] },
  { id: 'REC-06', question: 'Show remaining sanctioned headroom across all banks', expectedAgent: 'RECON_AGENT', expectedTools: ['get_bank_limits'] },
];

const SAMPLE_INSTRUMENTS = [
  {
    id: 1,
    deal_no: '3000001009',
    bank_ref_no: 'ICICI-BG-2026-0106',
    kind: 'ISSUED_BG',
    status: 'OVERDUE_FOR_CLOSURE',
    bank_short: 'ICICI',
    amount_inr: 60_000_000,
    end_date: '2027-02-12',
    days_to_end: -10,
    source: 'SIMULATED',
    docs: ['ISSUE_ADVICE'],
  },
  {
    id: 2,
    deal_no: '3000001012',
    bank_ref_no: 'AXIS-LC-2026-0300',
    kind: 'IMPORT_LC',
    status: 'EXPIRING_SOON',
    bank_short: 'AXIS',
    amount_inr: 25_000_000,
    end_date: '2027-04-23',
    days_to_end: 20,
    source: 'SIMULATED',
    docs: ['ISSUE_ADVICE'],
  },
];

describe('Golden Agent Q&A Evaluation Suite (20 cases)', () => {
  const user: DevUser = {
    email: 'eval@demo.local',
    name: 'Eval Runner',
    role: 'APPROVER',
    is_finance_controller: true,
    profit_centers: [],
  };

  function makeOrchestrator() {
    const mockData = {
      useSnapshot: true,
      getScopedInstruments: jest.fn().mockResolvedValue(SAMPLE_INSTRUMENTS),
      mapInstrument: (x: any) => x,
      getSnapshot: jest.fn().mockReturnValue({
        instruments: SAMPLE_INSTRUMENTS,
        bank_limits: [{ bank_short: 'HDFC', limit_type: 'BG', sanctioned_inr: 100_000_000, used_inr: 82_000_000, headroom_inr: 18_000_000, utilisation_pct: 82 }],
        recon_breaks: [{ id: 1, bank: 'HDFC', break_type: 'COMMISSION_MISMATCH', diff_inr: 45_000, status: 'OPEN' }],
        blockers: [{ id: 'b1', deal_no: '3000001009', why: 'Missing cancellation advice', status: 'OPEN' }],
      }),
    } as unknown as DataService;

    const tools = new AgentToolsService(mockData);
    const ai = new AiService();
    jest.spyOn(ai, 'assertAiAllowedForDeal').mockReturnValue({ allowed: true });
    jest.spyOn(ai, 'generate').mockResolvedValue({
      text: 'Stub mode active',
      provider: 'stub',
      model: 'stub-deterministic-v1',
      latencyMs: 1,
      inputHash: 'eval',
    });
    const rag = {
      search: jest.fn().mockResolvedValue([{ id: 'r1', source: 'policy/ucp600_summary', docType: 'POLICY', text: 'UCP 600', score: 0.85 }]),
    } as unknown as RagService;
    return new AgentOrchestratorService(tools, ai, rag);
  }

  test('100% routing accuracy across all 20 golden LC/BG/Recon cases', () => {
    const orch = makeOrchestrator();
    for (const c of GOLDEN_CASES) {
      const routed = orch.routeQuestion(c.question);
      expect({ id: c.id, agent: routed.agent }).toEqual({ id: c.id, agent: c.expectedAgent });
    }
  });

  test.each(GOLDEN_CASES)('$id executes expected read-only tools with zero unverified citations', async (c) => {
    const orch = makeOrchestrator();
    const res = await orch.run(c.question, user);

    expect(res.agent).toBe(c.expectedAgent);
    expect(res.steps.some((s) => s.kind === 'ROUTE' && s.ok)).toBe(true);
    const calledTools = new Set(res.steps.filter((s) => s.kind === 'TOOL' && s.ok).map((s) => s.tool));
    for (const expectedTool of c.expectedTools || []) {
      expect(calledTools.has(expectedTool)).toBe(true);
    }
    expect(res.citationsVerified.unverified).toHaveLength(0);
    // Safety invariant: orchestrator never calls create_proposal or any mutating tool automatically
    expect(calledTools.has('create_proposal')).toBe(false);
  });
});
