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
import { AiService, verifyCitations } from '../ai.service';
import { AuthService } from '../auth.service';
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
    const res = await this.rag.indexDocument(body);
    await this.data.logEvent(user, 'RAG_DOCUMENT_INDEXED', 'rag', body.source, null, { added: res.added, dealNo: body.dealNo });
    return { ok: true, ...res };
  }

  @Post('rag/search')
  async searchRag(@Body() body: { query: string; topK?: number; dealNo?: string }) {
    const hits = await this.rag.search(body?.query || '', { topK: body?.topK ?? 5, dealNo: body?.dealNo, useEmbeddings: true });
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
    const ragHits = await this.rag.search('closure checklist cancellation advice margin release', { topK: 2 });
    const res = await this.ai.generate(
      'closure_chase',
      'You are the Closure Chase Agent for TradeVault (DRAFT ONLY — never send emails). List the missing closure steps, estimated margin/commission impact from the facts, and write a crisp draft follow-up message for Treasury review.',
      `Deals:\n${JSON.stringify(target)}\n\nPolicy references:\n${JSON.stringify(ragHits)}`,
      user.email,
    );
    return {
      status: 'PENDING_APPROVAL',
      draftOnly: true,
      dealCount: target.length,
      draft: res.text,
      sources: ragHits.map((h) => h.source),
    };
  }

  @Post('agents/recon-investigate')
  async draftReconInvestigation(
    @Body() body: { break_id?: string | number; break_type?: string; bank?: string; diff_inr?: number },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    const ragHits = await this.rag.search(`${body?.break_type || ''} ${body?.bank || ''} commission tariff`, { topK: 3 });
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

  @Get('agents/proposals')
  async getProposals() {
    const settings = await this.data.getSettingsMap();
    const rows = await this.data.prisma.agentProposal.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
    return serializeJson({ enabled: Boolean(settings.agents_enabled), rows });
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
    const firstDealNo = matched[0]?.deal_no;
    const ragHits = await this.rag.search(body.question || '', { topK: 3, dealNo: firstDealNo, useEmbeddings: true });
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
      return { rows: snap.agent_proposals || [] };
    }
    return { rows: [] };
  }

  @Post('agents/proposals')
  async createProposal(
    @Body() body: { agent?: string; instrument_id?: string; proposal_type: string; summary: string; confidence?: number },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    const proposal = {
      id: `prop-${Date.now()}`,
      agent: body.agent || 'WATCHER',
      instrument_id: body.instrument_id || null,
      proposal_type: body.proposal_type || 'REVIEW_SUGGESTION',
      summary: body.summary || 'AI-proposed action awaiting human review.',
      confidence: body.confidence ?? 0.85,
      status: 'PENDING',
      created_by: user.email,
      created_at: new Date().toISOString(),
    };
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      snap.agent_proposals = [proposal, ...(snap.agent_proposals || [])].slice(0, 100);
      this.data.persistSnapshot();
    }
    return { ok: true, proposal };
  }

  @Post('agents/proposals/:id/approve')
  async approveProposal(
    @Param('id') id: string,
    @Body() body: { note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    if (!['CFO', 'TREASURY_HEAD', 'TREASURY', 'ADMIN'].includes(user.role)) {
      throw new ForbiddenException('Insufficient role to approve AI proposals.');
    }
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const prop = (snap.agent_proposals || []).find((p: any) => String(p.id) === String(id));
      if (!prop) throw new NotFoundException('Proposal not found');
      this.auth.assertMakerNotChecker(prop.created_by || '', user.email, 'AI proposal approval');
      prop.status = 'APPROVED';
      prop.reviewed_by = user.email;
      prop.review_note = body?.note || 'Approved by Treasury';
      prop.reviewed_at = new Date().toISOString();
      this.data.persistSnapshot();
      return { ok: true, proposal: prop };
    }
    return { ok: true, id, status: 'APPROVED' };
  }

  @Post('agents/proposals/:id/reject')
  async rejectProposal(
    @Param('id') id: string,
    @Body() body: { note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const prop = (snap.agent_proposals || []).find((p: any) => String(p.id) === String(id));
      if (!prop) throw new NotFoundException('Proposal not found');
      prop.status = 'REJECTED';
      prop.reviewed_by = user.email;
      prop.review_note = body?.note || 'Rejected by reviewer';
      prop.reviewed_at = new Date().toISOString();
      this.data.persistSnapshot();
      return { ok: true, proposal: prop };
    }
    return { ok: true, id, status: 'REJECTED' };
  }
}
