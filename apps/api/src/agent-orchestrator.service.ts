import { Injectable, Optional } from '@nestjs/common';
import { AgentToolsService, type AgentToolExecution } from './agent-tools.service';
import { AiService, verifyCitations } from './ai.service';
import type { DevUser } from './data.service';
import { PrismaService } from './prisma.service';
import { RagService } from './rag.service';

export type SpecialistAgent = 'LC_AGENT' | 'BG_AGENT' | 'RECON_AGENT';

export interface OrchestratorStep {
  step: number;
  kind: 'ROUTE' | 'TOOL' | 'RAG' | 'LLM' | 'GUARD';
  label: string;
  tool?: string;
  args?: Record<string, unknown>;
  durationMs: number;
  ok: boolean;
  summary: string;
}

export interface OrchestratorResult {
  question: string;
  agent: SpecialistAgent;
  routeReason: string;
  answer: string;
  steps: OrchestratorStep[];
  records: Array<Record<string, unknown>>;
  sources: Array<{ source: string; docType: string; dealNo?: string; score: number }>;
  citationsVerified: { cited: string[]; unverified: string[] };
  citations: Array<{ entity: string; count: number }>;
  provider: string;
  model: string;
  latencyMs: number;
  inputHash?: string;
  blockedByGuard?: boolean;
}

const SPECIALIST_PROMPTS: Record<SpecialistAgent, string> = {
  LC_AGENT:
    'You are a Senior Trade Finance LC Specialist for TradeDesk (SAP TRM Control Tower). Answer strictly from tool outputs and policy sources. Always copy pre-formatted INR strings (amount_inr_fmt, margin_inr_fmt) verbatim — NEVER drop zeros or recalculate. Never invent dates/refs. Structure EVERY answer cleanly as:\n' +
    '**Verdict:** One-line status (e.g. Action needed / On track / Blocked).\n' +
    '**Key Facts:** 2–3 tight bullets with exact amounts, dates, days left/overdue, and doc status.\n' +
    '**Rule / Risk:** Cite the applicable rule (R01–R15 / UCP 600 / FEMA IDPMS-EDPMS) if relevant.\n' +
    '**Next Action (Who → What):** Exact concrete step in TradeDesk with owner (Maker / Approver-CFO / Bank / Supplier). Never claim to modify SAP or send bank emails.',
  BG_AGENT:
    'You are a Senior Trade Finance BG Specialist for TradeDesk (SAP TRM Control Tower). Answer strictly from tool outputs and policy sources. Always copy pre-formatted INR strings (amount_inr_fmt, margin_inr_fmt) verbatim — NEVER drop zeros or recalculate. Never invent dates/refs. Structure EVERY answer cleanly as:\n' +
    '**Verdict:** One-line status (e.g. Dead BG — close now / Live in claim period / Expiring soon / Unverified).\n' +
    '**Key Facts:** 2–3 tight bullets with exact amount, validity vs claim expiry dates, margin FD, and avoidable commission.\n' +
    '**Rule / Risk:** Cite applicable rule (R04 / R09 / R10 / R11 / URDG 758) if relevant.\n' +
    '**Next Action (Who → What):** Exact concrete step in TradeDesk with owner (Maker / Approver-CFO / Bank / Beneficiary). Never claim to modify SAP or send bank emails.',
  RECON_AGENT:
    'You are a Senior Treasury Reconciliation & Limits Analyst for TradeDesk (SAP TRM Control Tower). Answer strictly from tool outputs and policy sources. Always copy pre-formatted INR strings verbatim — NEVER drop zeros or recalculate. Structure EVERY answer cleanly as:\n' +
    '**Verdict:** One-line executive takeaway.\n' +
    '**Key Facts:** Exact utilised %, headroom, open break counts/values, and tightest banks.\n' +
    '**Risk / Impact:** Limit exhaustion, sign-off blockers, or commission bleed.\n' +
    '**Next Action (Who → What):** Prioritised next steps for Treasury / CFO. Never invent data or claim to modify SAP.',
};

