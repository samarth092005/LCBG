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
import { AgentOrchestratorService, type SpecialistAgent } from '../agent-orchestrator.service';
import { AgentToolsService } from '../agent-tools.service';
import { AiService, isDealSimulated, verifyCitations } from '../ai.service';
import { AuthService, normalizeRole } from '../auth.service';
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
    private readonly tools: AgentToolsService,
    private readonly orchestrator: AgentOrchestratorService,
  ) {}

  @Get('agents/tools')
  listAgentTools() {
    return { tools: this.tools.listTools() };
  }

  @Get('agents/conversations')
  async listConversations(@Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const rows = await this.orchestrator.listConversations(user.email);
    return { rows };
  }

  @Get('agents/conversations/:id')
  async getConversation(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const conv = await this.orchestrator.getConversation(id, user.email);
    if (!conv) throw new NotFoundException('Conversation not found');
    return conv;
  }

  @Post('agents/orchestrate')
  async orchestrateAgent(
    @Body() body: { question: string; history?: Array<{ role: string; text: string }>; agent?: SpecialistAgent; conversationId?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    return this.orchestrator.run(body?.question || '', user, {
      history: body?.history,
      agentOverride: body?.agent,
      conversationId: body?.conversationId,
    });
  }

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
      'You are the Closure Chase Agent for TradeDesk (DRAFT ONLY — never send emails). List the missing closure steps, estimated margin/commission impact from the facts, and write a crisp draft follow-up message for Treasury review.',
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
    @Body() body: {
      break_id?: string | number;
      check_id?: string;
      break_type?: string;
      deal_no?: string;
      bank?: string;
      sap_value?: string | number | null;
      bank_value?: string | number | null;
      diff_inr?: number;
      diff_inr_fmt?: string;
      as_of?: string;
    },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    const asOf = body?.as_of || (await this.data.getAsOfDate());
    const scoped = (await this.data.getScopedInstruments(user)).map((i) => this.data.mapInstrument(i));
    const isSimContext = scoped.length > 0 && scoped.every((i) => isDealSimulated(i));
    const aiGate = this.ai.assertAiAllowedForDeal(isSimContext, 'recon_investigator', user.email);
    if (!aiGate.allowed) {
      return { status: 'BLOCKED_BY_GUARD', draftOnly: true, blockedByGuard: true, note: aiGate.reason, sources: [] };
    }
    const amt = Number(body?.diff_inr || 0);
    const abs = Math.abs(amt);
    const sign = amt < 0 ? '-' : '';
    const diffFmt = body?.diff_inr_fmt || (
      abs >= 1e7 ? `${sign}₹${(abs / 1e7).toFixed(2)} cr` :
      abs >= 1e5 ? `${sign}₹${(abs / 1e5).toFixed(2)} L` :
      abs === 0 ? '₹0 (terms mismatch)' : `${sign}₹${Math.round(abs).toLocaleString('en-IN')}`
    );
    const ragHits = await this.rag.search(
      `${body?.break_type || ''} ${body?.sap_value || ''} ${body?.bank_value || ''} ${body?.bank || ''}`,
      { topK: 3, isSimulated: isSimContext, userEmail: user.email },
    );
    const systemPrompt =
      'You are the TradeDesk Recon Break Investigator (DRAFT ONLY, Indian SAP TRM). ' +
      'Output PLAIN TEXT ONLY — NO markdown headings (###), NO horizontal rules (---), NO checkboxes ([ ]). ' +
      'NEVER invent dates; use ONLY the provided as_of date. ' +
      'NEVER use USD/M notation (like ₹50M); copy diff_inr_fmt verbatim (e.g. ₹5.00 cr or ₹0.42 L). ' +
      'Base your root cause STRICTLY on comparing sap_value vs bank_value: ' +
      '- If SAP says OPEN/ACTIVE/OVERDUE_FOR_CLOSURE and BANK says CANCELLED -> BG is already cancelled at bank, SAP closure pending (cite R11: attach bank cancellation advice & close to free NFB limit/margin). ' +
      '- If COMMISSION_OVER/UNDER/CHARGE_AFTER_CANCEL -> cite R05 (sanction tariff check / post-cancel fee claim). ' +
      '- If TERMS_DIFFER -> cite R02 (exact party/terms match). ' +
      '- If FLOW_NOT_POSTED -> cite R15/TBB1 (TRM flow pending FI posting). ' +
      'Format strictly as 4 short lines:\n' +
      'Summary: ...\nLikely Cause: ...\nRule: ...\nNext Action: ...';
    const userPrompt =
      `as_of: ${asOf}\n` +
      `check_id: ${body?.check_id || 'N/A'}\n` +
      `break_type: ${body?.break_type || 'N/A'}\n` +
      `deal_no: ${body?.deal_no || 'N/A'}\n` +
      `bank: ${body?.bank || 'N/A'}\n` +
      `sap_value: ${body?.sap_value ?? 'Missing'}\n` +
      `bank_value: ${body?.bank_value ?? 'Missing'}\n` +
      `diff_inr_fmt: ${diffFmt}\n\n` +
      `Policy context:\n${JSON.stringify(ragHits.map((h) => ({ source: h.source, text: String(h.text || '').slice(0, 300) })))}`;
    const res = await this.ai.generate('recon_investigator', systemPrompt, userPrompt, user.email);
    const cleaned = String(res.text || '').replace(/^#{1,6}\s*/gm, '').replace(/\*\*/g, '').replace(/^---+$/gm, '').trim();
    return {
      status: 'PENDING_APPROVAL',
      draftOnly: true,
      as_of: asOf,
      diff_inr_fmt: diffFmt,
      note: cleaned,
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
    @Body() body: { question: string; history?: Array<{ role: string; text: string }>; agent?: SpecialistAgent; conversationId?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    return this.orchestrator.run(body?.question || '', user, {
      history: body?.history,
      agentOverride: body?.agent,
      conversationId: body?.conversationId,
    });
  }

  @Post('agents/explain')
  async explainDeal(
    @Body() body: { instrumentId?: string; instrument_id?: string; deal_no?: string; blocker?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    const lookup = String(body.instrumentId || body.instrument_id || body.deal_no || '').trim();
    const snap = this.data.useSnapshot ? this.data.getSnapshot() : { instruments: [] };
    const inst = (snap.instruments || []).find(
      (i: any) => String(i.id) === lookup || i.deal_no === lookup || i.bank_ref_no === lookup,
    );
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
  async draftWithAi(
    @Body() body: { instrumentId?: string; instrument_id?: string; deal_no?: string; letterType?: string; purpose?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    const lookup = String(body.instrumentId || body.instrument_id || body.deal_no || '').trim();
    const letterType = body.letterType || body.purpose || 'CANCELLATION';
    const snap = this.data.useSnapshot ? this.data.getSnapshot() : { instruments: [], banks: [] };
    const inst = (snap.instruments || []).find(
      (i: any) => String(i.id) === lookup || i.deal_no === lookup || i.bank_ref_no === lookup,
    );
    if (!inst) throw new NotFoundException('Instrument not found');
    const buildTemplate = () => {
      const bank = (snap.banks || []).find((b: any) => b.id === inst.bank_id || b.short_code === inst.bank_short) || { short_code: inst.bank_short };
      return renderDraftLetter(letterType, inst, bank);
    };
    const aiGate = this.ai.assertAiAllowedForDeal(isDealSimulated(inst), 'draft_writer', user.email);
    if (!aiGate.allowed) {
      const tpl = buildTemplate();
      return { draft: `${tpl.subject}\n\n${tpl.body}`, sent: false, blockedByGuard: true, templateFallback: true, provider: 'template-fallback', model: 'template-v1', latencyMs: 0 };
    }
    const res = await this.ai.generate(
      'draft_writer',
      'Draft a concise, formal Indian corporate banking letter based strictly on the provided deal facts. Use [to be filled] for any missing details. Never say it has been sent.',
      `Letter type: ${letterType}\nDeal: ${JSON.stringify({ bank_ref_no: inst.bank_ref_no, bank: inst.bank_short, counterparty: inst.counterparty_name, amount_inr: inst.amount_inr, start_date: inst.start_date, end_date: inst.end_date, claim_expiry_date: inst.claim_expiry_date, margin_fd_no: inst.margin_fd_no })}`,
      user.email,
    );
    if (res.provider === 'stub' || res.provider === 'stub-fallback' || res.text.includes('Stub mode active')) {
      const tpl = buildTemplate();
      return { draft: `${tpl.subject}\n\n${tpl.body}`, sent: false, templateFallback: true, provider: 'template-fallback', model: 'template-v1', latencyMs: res.latencyMs };
    }
    return { draft: res.text, sent: false, provider: res.provider, model: res.model, latencyMs: res.latencyMs };
  }

  @Post('agents/narrative')
  async reconNarrative(@Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const snap = this.data.useSnapshot ? this.data.getSnapshot() : { recon_breaks: [] };
    const breaks = snap.recon_breaks || [];
    const scoped = (await this.data.getScopedInstruments(user)).map((i) => this.data.mapInstrument(i));
    const isSimContext = scoped.length > 0 && scoped.every((i) => isDealSimulated(i));
    const aiGate = this.ai.assertAiAllowedForDeal(isSimContext, 'month_end_narrative', user.email);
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
    const rows = await this.data.prisma.agentProposal.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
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
    this.auth.assertMakerOnly(user.role, 'creating approval proposals');
    const gate = normalizeGateName(body.gate || body.proposal_type || body.agent);
    if (this.data.useSnapshot && body.deal_no) {
      const existingPending = (this.data.getSnapshot().agent_proposals || []).find(
        (p: any) => p.status === 'PENDING' && p.deal_no === body.deal_no && normalizeGateName(p.gate || p.agent) === gate,
      );
      if (existingPending) {
        throw new ConflictException(`A pending ${gate} proposal already exists for ${body.deal_no}.`);
      }
    }
    // Map normalized APPROVER role to CFO DoA rank for Python G10 check
    const guardrailRole = user.role === 'APPROVER' ? 'CFO' : 'TREASURY';
    const guardrails = await this.tools.evaluateGuardrails({
      proposal_type: body.proposal_type || gate,
      request_amount_inr: Number(body.amount_inr || 0) || undefined,
      approver_role: guardrailRole,
    });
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
      guardrail_result: guardrails,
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
        guardrailResult: guardrails as any,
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
    if (normalizeRole(user.role) !== 'APPROVER') {
      throw new ForbiddenException('Only APPROVER role can approve gate proposals.');
    }
    const doaLimit = getDoaLimitForRole(user.role);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const prop = (snap.agent_proposals || []).find((p: any) => String(p.id) === String(id));
      if (!prop) throw new NotFoundException('Proposal not found');
      if (String(prop.guardrail_result?.overall || '').toUpperCase() === 'BLOCK') {
        const list = prop.guardrail_result?.rules || prop.guardrail_result?.checks || [];
        const failed = list
          .filter((c: any) => String(c.status || '').toUpperCase() === 'BLOCK')
          .map((c: any) => `${c.rule_id || c.code || c.rule || 'RULE'}: ${c.message || c.reason || c.detail || 'Blocked'}`)
          .join('; ');
        throw new ConflictException(
          failed ? `Approval blocked by guardrails — ${failed}` : 'Approval blocked by G1–G11 guardrails.',
        );
      }
      this.auth.assertMakerNotChecker(prop.created_by || '', user.email, 'approval gate');
      const amt = Number(prop.amount_inr || 0);
      if (amt > 0 && amt > doaLimit) {
        throw new ForbiddenException(`DoA limit exceeded: role ${user.role} can approve up to Rs ${doaLimit}, proposal is Rs ${amt}.`);
      }
      prop.status = 'APPROVED';
      prop.reviewed_by = user.email;
      prop.review_note = body?.note || 'Approved';
      prop.reviewed_at = new Date().toISOString();
      // E1: Gate 1 approval moves request from REQUESTED/IN_APPROVAL -> APPROVED_CREATE_IN_SAP
      const gateType = String(prop.gate || prop.agent || '').toUpperCase();
      if (gateType === 'CREATION' && prop.deal_no) {
        const reqInst = (snap.instruments || []).find((i: any) => i.deal_no === prop.deal_no);
        if (reqInst && (reqInst.status === 'REQUESTED' || reqInst.status === 'IN_APPROVAL')) {
          reqInst.status = 'APPROVED_CREATE_IN_SAP';
        }
      }
      const doaTier = amt > 500_000_000 ? 'BOARD_ESCALATION' : amt > 50_000_000 ? 'CFO' : 'STANDARD';
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'APPROVAL_GRANTED', 'agent_proposal', id, null, {
        gate: prop.gate,
        deal_no: prop.deal_no || null,
        instrument_id: prop.instrument_id || null,
        requester: prop.created_by || null,
        approver: user.email,
        doa_tier: doaTier,
        amount_inr: amt,
        note: prop.review_note,
      });
      return { ok: true, proposal: prop };
    }
    const existing = await this.data.prisma.agentProposal.findUnique({ where: { id: BigInt(id) } });
    if (!existing) throw new NotFoundException('Proposal not found');
    const gr = (existing.guardrailResult || {}) as {
      overall?: string;
      rules?: Array<{ rule_id?: string; code?: string; rule?: string; status?: string; message?: string; reason?: string; detail?: string }>;
      checks?: Array<{ rule_id?: string; code?: string; rule?: string; status?: string; message?: string; reason?: string; detail?: string }>;
    };
    if (String(gr.overall || '').toUpperCase() === 'BLOCK') {
      const list = gr.rules || gr.checks || [];
      const failed = list
        .filter((c) => String(c.status || '').toUpperCase() === 'BLOCK')
        .map((c) => `${c.rule_id || c.code || c.rule || 'RULE'}: ${c.message || c.reason || c.detail || 'Blocked'}`)
        .join('; ');
      throw new ConflictException(
        failed ? `Approval blocked by guardrails — ${failed}` : 'Approval blocked by G1–G11 guardrails.',
      );
    }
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
        reviewedBy: user.id && /^\d+$/.test(String(user.id)) ? BigInt(user.id) : null,
        reviewNote: body?.note || 'Approved',
        reviewedAt: new Date(),
      },
    });
    // E1: Gate 1 approval moves request from REQUESTED/IN_APPROVAL -> APPROVED_CREATE_IN_SAP
    if (String(existing.proposalType || existing.agent || '').toUpperCase() === 'CREATION' && existing.instrumentId) {
      const linked = await this.data.prisma.instrument.findUnique({ where: { id: existing.instrumentId } });
      if (linked && (linked.status === 'REQUESTED' || linked.status === 'IN_APPROVAL')) {
        await this.data.prisma.instrument.update({
          where: { id: linked.id },
          data: { status: 'APPROVED_CREATE_IN_SAP' },
        });
      }
    }
    const doaTier = amt > 500_000_000 ? 'BOARD_ESCALATION' : amt > 50_000_000 ? 'CFO' : 'STANDARD';
    await this.data.logEvent(
      user,
      'APPROVAL_GRANTED',
      'agent_proposal',
      id,
      { status: existing.status },
      {
        status: 'APPROVED',
        gate: existing.proposalType || existing.agent,
        deal_no: payload.deal_no || null,
        requester: payload.created_by || null,
        approver: user.email,
        doa_tier: doaTier,
        amount_inr: amt,
        note: body?.note || 'Approved',
      },
      existing.instrumentId,
    );
    return serializeJson({ ok: true, id, status: 'APPROVED', proposal: updated });
  }

  @Post('agents/proposals/:id/reject')
  async rejectProposal(
    @Param('id') id: string,
    @Body() body: { note?: string; action?: 'RETURN' | 'REJECT' },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const nextStatus = body?.action === 'REJECT' ? 'REJECTED' : 'RETURNED';
    const noteText = (body?.note || '').trim() || (nextStatus === 'RETURNED' ? 'Returned for rework' : 'Rejected by reviewer');
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const prop = (snap.agent_proposals || []).find((p: any) => String(p.id) === String(id));
      if (!prop) throw new NotFoundException('Proposal not found');
      prop.status = nextStatus;
      prop.reviewed_by = user.email;
      prop.review_note = noteText;
      prop.reviewed_at = new Date().toISOString();
      this.data.persistSnapshot();
      await this.data.logEvent(user, nextStatus === 'RETURNED' ? 'APPROVAL_RETURNED' : 'APPROVAL_REJECTED', 'agent_proposal', id, null, {
        gate: prop.gate,
        deal_no: prop.deal_no || null,
        instrument_id: prop.instrument_id || null,
        requester: prop.created_by || null,
        approver: user.email,
        note: noteText,
      });
      return { ok: true, proposal: prop };
    }
    const existing = await this.data.prisma.agentProposal.findUnique({ where: { id: BigInt(id) } });
    if (!existing) throw new NotFoundException('Proposal not found');
    const rejPayload = (existing.payload || {}) as Record<string, unknown>;
    const updated = await this.data.prisma.agentProposal.update({
      where: { id: existing.id },
      data: {
        status: nextStatus,
        reviewedBy: user.id && /^\d+$/.test(String(user.id)) ? BigInt(user.id) : null,
        reviewNote: noteText,
        reviewedAt: new Date(),
      },
    });
    await this.data.logEvent(
      user,
      nextStatus === 'RETURNED' ? 'APPROVAL_RETURNED' : 'APPROVAL_REJECTED',
      'agent_proposal',
      id,
      { status: existing.status },
      {
        status: nextStatus,
        gate: existing.proposalType || existing.agent,
        deal_no: rejPayload.deal_no || null,
        requester: rejPayload.created_by || null,
        approver: user.email,
        note: noteText,
      },
      existing.instrumentId,
    );
    return serializeJson({ ok: true, id, status: nextStatus, proposal: updated });
  }
}
