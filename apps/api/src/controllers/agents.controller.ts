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
import { AiService } from '../ai.service';
import { AuthService } from '../auth.service';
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
  ) {}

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
  async askAgent(@Body() body: { question: string }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const snap = this.data.useSnapshot ? this.data.getSnapshot() : { instruments: [], bank_limits: [], recon_breaks: [], alerts: [] };
    const insts: any[] = snap.instruments || [];
    const overdue = insts.filter((i) => i.status === 'OVERDUE_FOR_CLOSURE');
    const ready = insts.filter((i) => i.status === 'READY_TO_CLOSE');
    const qLower = (body.question || '').toLowerCase();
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
    const res = await this.ai.generate(
      'ask_tradevault',
      'You are Ask TradeVault, a CFO treasury assistant for an SAP TRM LC/BG Control Tower. Answer strictly from the JSON facts provided. Cite exact bank refs and INR figures in crore/lakh. Use clean plain-English labels (e.g. "Expiring soon" instead of EXPIRING_SOON, "Issue advice" instead of ISSUE_ADVICE). Keep answers crisp (3-5 short bullets or a brief paragraph). If the answer is not in the facts, say exactly: "Not in data." Never claim to modify SAP or send bank emails.',
      `Facts:\n${JSON.stringify(facts)}\n\nQuestion: ${body.question || ''}`,
      user.email,
    );
    return {
      question: body.question,
      answer: res.text,
      provider: res.provider,
      model: res.model,
      latencyMs: res.latencyMs,
      inputHash: res.inputHash,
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