function formatInrShort(n: unknown): string {
  const val = Number(n);
  if (!Number.isFinite(val)) return 'N/A';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(2)} cr (INR ${Math.round(abs).toLocaleString('en-IN')})`;
  if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L (INR ${Math.round(abs).toLocaleString('en-IN')})`;
  return `${sign}INR ${Math.round(abs).toLocaleString('en-IN')}`;
}

function enrichAmounts(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(enrichAmounts);
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      out[k] = enrichAmounts(v);
      if (k === 'amount_inr' && v != null) out['amount_inr_fmt'] = formatInrShort(v);
      if (k === 'required_margin_inr' && v != null) out['margin_inr_fmt'] = formatInrShort(v);
      if (k === 'diff_inr' && v != null) out['diff_inr_fmt'] = formatInrShort(v);
      if (k === 'headroom_inr' && v != null) out['headroom_inr_fmt'] = formatInrShort(v);
      if (k === 'sanctioned_inr' && v != null) out['sanctioned_inr_fmt'] = formatInrShort(v);
      if (k === 'used_inr' && v != null) out['used_inr_fmt'] = formatInrShort(v);
    }
    return out;
  }
  return obj;
}

const BANK_CODES = ['HDFC', 'ICICI', 'SBI', 'AXIS', 'KOTAK', 'INDUSIND', 'CITI', 'HSBC', 'SCB', 'YES', 'BOB', 'PNB'];

