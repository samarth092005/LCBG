import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type { Response } from 'express';
import { AiService, isDealSimulated, verifyCitations } from '../ai.service';
import { AuthService } from '../auth.service';
import { APPROVAL_GATES, getDoaLimitForRole, normalizeGateName } from '../common/blockers.util';
import { RagService } from '../rag.service';
import {
  DOC_ALLOWED_EXT,
  FINANCE_ROLES,
  MAX_UPLOAD_BYTES,
  SAP_ALLOWED_EXT,
  STMT_ALLOWED_EXT,
} from '../common/constants';
import { getRepoRoot, runPythonJson } from '../common/python-runner';
import { assertFileValid, getDataDir, sha256Buffer } from '../common/upload.util';
import { DataService, serializeJson } from '../data.service';
import { renderDraftLetter } from '../mail/templates';
import { REPORTS_CATALOG, ReportsService, toCsv, toPdfBuffer, toXlsxBuffer } from '../reports.service';

const execFileAsync = promisify(execFile);

@ApiTags('Agents')
@Controller()
export class AgentsController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
    private readonly ai: AiService,
    private readonly auth: AuthService,
    private readonly rag: RagService,
  ) {}

  @Get('rag/status')
  getRagStatus() {
    return this.rag.getStatus();
  }

  @Post('rag/index')
  async indexRagDocument(
    @Body() body: { source: string; text: string; docType?: 'POLICY' | 'TARIFF' | 'RULE' | 'DEAL_DOC' | 'RESOLUTION'; dealNo?: string; computeEmbeddings?: boolean },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    let dealIsSimulated = false;
    if (body.dealNo) {
      if (this.data.useSnapshot) {
        const inst = (this.data.getSnapshot().instruments || []).find((i: any) => i.deal_no === body.dealNo || i.bank_ref_no === body.dealNo);
        dealIsSimulated = isDealSimulated(inst);
      } else {
        const inst = await this.data.prisma.instrument.findFirst({ where: { OR: [{ dealNo: body.dealNo }, { bankRefNo: body.dealNo }] } });
        dealIsSimulated = isDealSimulated(inst);
      }
    }
    const res = await this.rag.indexDocument({ ...body, isSimulated: dealIsSimulated, userEmail: user.email });
    await this.data.logEvent(user, 'RAG_DOCUMENT_INDEXED', 'rag', body.source, null, { added: res.added, dealNo: body.dealNo });
    return { ok: true, ...res };
  }

  @Post('rag/search')
  async searchRag(@Body() body: { query: string; topK?: number; dealNo?: string }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    let dealIsSimulated = false;
    if (body?.dealNo) {
      if (this.data.useSnapshot) {
        const inst = (this.data.getSnapshot().instruments || []).find((i: any) => i.deal_no === body.dealNo || i.bank_ref_no === body.dealNo);
        dealIsSimulated = isDealSimulated(inst);
      } else {
        const inst = await this.data.prisma.instrument.findFirst({ where: { OR: [{ dealNo: body.dealNo }, { bankRefNo: body.dealNo }] } });
        dealIsSimulated = isDealSimulated(inst);
      }
    }
    const hits = await this.rag.search(body?.query || '', {
      topK: body?.topK ?? 5,
      dealNo: body?.dealNo,
      useEmbeddings: true,
      isSimulated: dealIsSimulated,
      userEmail: user.email,
    });
    return { query: body?.query || '', hits };
  }

  @Post('agents/closure-chase')
  async draftClosureChase(
    @Body() body: { deal_no?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    const scoped = (await this.data.getScopedInstruments(user)).map((i) => this.data.mapInstrument(i));
    const target = body?.deal_no
      ? scoped.filter((i) => i.deal_no === body.deal_no || i.bank_ref_no === body.deal_no)
      : scoped.filter((i) => i.status === 'OVERDUE_FOR_CLOSURE' || i.status === 'EXPIRING_SOON').slice(0, 5);
    const allSimulated = target.length > 0 && target.every((i) => isDealSimulated(i));
    const ragHits = await this.rag.search('closure checklist cancellation advice margin release', { topK: 2, isSimulated: allSimulated, userEmail: user.email });
    const aiGate = this.ai.assertAiAllowedForDeal(allSimulated, 'closure_chase', user.email);

    const buildTemplateFallback = () => {
      const first = target[0];
      if (!first) {
        return {
          subject: 'Closure follow-up — No matching deal found',
          to: '[RM Name]',
          body: 'No overdue or matching instrument was found to draft a chase letter.',
        };
      }
      const bankList = this.data.useSnapshot ? (this.data.getSnapshot().banks || []) : [];
      const bank = bankList.find((b: any) => b.id === first.bank_id || b.short_code === first.bank_short) || { short_code: first.bank_short };
      const letterType = first.kind === 'RECEIVED_BG' ? 'VERIFICATION' : first.status === 'EXPIRING_SOON' ? 'EXTENSION' : 'CANCELLATION';
      return renderDraftLetter(letterType, first, bank);
    };

    if (!aiGate.allowed) {
      const tpl = buildTemplateFallback();
      return {
        status: 'PENDING_APPROVAL',
        draftOnly: true,
        dealCount: target.length,
        draft: `${tpl.subject}\n\n${tpl.body}`,
        subject: tpl.subject,
        to: tpl.to,
        provider: 'template-fallback',
        templateFallback: true,
        blockedByGuard: true,
        sources: ragHits.map((h) => h.source),
      };
    }

    const res = await this.ai.generate(
      'closure_chase',
      'You are the Closure Chase Agent for TradeVault (DRAFT ONLY — never send emails). List the missing closure steps, estimated margin/commission impact from the facts, and write a crisp draft follow-up message for Treasury review.',
      `Deals:\n${JSON.stringify(target)}\n\nPolicy references:\n${JSON.stringify(ragHits)}`,
      user.email,
    );
    const isStub = res.provider === 'stub' || res.provider === 'stub-fallback' || res.text.includes('Stub mode active');
    if (isStub) {
      const tpl = buildTemplateFallback();
      return {
        status: 'PENDING_APPROVAL',
        draftOnly: true,
        dealCount: target.length,
        draft: `${tpl.subject}\n\n${tpl.body}`,
        subject: tpl.subject,
        to: tpl.to,
        provider: 'template-fallback',
        templateFallback: true,
        sources: ragHits.map((h) => h.source),
      };
    }
    return {
      status: 'PENDING_APPROVAL',
      draftOnly: true,
      dealCount: target.length,
      draft: res.text,
      provider: res.provider,
      templateFallback: false,
      sources: ragHits.map((h) => h.source),
    };
  }

  @Post('agents/recon-investigate')
  async draftReconInvestigation(
    @Body() body: { break_id?: string | number; break_type?: string; bank?: string; diff_inr?: number },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    const aiGate = this.ai.assertAiAllowedForDeal(false, 'recon_investigator', user.email);
    if (!aiGate.allowed) {
      return { status: 'BLOCKED_BY_GUARD', draftOnly: true, blockedByGuard: true, note: aiGate.reason, sources: [] };
    }
    const ragHits = await this.rag.search(`${body?.break_type || ''} ${body?.bank || ''} commission tariff`, { topK: 3, isSimulated: false, userEmail: user.email });
    const res = await this.ai.generate(
      'recon_investigator',
      'You are the Recon Break Investigator Agent (DRAFT ONLY). Explain the likely root cause of the SAP vs Bank break using the tariff/policy context, and draft a concise investigation note for Finance review.',
      `Break:\n${JSON.stringify(body)}\n\nTariff/Policy context:\n${JSON.stringify(ragHits)}`,
      user.email,
    );
    return {
      status: 'PENDING_APPROVAL',
      draftOnly: true,
      note: res.text,
      sources: ragHits.map((h) => h.source),
    };
  }

  @Get('agents/status')
  getAiStatus() {
    return this.ai.getStatus();
  }

  @Get('agents/logs')
  getAiLogs() {
    return { rows: this.ai.callLog };
  }

  @Post('agents/ask')
  async askAgent(
    @Body() body: { question: string; history?: Array<{ role: string; text: string }> },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    const scopedInsts = (await this.data.getScopedInstruments(user)).map((i) => this.data.mapInstrument(i));
    const snap = this.data.useSnapshot ? this.data.getSnapshot() : { bank_limits: [], recon_breaks: [], alerts: [], blockers: [] };
    const insts = scopedInsts;
    const overdue = insts.filter((i) => i.status === 'OVERDUE_FOR_CLOSURE');
    const ready = insts.filter((i) => i.status === 'READY_TO_CLOSE');
    const recentHistory = Array.isArray(body.history) ? body.history.slice(-6) : [];
    const searchText = [body.question || '', ...recentHistory.map((h) => h.text || '')].join(' ').toLowerCase();
    const qLower = searchText;
    const matched = insts
      .filter((i) => {
        const ref = String(i.bank_ref_no || '').toLowerCase();
        const deal = String(i.deal_no || '').toLowerCase();
        const refNoDash = ref.replace(/[-/]/g, '');
        const qNoDash = qLower.replace(/[-/]/g, '');
        return (ref && (qLower.includes(ref) || qNoDash.includes(refNoDash))) || (deal && qLower.includes(deal));
      })
      .slice(0, 5)
      .map((i) => ({
        deal_no: i.deal_no,
        bank_ref_no: i.bank_ref_no,
        kind: i.kind,
        status: i.status,
        bank: i.bank_short,
        counterparty: i.counterparty_name,
        amount_inr: i.amount_inr,
        currency: i.currency,
        margin_inr: i.required_margin_inr,
        start_date: i.start_date,
        end_date: i.end_date,
        claim_expiry_date: i.claim_expiry_date,
        maturity_date: i.maturity_date,
        docs_on_file: i.docs || [],
        open_blockers: (snap.blockers || []).filter((b: any) => b.deal_no === i.deal_no && b.status !== 'RESOLVED').map((b: any) => b.why),
        open_alerts: (snap.alerts || []).filter((a: any) => a.deal_no === i.deal_no && a.status === 'OPEN').map((a: any) => a.title),
        commission_wasted_inr: i.commission_wasted_to_date,
      }));
    const asOf = await this.data.getAsOfDate();
    const facts = {
      as_of: asOf,
      matched_deals: matched,
      total_instruments: insts.length,
      open_count: insts.filter((i) => i.status !== 'CLOSED').length,
      overdue_count: overdue.length,
      overdue_deals: overdue.slice(0, 12).map((i) => ({
        bank_ref_no: i.bank_ref_no,
        bank: i.bank_short,
        counterparty: i.counterparty_name,
        amount_inr: i.amount_inr,
        margin_inr: i.required_margin_inr,
        claim_expiry: i.claim_expiry_date,
        commission_wasted_inr: i.commission_wasted_to_date,
      })),
      ready_to_close_count: ready.length,
      ready_deals: ready.slice(0, 10).map((i) => ({ bank_ref_no: i.bank_ref_no, bank: i.bank_short, amount_inr: i.amount_inr, margin_inr: i.required_margin_inr })),
      bank_limits: (snap.bank_limits || []).map((l: any) => ({
        bank: l.bank_short,
        bucket: l.limit_type,
        sanctioned_inr: l.sanctioned_inr,
        used_inr: l.used_inr,
        headroom_inr: l.headroom_inr,
        utilisation_pct: l.utilisation_pct,
      })),
      open_recon_breaks: (snap.recon_breaks || []).filter((b: any) => b.status === 'OPEN').slice(0, 12).map((b: any) => ({
        bank: b.bank,
        type: b.break_type,
        diff_inr: b.diff_inr,
      })),
    };
    const firstDeal = matched[0];
    const isSimContext = matched.length > 0
      ? matched.every((m) => isDealSimulated(insts.find((i) => i.deal_no === m.deal_no)))
      : insts.length > 0 && insts.every((i) => isDealSimulated(i));
    const aiGate = this.ai.assertAiAllowedForDeal(isSimContext, 'ask_tradevault', user.email);
    if (!aiGate.allowed) {
      return {
        question: body.question,
        answer: aiGate.reason,
        blockedByGuard: true,
        provider: 'guard',
        model: 'ai-data-guard',
        latencyMs: 0,
        sources: [],
        citations: [],
      };
    }
    const firstDealNo = firstDeal?.deal_no;
    const ragHits = await this.rag.search(body.question || '', { topK: 3, dealNo: firstDealNo, useEmbeddings: true, isSimulated: isSimContext, userEmail: user.email });
    const ragBlock = ragHits.length
      ? `Policy / Document Sources:\n${ragHits.map((h) => `[${h.source}] ${h.text}`).join('\n')}\n\n`
      : '';
    const historyBlock = recentHistory.length
      ? `Recent conversation:\n${recentHistory.map((h) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${h.text}`).join('\n')}\n\n`
      : '';
    const res = await this.ai.generate(
      'ask_tradevault',
      'You are Ask TradeVault, a CFO treasury assistant for an SAP TRM LC/BG Control Tower. Ground all numbers, deal details, dates, and statuses strictly in the JSON facts provided — never invent figures. Use plain-English labels (e.g. "Expiring soon" instead of EXPIRING_SOON, "Issue advice" instead of ISSUE_ADVICE). Use the recent conversation to resolve follow-ups like "this deal" or "the issue". When asked for steps to clear/resolve an issue (expiring LC/BG, overdue closure, missing docs, recon break), provide crisp practical step-by-step actions referencing the matched deal. Only say "Not in data." if asked for a specific figure or deal that is missing from the facts. Keep answers concise (3-6 bullets). Never claim to modify SAP or send bank emails.',
      `Facts:\n${JSON.stringify(facts)}\n\n${ragBlock}${historyBlock}Question: ${body.question || ''}`,
      user.email,
    );
    const allowedRefs = insts.flatMap((i) => [String(i.deal_no || ''), String(i.bank_ref_no || '')]);
    const citationCheck = verifyCitations(res.text, allowedRefs);
    return {
      question: body.question,
      answer: res.text,
      provider: res.provider,
      model: res.model,
      latencyMs: res.latencyMs,
      inputHash: res.inputHash,
      sources: ragHits.map((h) => ({ source: h.source, docType: h.docType, dealNo: h.dealNo, score: h.score })),
      citationsVerified: citationCheck,
      citations: [
        { entity: 'overdue_deals', count: overdue.length },
        { entity: 'bank_limits', count: (snap.bank_limits || []).length },
        { entity: 'open_recon_breaks', count: (snap.recon_breaks || []).filter((b: any) => b.status === 'OPEN').length },
      ],
    };
  }

  @Post('agents/explain')
  async explainDeal(@Body() body: { instrumentId: string; blocker?: string }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const snap = this.data.useSnapshot ? this.data.getSnapshot() : { instruments: [] };
    const inst = (snap.instruments || []).find((i: any) => String(i.id) === String(body.instrumentId) || i.bank_ref_no === body.instrumentId);
    if (!inst) throw new NotFoundException('Instrument not found');
    const aiGate = this.ai.assertAiAllowedForDeal(isDealSimulated(inst), 'blocker_explainer', user.email);
    if (!aiGate.allowed) {
      return { explanation: aiGate.reason, blockedByGuard: true, provider: 'guard', model: 'ai-data-guard', latencyMs: 0 };
    }
    const res = await this.ai.generate(
      'blocker_explainer',
      'Explain this LC/BG status or blocker in exactly 2 crisp plain-English sentences: (1) why it matters or is stuck using only supplied facts, (2) the exact next step and owner. Never invent dates or amounts.',
      JSON.stringify({ blocker: body.blocker || inst.status, deal: { bank_ref_no: inst.bank_ref_no, kind: inst.kind, bank: inst.bank_short, counterparty: inst.counterparty_name, amount_inr: inst.amount_inr, margin_inr: inst.required_margin_inr, end_date: inst.end_date, claim_expiry_date: inst.claim_expiry_date, status: inst.status, commission_wasted_to_date: inst.commission_wasted_to_date } }),
      user.email,
    );
    return { explanation: res.text, provider: res.provider, model: res.model, latencyMs: res.latencyMs };
  }

  @Post('agents/draft')
  async draftWithAi(@Body() body: { instrumentId: string; letterType: string }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const snap = this.data.useSnapshot ? this.data.getSnapshot() : { instruments: [] };
    const inst = (snap.instruments || []).find((i: any) => String(i.id) === String(body.instrumentId) || i.bank_ref_no === body.instrumentId);
    if (!inst) throw new NotFoundException('Instrument not found');
    const aiGate = this.ai.assertAiAllowedForDeal(isDealSimulated(inst), 'draft_writer', user.email);
    if (!aiGate.allowed) {
      const bank = (snap.banks || []).find((b: any) => b.id === inst.bank_id || b.short_code === inst.bank_short) || { short_code: inst.bank_short };
      const tpl = renderDraftLetter(body.letterType || 'CANCELLATION', inst, bank);
      return { draft: `${tpl.subject}\n\n${tpl.body}`, sent: false, blockedByGuard: true, templateFallback: true, provider: 'template-fallback', model: 'template-v1', latencyMs: 0 };
    }
    const res = await this.ai.generate(
      'draft_writer',
      'Draft a concise, formal Indian corporate banking letter based strictly on the provided deal facts. Use [to be filled] for any missing details. Never say it has been sent.',
      `Letter type: ${body.letterType}\nDeal: ${JSON.stringify({ bank_ref_no: inst.bank_ref_no, bank: inst.bank_short, counterparty: inst.counterparty_name, amount_inr: inst.amount_inr, start_date: inst.start_date, end_date: inst.end_date, claim_expiry_date: inst.claim_expiry_date, margin_fd_no: inst.margin_fd_no })}`,
      user.email,
    );
    return { draft: res.text, sent: false, provider: res.provider, model: res.model, latencyMs: res.latencyMs };
  }

  @Post('agents/narrative')
  async reconNarrative(@Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const snap = this.data.useSnapshot ? this.data.getSnapshot() : { recon_breaks: [] };
    const breaks = snap.recon_breaks || [];
    const aiGate = this.ai.assertAiAllowedForDeal(false, 'month_end_narrative', user.email);
    if (!aiGate.allowed) {
      return { narrative: aiGate.reason, blockedByGuard: true, provider: 'guard', model: 'ai-data-guard', latencyMs: 0, summary: { total_breaks: breaks.length } };
    }
    const asOf = await this.data.getAsOfDate();
    const summary = {
      as_of: asOf,
      total_breaks: breaks.length,
      open_breaks: breaks.filter((b: any) => b.status === 'OPEN').length,
      by_bank: breaks.reduce((acc: any, b: any) => { acc[b.bank || 'FI'] = (acc[b.bank || 'FI'] || 0) + 1; return acc; }, {}),
      sample: breaks.slice(0, 10).map((b: any) => ({ bank: b.bank, type: b.break_type, diff_inr: b.diff_inr, status: b.status })),
    };
    const res = await this.ai.generate(
      'month_end_narrative',
      'Write a crisp 4-bullet executive month-end reconciliation summary using ONLY the exact numbers provided. Highlight open breaks, banks needing follow-up, and whether period sign-off is blocked.',
      JSON.stringify(summary),
      user.email,
    );
    return { narrative: res.text, provider: res.provider, model: res.model, latencyMs: res.latencyMs, summary };
  }

  @Get('agents/proposals')
  async listProposals(@Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const settings = await this.data.getSettingsMap();
      return {
        enabled: Boolean(settings.agents_enabled),
        gates: [...APPROVAL_GATES],
        rows: snap.agent_proposals || [],
      };
    }
    const settings = await this.data.getSettingsMap();
    const rows = await this.data.prisma.agentProposal.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
    return serializeJson({
      enabled: Boolean(settings.agents_enabled),
      gates: [...APPROVAL_GATES],
      rows: rows.map((r) => {
        const p = (r.payload || {}) as Record<string, unknown>;
        return {
          id: String(r.id),
          gate: normalizeGateName(r.proposalType || r.agent),
          agent: r.agent,
          instrument_id: r.instrumentId ? String(r.instrumentId) : null,
          proposal_type: r.proposalType,
          summary: String(p.summary || ''),
          deal_no: p.deal_no || null,
          amount_inr: Number(p.amount_inr || 0),
          confidence: r.confidence ? Number(r.confidence) : 1,
          status: r.status,
          created_by: String(p.created_by || ''),
          review_note: r.reviewNote,
          reviewed_at: r.reviewedAt?.toISOString() || null,
          created_at: r.createdAt.toISOString(),
        };
      }),
    });
  }

  @Post('agents/proposals')
  async createProposal(
    @Body()
    body: {
      agent?: string;
      gate?: string;
      instrument_id?: string;
      deal_no?: string;
      amount_inr?: number;
      proposal_type?: string;
      summary: string;
      confidence?: number;
    },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const gate = normalizeGateName(body.gate || body.proposal_type || body.agent);
    const proposal = {
      id: `prop-${Date.now()}`,
      gate,
      agent: gate,
      instrument_id: body.instrument_id || null,
      deal_no: body.deal_no || null,
      amount_inr: Number(body.amount_inr || 0),
      proposal_type: body.proposal_type || gate,
      summary: body.summary || `${gate} approval awaiting review.`,
      confidence: body.confidence ?? 1.0,
      status: 'PENDING',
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
        instrumentId: body.instrument_id && /^\d+$/.test(String(body.instrument_id)) ? BigInt(body.instrument_id) : null,
        proposalType: gate,
        payload: {
          summary: proposal.summary,
          deal_no: proposal.deal_no,
          amount_inr: proposal.amount_inr,
          created_by: user.email,
        },
        confidence: proposal.confidence,
        status: 'PENDING',
      },
    });
    return serializeJson({ ok: true, proposal: { ...proposal, id: String(created.id) } });
  }

  @Post('agents/proposals/:id/approve')
  async approveProposal(
    @Param('id') id: string,
    @Body() body: { note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    if (!['CFO', 'TREASURY_HEAD', 'TREASURY', 'ADMIN'].includes(user.role)) {
      throw new ForbiddenException('Insufficient role to approve gate proposals.');
    }
    const doaLimit = getDoaLimitForRole(user.role);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const prop = (snap.agent_proposals || []).find((p: any) => String(p.id) === String(id));
      if (!prop) throw new NotFoundException('Proposal not found');
      this.auth.assertMakerNotChecker(prop.created_by || '', user.email, 'approval gate');
      const amt = Number(prop.amount_inr || 0);
      if (amt > 0 && amt > doaLimit) {
        throw new ForbiddenException(`DoA limit exceeded: role ${user.role} can approve up to Rs ${doaLimit}, proposal is Rs ${amt}.`);
      }
      prop.status = 'APPROVED';
      prop.reviewed_by = user.email;
      prop.review_note = body?.note || 'Approved';
      prop.reviewed_at = new Date().toISOString();
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'APPROVAL_GRANTED', 'agent_proposal', id, null, { gate: prop.gate, amount_inr: amt, note: prop.review_note });
      return { ok: true, proposal: prop };
    }
    const existing = await this.data.prisma.agentProposal.findUnique({ where: { id: BigInt(id) } });
    if (!existing) throw new NotFoundException('Proposal not found');
    const payload = (existing.payload || {}) as Record<string, unknown>;
    this.auth.assertMakerNotChecker(String(payload.created_by || ''), user.email, 'approval gate');
    const amt = Number(payload.amount_inr || 0);
    if (amt > 0 && amt > doaLimit) {
      throw new ForbiddenException(`DoA limit exceeded: role ${user.role} can approve up to Rs ${doaLimit}, proposal is Rs ${amt}.`);
    }
    const updated = await this.data.prisma.agentProposal.update({
      where: { id: existing.id },
      data: {
        status: 'APPROVED',
        reviewedBy: user.id ? BigInt(user.id) : null,
        reviewNote: body?.note || 'Approved',
        reviewedAt: new Date(),
      },
    });
    await this.data.logEvent(user, 'APPROVAL_GRANTED', 'agent_proposal', id, { status: existing.status }, { status: 'APPROVED', note: body?.note || 'Approved' });
    return serializeJson({ ok: true, id, status: 'APPROVED', proposal: updated });
  }

  @Post('agents/proposals/:id/reject')
  async rejectProposal(
    @Param('id') id: string,
    @Body() body: { note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const prop = (snap.agent_proposals || []).find((p: any) => String(p.id) === String(id));
      if (!prop) throw new NotFoundException('Proposal not found');
      prop.status = 'REJECTED';
      prop.reviewed_by = user.email;
      prop.review_note = body?.note || 'Rejected by reviewer';
      prop.reviewed_at = new Date().toISOString();
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'APPROVAL_REJECTED', 'agent_proposal', id, null, { note: prop.review_note });
      return { ok: true, proposal: prop };
    }
    const existing = await this.data.prisma.agentProposal.findUnique({ where: { id: BigInt(id) } });
    if (!existing) throw new NotFoundException('Proposal not found');
    const updated = await this.data.prisma.agentProposal.update({
      where: { id: existing.id },
      data: {
        status: 'REJECTED',
        reviewedBy: user.id ? BigInt(user.id) : null,
        reviewNote: body?.note || 'Rejected by reviewer',
        reviewedAt: new Date(),
      },
    });
    await this.data.logEvent(user, 'APPROVAL_REJECTED', 'agent_proposal', id, { status: existing.status }, { status: 'REJECTED', note: body?.note || 'Rejected by reviewer' });
    return serializeJson({ ok: true, id, status: 'REJECTED', proposal: updated });
  }
}