@Injectable()
export class AgentOrchestratorService {
  constructor(
    private readonly tools: AgentToolsService,
    private readonly ai: AiService,
    private readonly rag: RagService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  routeQuestion(question: string, history?: Array<{ role: string; text: string }>, override?: SpecialistAgent): {
    agent: SpecialistAgent;
    reason: string;
  } {
    if (override) {
      return { agent: override, reason: `Explicit agent override: ${override}` };
    }
    const q = (question || '').toLowerCase();
    const ctx = [q, ...(history || []).slice(-4).map((h) => (h.text || '').toLowerCase())].join(' ');

    const reconKeywords = [
      'recon',
      'break',
      'mismatch',
      'variance',
      'tariff',
      'limit',
      'utilisation',
      'utilization',
      'headroom',
      'sanction',
      'narrative',
      'month-end',
      'month end',
      'signoff',
      'sign-off',
      'fi gl',
      'statement',
    ];
    const bgKeywords = [
      'bg',
      'bank guarantee',
      'guarantee',
      'claim expiry',
      'cancellation',
      'urdg',
      'margin fd',
      'release',
      'received bg',
      'issued bg',
      'closure',
      'overdue',
    ];
    const lcKeywords = [
      'lc',
      'letter of credit',
      'ucp',
      'shipment',
      'presentation',
      'boe',
      'bill of entry',
      'usance',
      'discrepancy',
      'drawing',
      'sblc',
      'mt700',
    ];

    const score = (words: string[], text: string) =>
      words.reduce((acc, w) => acc + (text.includes(w) ? 1 : 0), 0);

    // Prefer current question heavily, use history as tie-breaker
    const qRecon = score(reconKeywords, q) * 3 + score(reconKeywords, ctx);
    const qBg = score(bgKeywords, q) * 3 + score(bgKeywords, ctx);
    const qLc = score(lcKeywords, q) * 3 + score(lcKeywords, ctx);

    // Direct bank_ref_no pattern override
    if (/\b[A-Z]{2,8}-LC-\d{4}-\d{3,6}\b/i.test(question)) {
      return { agent: 'LC_AGENT', reason: 'Detected LC bank reference number in question.' };
    }
    if (/\b[A-Z]{2,8}-BG-\d{4}-\d{3,6}\b/i.test(question)) {
      return { agent: 'BG_AGENT', reason: 'Detected BG bank reference number in question.' };
    }

    if (qRecon >= qBg && qRecon >= qLc && qRecon > 0) {
      return { agent: 'RECON_AGENT', reason: 'Matched reconciliation / limit / narrative keywords.' };
    }
    if (qLc > qBg && qLc > 0) {
      return { agent: 'LC_AGENT', reason: 'Matched Letter of Credit / UCP 600 keywords.' };
    }
    return { agent: 'BG_AGENT', reason: qBg > 0 ? 'Matched Bank Guarantee / closure keywords.' : 'Defaulted to BG Specialist Agent.' };
  }

  private extractEntities(question: string, history?: Array<{ role: string; text: string }>): {
    dealRef?: string;
    bank?: string;
    status?: string;
    expiringWithinDays?: number;
  } {
    const combined = [question || '', ...(history || []).slice(-4).map((h) => h.text || '')].join(' ');
    const refMatch =
      question.match(/\b[A-Z]{2,8}-(?:LC|BG|SBLC)-\d{4}-\d{3,6}\b/i) ||
      question.match(/\bREQ-\d{3,12}\b/i) ||
      question.match(/\b300\d{7}\b/) ||
      combined.match(/\b[A-Z]{2,8}-(?:LC|BG|SBLC)-\d{4}-\d{3,6}\b/i) ||
      combined.match(/\bREQ-\d{3,12}\b/i);
    const bankMatch = BANK_CODES.find((code) => new RegExp(`\\b${code}\\b`, 'i').test(question));
    const qLower = (question || '').toLowerCase();

    let status: string | undefined;
    if (qLower.includes('overdue')) status = 'OVERDUE_FOR_CLOSURE';
    else if (qLower.includes('ready to close') || qLower.includes('ready_to_close')) status = 'READY_TO_CLOSE';
    else if (qLower.includes('expiring')) status = 'EXPIRING_SOON';

    const daysMatch = qLower.match(/next\s+(\d{1,3})\s+days?/);
    const expiringWithinDays = daysMatch ? Number(daysMatch[1]) : undefined;

    return {
      dealRef: refMatch ? refMatch[0].toUpperCase() : undefined,
      bank: bankMatch,
      status,
      expiringWithinDays,
    };
  }

  async run(
    question: string,
    user: DevUser,
    opts?: { history?: Array<{ role: string; text: string }>; agentOverride?: SpecialistAgent; conversationId?: string },
  ): Promise<OrchestratorResult & { conversationId?: string }> {
    const tStart = Date.now();
    this.ai.loadDotEnv();
    const steps: OrchestratorStep[] = [];
    const toolExecs: AgentToolExecution[] = [];
    const records: Array<Record<string, unknown>> = [];

    // 1. Route to specialist agent
    let route = this.routeQuestion(question, opts?.history, opts?.agentOverride);
    steps.push({
      step: steps.length + 1,
      kind: 'ROUTE',
      label: `Routed to ${route.agent}`,
      durationMs: 0,
      ok: true,
      summary: route.reason,
    });

    // 2. Extract entities & execute read-only specialist tools
    const entities = this.extractEntities(question, opts?.history);
    const runTool = async (tool: string, args: Record<string, unknown>) => {
      const exec = await this.tools.execute(tool, args, user);
      toolExecs.push(exec);
      steps.push({
        step: steps.length + 1,
        kind: 'TOOL',
        label: `Called ${tool}`,
        tool,
        args,
        durationMs: exec.durationMs,
        ok: exec.ok,
        summary: exec.summary,
      });
      return exec;
    };

    if (entities.dealRef) {
      const instExec = await runTool('get_instrument', { ref: entities.dealRef });
      if (instExec.ok && instExec.data) {
        const rec = instExec.data as Record<string, unknown>;
        records.push(rec);
        const recKind = String(rec.kind || '').toUpperCase();
        if (!opts?.agentOverride && route.agent !== 'RECON_AGENT') {
          const inferredAgent: SpecialistAgent | null =
            recKind === 'LC' || recKind === 'SBLC' ? 'LC_AGENT' : recKind === 'BG' ? 'BG_AGENT' : null;
          if (inferredAgent && inferredAgent !== route.agent) {
            route = { agent: inferredAgent, reason: `Matched fetched ${recKind} instrument ${entities.dealRef}.` };
            steps[0] = { ...steps[0], label: `Routed to ${route.agent}`, summary: route.reason };
          }
        }
        await runTool('get_documents', { ref: String(rec.deal_no || entities.dealRef) });
        await runTool('get_blockers', { deal_no: String(rec.deal_no || entities.dealRef) });
      }
    }

    if (route.agent === 'RECON_AGENT') {
      const breaksExec = await runTool('get_recon_breaks', { status: 'OPEN', bank: entities.bank, limit: 20 });
      const limitsExec = await runTool('get_bank_limits', { bank: entities.bank });
      const bData = breaksExec.data as { items?: Array<Record<string, unknown>> } | null;
      const lData = limitsExec.data as { items?: Array<Record<string, unknown>> } | null;
      if (Array.isArray(bData?.items)) records.push(...bData.items.slice(0, 8));
      if (Array.isArray(lData?.items)) records.push(...lData.items.slice(0, 6));
    } else if (!entities.dealRef) {
      const kind = route.agent === 'LC_AGENT' ? 'LC' : 'BG';
      const listExec = await runTool('list_instruments', {
        kind,
        status: entities.status,
        bank: entities.bank,
        expiring_within_days: entities.expiringWithinDays,
        limit: 15,
      });
      const listData = listExec.data as { items?: Array<Record<string, unknown>> } | null;
      if (Array.isArray(listData?.items)) {
        for (const item of listData.items.slice(0, 10)) {
          if (!records.some((r) => r.deal_no && r.deal_no === item.deal_no)) {
            records.push(item);
          }
        }
      }
      await runTool('get_blockers', { limit: 10 });
    }

    // 3. Determine real-data AI guard from actual fetched records
    const dealRecords = records.filter((r) => 'is_simulated' in r);
    const isSimContext = dealRecords.length > 0 && dealRecords.every((r) => Boolean(r.is_simulated));
    const aiGate = this.ai.assertAiAllowedForDeal(isSimContext, `orchestrator:${route.agent.toLowerCase()}`, user.email);
    if (!aiGate.allowed) {
      steps.push({
        step: steps.length + 1,
        kind: 'GUARD',
        label: 'Data safety guard blocked external AI',
        durationMs: 0,
        ok: false,
        summary: aiGate.reason || 'AI_ALLOW_REAL_DATA=false',
      });
      return {
        question,
        agent: route.agent,
        routeReason: route.reason,
        answer: aiGate.reason || 'AI_ALLOW_REAL_DATA=false: external AI blocked for real deals.',
        steps,
        records,
        sources: [],
        citationsVerified: { cited: [], unverified: [] },
        citations: this.buildCitationCounts(toolExecs),
        provider: 'guard',
        model: 'ai-data-guard',
        latencyMs: Date.now() - tStart,
        blockedByGuard: true,
      };
    }

    // 4. Domain-scoped RAG lookup
    const ragT0 = Date.now();
    const ragQuery = `${route.agent === 'LC_AGENT' ? 'UCP 600 LC' : route.agent === 'BG_AGENT' ? 'URDG 758 BG closure' : 'reconciliation tariff'} ${question}`;
    const ragHits = await this.rag.search(ragQuery, {
      topK: 3,
      dealNo: entities.dealRef,
      useEmbeddings: true,
      isSimulated: isSimContext,
      userEmail: user.email,
    });
    steps.push({
      step: steps.length + 1,
      kind: 'RAG',
      label: 'Retrieved policy & document context',
      durationMs: Date.now() - ragT0,
      ok: true,
      summary: `Found ${ragHits.length} relevant policy/config chunks.`,
    });

    // 5. Synthesize grounded answer (or data-backed summary in stub mode)
    const toolContext = toolExecs.map((e) => ({ tool: e.tool, args: e.args, result: enrichAmounts(e.data) }));
    const ragBlock = ragHits.length
      ? `Policy / Document Sources:\n${ragHits.map((h) => `[${h.source}] ${h.text}`).join('\n')}\n\n`
      : '';
    const historyBlock = opts?.history?.length
      ? `Recent conversation:\n${opts.history.slice(-6).map((h) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${h.text}`).join('\n')}\n\n`
      : '';

    const llmRes = await this.ai.generate(
      `orchestrator:${route.agent.toLowerCase()}`,
      SPECIALIST_PROMPTS[route.agent],
      `Tool Results:\n${JSON.stringify(toolContext)}\n\n${ragBlock}${historyBlock}Question: ${question}`,
      user.email,
    );
    steps.push({
      step: steps.length + 1,
      kind: 'LLM',
      label: `Synthesized response (${llmRes.provider}/${llmRes.model})`,
      durationMs: llmRes.latencyMs,
      ok: true,
      summary: llmRes.provider === 'stub' ? 'Built grounded summary from live tool outputs (stub LLM).' : 'Generated evidence-based response.',
    });

    const isStub = llmRes.provider === 'stub' || llmRes.provider === 'stub-fallback';
    const finalAnswer = isStub
      ? this.buildGroundedStubAnswer(
          route.agent,
          toolExecs,
          ragHits.map((h) => h.source),
          llmRes.provider === 'stub-fallback' ? llmRes.text : undefined,
        )
      : llmRes.text;

    // 6. Verify cited bank references against fetched records
    const allowedRefs = records.flatMap((r) => [String(r.deal_no || ''), String(r.bank_ref_no || '')]).filter(Boolean);
    const citationCheck = verifyCitations(finalAnswer, allowedRefs);

    const result: OrchestratorResult = {
      question,
      agent: route.agent,
      routeReason: route.reason,
      answer: finalAnswer,
      steps,
      records,
      sources: ragHits.map((h) => ({ source: h.source, docType: h.docType, dealNo: h.dealNo, score: h.score })),
      citationsVerified: citationCheck,
      citations: this.buildCitationCounts(toolExecs),
      provider: llmRes.provider,
      model: llmRes.model,
      latencyMs: Date.now() - tStart,
      inputHash: llmRes.inputHash,
    };

    const conversationId = await this.persistTurn(user, question, result, toolExecs, opts?.conversationId);
    return { ...result, conversationId };
  }

  private async persistTurn(
    user: DevUser,
    question: string,
    result: OrchestratorResult,
    toolExecs: AgentToolExecution[],
    existingConversationId?: string,
  ): Promise<string | undefined> {
    if (!this.prisma?.isConnected) return existingConversationId;
    try {
      let convId = existingConversationId;
      if (!convId) {
        const conv = await this.prisma.agentConversation.create({
          data: {
            userEmail: user.email,
            title: question.slice(0, 80) || 'TradeDesk chat',
            agent: result.agent,
          },
        });
        convId = conv.id;
      }
      await this.prisma.agentMessage.create({
        data: { conversationId: convId, role: 'user', content: question },
      });
      const assistantMsg = await this.prisma.agentMessage.create({
        data: {
          conversationId: convId,
          role: 'assistant',
          content: result.answer,
          agent: result.agent,
          provider: result.provider,
          model: result.model,
          latencyMs: result.latencyMs,
          sourcesJson: result.sources as any,
          citationsJson: result.citationsVerified as any,
          recordsJson: result.records as any,
          stepsJson: result.steps as any,
          blockedByGuard: Boolean(result.blockedByGuard),
        },
      });
      if (toolExecs.length > 0) {
        await this.prisma.agentToolRun.createMany({
          data: toolExecs.map((t) => ({
            messageId: assistantMsg.id,
            toolName: t.tool,
            argsJson: t.args as any,
            summary: t.summary,
            ok: t.ok,
            durationMs: t.durationMs,
          })),
        });
      }
      return convId;
    } catch {
      return existingConversationId;
    }
  }

  async listConversations(userEmail: string, limit = 25) {
    if (!this.prisma?.isConnected) return [];
    return this.prisma.agentConversation.findMany({
      where: { userEmail },
      orderBy: { updatedAt: 'desc' },
      take: limit,
      select: { id: true, title: true, agent: true, createdAt: true, updatedAt: true },
    });
  }

  async getConversation(id: string, userEmail: string) {
    if (!this.prisma?.isConnected) return null;
    return this.prisma.agentConversation.findFirst({
      where: { id, userEmail },
      include: {
        messages: {
          orderBy: { createdAt: 'asc' },
          include: { toolRuns: true },
        },
      },
    });
  }

  private buildCitationCounts(toolExecs: AgentToolExecution[]): Array<{ entity: string; count: number }> {
    return toolExecs
      .filter((e) => e.ok && e.data != null)
      .map((e) => {
        const d = e.data as Record<string, any>;
        const count = typeof d.total === 'number' ? d.total : Array.isArray(d.documents) ? d.documents.length : 1;
        return { entity: e.tool, count };
      });
  }

  private buildGroundedStubAnswer(
    agent: SpecialistAgent,
    toolExecs: AgentToolExecution[],
    sources: string[],
    fallbackReason?: string,
  ): string {
    const header = fallbackReason
      ? `**${agent}** *(grounded tool summary — LLM fallback)*`
      : `**${agent}** *(grounded tool summary — LLM_PROVIDER=stub)*`;
    const lines: string[] = [header];
    for (const e of toolExecs) {
      if (!e.ok || e.data == null) continue;
      const d = e.data as Record<string, any>;
      if (e.tool === 'get_instrument') {
        lines.push(`- **Deal ${d.bank_ref_no || d.deal_no}** (${d.bank || 'N/A'}): ${d.status}, amount INR ${Number(d.amount_inr || 0).toLocaleString('en-IN')}, end date ${d.end_date || 'N/A'}.`);
      } else if (e.tool === 'list_instruments') {
        const refs = (d.items || []).slice(0, 5).map((x: any) => x.bank_ref_no || x.deal_no).join(', ');
        lines.push(`- **Instruments matched:** ${d.total}${refs ? ` (e.g. \`${refs}\`)` : ''}.`);
      } else if (e.tool === 'get_recon_breaks') {
        lines.push(`- **Open recon breaks:** ${d.total} (total abs variance INR ${Math.round(Number(d.total_abs_diff_inr || 0)).toLocaleString('en-IN')}).`);
      } else if (e.tool === 'get_bank_limits') {
        const top = (d.items || []).slice(0, 3).map((l: any) => `${l.bank_short} ${l.limit_type}: ${l.utilisation_pct}%`).join('; ');
        lines.push(`- **Bank limits checked:** ${d.total} rows${top ? ` (${top})` : ''}.`);
      } else if (e.tool === 'get_blockers') {
        lines.push(`- **Open blockers:** ${d.total}.`);
      }
    }
    if (sources.length) {
      lines.push(`- **Policy sources:** ${sources.map((s) => `\`${s}\``).join(', ')}.`);
    }
    lines.push(
      fallbackReason
        ? `- *${fallbackReason}*`
        : '- *Configure `GEMINI_API_KEY` or `OLLAMA_BASE_URL` for full natural-language synthesis.*',
    );
    return lines.join('\n');
  }
}
