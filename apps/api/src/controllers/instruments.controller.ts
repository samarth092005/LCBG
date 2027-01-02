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
import { AuthService, normalizeRole } from '../auth.service';
import { checkLegalCounterpartyName, deriveBlockersForInstrument, getRequiredDoaTier, syncAutoClosureChecks } from '../common/blockers.util';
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
import { EngineClientService } from '../engine-client.service';
import { renderDraftLetter } from '../mail/templates';
import { REPORTS_CATALOG, ReportsService, toCsv, toPdfBuffer, toXlsxBuffer } from '../reports.service';

const execFileAsync = promisify(execFile);

@ApiTags('Instruments')
@Controller()
export class InstrumentsController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
    private readonly ai: AiService,
    private readonly auth: AuthService,
    private readonly engine: EngineClientService,
  ) {}

  @Get('instruments/export.csv')
  async exportInstrumentsCsv(
    @Headers('x-dev-user') email: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const user = await this.data.getUser(email);
    const rows = (await this.data.getScopedInstruments(user)).map((i) => this.data.mapInstrument(i));
    const cols = ['deal_no', 'bank_ref_no', 'kind', 'bank_short', 'counterparty_name', 'currency', 'amount', 'amount_inr', 'end_date', 'claim_expiry_date', 'status'];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="instruments.csv"');
    return toCsv(cols, rows);
  }

  @Get('instruments')
  async listInstruments(
    @Headers('x-dev-user') email?: string,
    @Query('status') status?: string,
    @Query('kind') kind?: string,
    @Query('bank') bank?: string,
    @Query('q') q?: string,
    @Query('dataIssue') dataIssue?: string,
  ) {
    const user = await this.data.getUser(email);
    const asOf = await this.data.getAsOfDate();
    let rows = (await this.data.getScopedInstruments(user)).map((i) => this.data.mapInstrument(i));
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
    return { asOf, total: rows.length, rows };
  }

  @Get('instruments/:id')
  async getInstrument(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const inst = (snap.instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id);
      if (!inst) throw new NotFoundException('Instrument not found');
      if (
        normalizeRole(user.role) === 'MAKER' &&
        user.profit_centers.length > 0 &&
        inst.profit_center &&
        !user.profit_centers.includes(inst.profit_center)
      ) {
        throw new ForbiddenException('Instrument outside your profit centre scope');
      }
      const asOf = await this.data.getAsOfDate();
      syncAutoClosureChecks(inst, asOf);
      // TD-01: Ensure LC instruments always expose a PAYMENT_ADVICE upload slot in required_documents.
      const isLc = String(inst.kind || '').toUpperCase().includes('LC') && String(inst.kind || '').toUpperCase() !== 'SBLC';
      const baseReqDocs: any[] = Array.isArray(inst.flow?.required_documents) ? [...inst.flow.required_documents] : [];
      if (isLc && !baseReqDocs.some((d: any) => String(d.doc_type || '').toUpperCase() === 'PAYMENT_ADVICE')) {
        baseReqDocs.push({
          doc_type: 'PAYMENT_ADVICE',
          label: 'Payment Advice (Bank Debit)',
          title: 'Payment Advice (Bank Debit)',
          state: (inst.docs || []).includes('PAYMENT_ADVICE') ? 'RECEIVED' : 'REQUIRED',
          step: 'PAY',
          required_for: 'Payment recording & LC settlement proof',
        });
      }
      if (!baseReqDocs.some((d: any) => String(d.doc_type || '').toUpperCase() === 'FD_RELEASE_ADVICE')) {
        baseReqDocs.push({
          doc_type: 'FD_RELEASE_ADVICE',
          label: 'Margin FD Release Advice',
          title: 'Margin FD Release Advice',
          state: (inst.docs || []).includes('FD_RELEASE_ADVICE') ? 'RECEIVED' : 'REQUIRED',
          step: 'CLOSE',
          required_for: 'Margin FD release proof (LC_4 / BG_5)',
        });
      }
      // TD-10: Cap wasted commission so daily accrual can never exceed total commission paid/booked (incl. flows).
      const flowsCommPaid = (Array.isArray(inst.flows) ? inst.flows : [])
        .filter((f: any) => f.category === 'COMMISSION' || f.category === 'GST')
        .reduce((s: number, f: any) => s + Number(f.amount_inr || 0), 0);
      const commPaid = Number(inst.commission_paid_inr || inst.commission_paid || flowsCommPaid || 0);
      const commWasted = Number(inst.commission_wasted_to_date || 0);
      const safeWasted = commPaid > 0 && commWasted > commPaid ? commPaid : commWasted;
      // TD-13: Return pending approval proposals for this instrument so the case page can display status & prevent duplicates.
      const pendingProposals = (snap.agent_proposals || []).filter(
        (p: any) =>
          p.status === 'PENDING' &&
          ((p.deal_no && p.deal_no === inst.deal_no) || (p.instrument_id && String(p.instrument_id) === String(inst.id))),
      );
      // TD-17: Include document upload/verify/reject audit events linked via after.instrumentId / after.instrument_id.
      const idStr = String(inst.id);
      const docIds = new Set((inst.uploaded_documents || []).map((d: any) => String(d.id)));
      const history = (snap.event_log || []).filter((e: any) => {
        if (String(e.entity_id) === idStr) return true;
        if (docIds.has(String(e.entity_id))) return true;
        const after = e.after || {};
        return String(after.instrumentId || after.instrument_id || '') === idStr || String(after.deal_no || '') === String(inst.deal_no || '');
      });
      return {
        ...inst,
        as_of: asOf,
        commission_wasted_to_date: safeWasted,
        flow: inst.flow ? { ...inst.flow, required_documents: baseReqDocs } : { lanes: [], steps: [], required_documents: baseReqDocs, party_checks: [], next_action: null },
        pending_proposals: pendingProposals,
        alerts: (snap.alerts || []).filter((a: any) => a.deal_no === inst.deal_no),
        breaks: (snap.recon_breaks || []).filter((b: any) => b.deal_no === inst.deal_no),
        history,
      };
    }
    const isNum = /^\d+$/.test(id);
    const inst = await this.data.prisma.instrument.findFirst({
      where: isNum ? { OR: [{ id: BigInt(id) }, { dealNo: id }] } : { dealNo: id },
      include: {
        bank: true,
        counterparty: true,
        links: true,
        documents: true,
        versions: { orderBy: { versionNo: 'desc' } },
        closureChecks: { orderBy: { itemCode: 'asc' } },
        alerts: { orderBy: { openedAt: 'desc' } },
        breaks: { orderBy: { openedAt: 'desc' } },
        validations: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!inst) throw new NotFoundException('Instrument not found');
    if (normalizeRole(user.role) === 'MAKER' && user.profit_centers.length > 0 && inst.profitCenter && !user.profit_centers.includes(inst.profitCenter)) {
      throw new ForbiddenException('Instrument outside your profit centre scope');
    }
    const history = await this.data.prisma.eventLog.findMany({
      where: { OR: [{ instrumentId: inst.id }, { entity: 'instrument', entityId: inst.id.toString() }] },
      orderBy: { occurredAt: 'desc' },
    });
    const reqDocs = await this.data.prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT id, doc_type, label, copies, due_date, state, document_id, reject_reason
       FROM required_document WHERE instrument_id = $1 ORDER BY id ASC`,
      inst.id,
    );
    const mappedInst = this.data.mapInstrument(inst);
    const mappedDocs = (inst.documents || []).map((d: any) => ({
      id: Number(d.id),
      doc_type: d.docType,
      file_name: d.fileName,
      sha256: d.sha256,
      doc_date: d.docDate ? d.docDate.toISOString().slice(0, 10) : null,
      state: d.state || 'MATCHED',
      extraction_status: d.state || 'MATCHED',
      uploaded_at: d.uploadedAt ? d.uploadedAt.toISOString() : null,
      note: d.note || null,
      fields_json: d.fieldsJson || null,
    }));
    const mappedChecks = (inst.closureChecks || []).map((c: any) => ({
      id: Number(c.id),
      item_code: c.itemCode,
      item_label: c.itemLabel,
      done: Boolean(c.done),
      auto: Boolean(c.auto),
      done_by: c.doneBy ? String(c.doneBy) : null,
      done_at: c.doneAt ? c.doneAt.toISOString() : null,
      note: null,
    }));
    const mappedHistory = history.map((h: any) => {
      const afterObj = (h.after && typeof h.after === 'object') ? (h.after as Record<string, unknown>) : {};
      return {
        id: Number(h.id),
        event_type: h.eventType,
        actor_id: h.actorId,
        actor_type: h.actorType,
        occurred_at: h.occurredAt.toISOString(),
        summary: String(afterObj.summary || afterObj.note || h.eventType.replace(/_/g, ' ')),
        after: h.after,
      };
    });
    const asOf = await this.data.getAsOfDate();
    const flows = await this.data.prisma.flow.findMany({ where: { instrumentId: inst.id } });
    const commissionPaidInr = flows
      .filter((f) => String(f.category || '').toUpperCase() === 'COMMISSION')
      .reduce((acc, f) => acc + Number(f.amountInr || f.amount || 0), 0);
    const marginFlowNetInr = flows
      .filter((f) => String(f.category || '').toUpperCase().startsWith('MARGIN'))
      .reduce((acc, f) => acc + Number(f.amountInr || f.amount || 0), 0);
    let card: any = null;
    try {
      card = await this.engine.getSituation(
        {
          deal_no: mappedInst.deal_no,
          kind: mappedInst.kind,
          status: mappedInst.status,
          attention_flag: mappedInst.milestone || mappedInst.attention_flag || '',
          open_item: (inst.breaks || []).length > 0 ? 'Reconciliation break' : '',
          amount_inr: Number(inst.amountInr || inst.amount || 0),
          required_margin_inr: Math.max(0, marginFlowNetInr || Number(inst.requiredMarginInr || 0)),
          commission_rate: Number(inst.commissionRate || 0),
          end_date: mappedInst.end_date,
        },
        asOf,
      );
    } catch {
      card = null;
    }
    const commWastedRaw = Number(mappedInst.commission_wasted_to_date || 0);
    const commWastedCapped = commissionPaidInr > 0 ? Math.min(commWastedRaw, commissionPaidInr) : 0;
    return serializeJson({
      ...mappedInst,
      commission_paid_inr: Math.round(commissionPaidInr),
      commission_wasted_to_date: Math.round(commWastedCapped),
      margin_held_inr: Math.max(0, Math.round(marginFlowNetInr)),
      attention_flag: mappedInst.milestone || null,
      next_step: card?.headline || mappedInst.next_step || 'Review case',
      as_of: asOf,
      card,
      docs: mappedDocs.map((d) => d.doc_type),
      uploaded_documents: mappedDocs,
      flows: flows.map((f) => ({
        id: Number(f.id),
        sap_flow_id: f.sapFlowId,
        flow_type: f.flowType,
        category: f.category,
        amount: Number(f.amount),
        amount_inr: Number(f.amountInr || f.amount),
        currency: f.currency,
        due_date: f.dueDate ? f.dueDate.toISOString().slice(0, 10) : null,
        posted: Boolean(f.posted),
      })),
      flow: {
        lanes: [],
        steps: [],
        required_documents: reqDocs.map((r) => ({
          id: Number(r.id),
          doc_type: String(r.doc_type),
          label: String(r.label),
          copies: Number(r.copies || 1),
          due_date: r.due_date ? String(r.due_date).slice(0, 10) : null,
          state: String(r.state || 'REQUIRED'),
          document_id: r.document_id ? Number(r.document_id) : null,
        })),
        next_action: card ? card.headline : null,
      },
      versions: inst.versions,
      closure_checks: mappedChecks,
      alerts: inst.alerts,
      breaks: inst.breaks,
      validations: inst.validations,
      history: mappedHistory,
    });
  }

  /** Slice 1: Single canonical card endpoint for Register row, Drawer, Case Page & Home. */
  @Get('instruments/:id/card')
  async getInstrumentCard(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    const detail: any = await this.getInstrument(id, email);
    return {
      id: detail.id,
      deal_no: detail.deal_no,
      bank_ref_no: detail.bank_ref_no,
      status: detail.status,
      attention_flag: detail.attention_flag || detail.milestone,
      card: detail.card,
      next_step: detail.card?.headline || detail.next_step || 'Monitor',
    };
  }

  @Get('instruments/:id/flows')
  async getFlows(@Param('id') id: string) {
    if (this.data.useSnapshot) {
      const inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id);
      if (!inst) throw new NotFoundException('Instrument not found');
      return { instrumentId: id, flows: inst.flows || [] };
    }
    const inst = await this.data.prisma.instrument.findUnique({ where: { id: BigInt(id) } });
    if (!inst) throw new NotFoundException('Instrument not found');
    const flows = await this.data.prisma.flow.findMany({ where: { instrumentId: inst.id }, orderBy: { sapFlowId: 'asc' } });
    return serializeJson({ instrumentId: id, flows });
  }

  @Get('instruments/:id/postings')
  async getPostings(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    if (!FINANCE_ROLES.has(normalizeRole(user.role))) {
      throw new ForbiddenException('FI postings and reference keys are restricted to APPROVER.');
    }
    if (this.data.useSnapshot) {
      const inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id);
      return { instrumentId: id, postings: inst?.postings || [] };
    }
    const postings = await this.data.prisma.fiPosting.findMany({
      where: { instrumentId: BigInt(id) },
      orderBy: [{ postingDate: 'asc' }, { lineNo: 'asc' }],
    });
    return serializeJson({ instrumentId: id, postings });
  }

  @Get('instruments/:id/history')
  async getHistory(@Param('id') id: string) {
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const inst = (snap.instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id);
      const idStr = inst ? String(inst.id) : id;
      const docIds = new Set((inst?.uploaded_documents || []).map((d: any) => String(d.id)));
      const history = (snap.event_log || []).filter((e: any) => {
        if (String(e.entity_id) === idStr) return true;
        if (docIds.has(String(e.entity_id))) return true;
        const after = e.after || {};
        return String(after.instrumentId || after.instrument_id || '') === idStr || (inst?.deal_no && String(after.deal_no || '') === String(inst.deal_no));
      });
      return { instrumentId: id, history };
    }
    const rows = await this.data.prisma.eventLog.findMany({
      where: { OR: [{ instrumentId: BigInt(id) }, { entity: 'instrument', entityId: id }] },
      orderBy: { occurredAt: 'desc' },
    });
    return serializeJson({ instrumentId: id, history: rows });
  }

  @Patch('instruments/:id/portal-fields')
  async patchPortalFields(@Param('id') id: string, @Body() body: any, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    if (this.data.useSnapshot) {
      const inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id);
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
      await this.data.logEvent(user, 'PORTAL_FIELD_UPDATED', 'instrument', id, before, after);
      return inst;
    }
    const existing = await this.data.prisma.instrument.findUnique({ where: { id: BigInt(id) } });
    if (!existing) throw new NotFoundException('Instrument not found');

    const updateData: any = {};
    const before: any = {};
    const after: any = {};
    const map: Record<string, string> = {
      claim_expiry_date: 'claimExpiryDate',
      bank_ref_no: 'bankRefNo',
      contract_end_date: 'contractEndDate',
      margin_fd_no: 'marginFdNo',
      bg_type: 'bgType',
      first_demand: 'firstDemand',
    };
    for (const [snake, camel] of Object.entries(map)) {
      if (snake in body) {
        before[snake] = (existing as any)[camel];
        const val = snake.endsWith('_date') && body[snake] ? new Date(body[snake]) : body[snake];
        updateData[camel] = val;
        after[snake] = body[snake];
      }
    }
    const updated = await this.data.prisma.instrument.update({
      where: { id: existing.id },
      data: updateData,
      include: { bank: true, counterparty: true, links: true, documents: true },
    });
    await this.data.logEvent(user, 'PORTAL_FIELD_UPDATED', 'instrument', existing.id.toString(), before, after, existing.id);
    return this.data.mapInstrument(updated);
  }

  @Get('instruments/:id/draft-letter')
  async getDraftLetter(@Param('id') id: string, @Query('type') type = 'CANCELLATION') {
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const inst = (snap.instruments || []).find((i: any) => String(i.id) === id);
      if (!inst) throw new NotFoundException('Instrument not found');
      const bank = (snap.banks || []).find((b: any) => b.id === inst.bank_id);
      return renderDraftLetter(type, inst, bank);
    }
    const inst = await this.data.prisma.instrument.findUnique({
      where: { id: BigInt(id) },
      include: { bank: true, counterparty: true },
    });
    if (!inst) throw new NotFoundException('Instrument not found');
    return renderDraftLetter(type, this.data.mapInstrument(inst), inst.bank);
  }

  @Get('deals')
  async getDeals(@Query('ref') ref?: string) {
    const asOf = await this.data.getAsOfDate();
    if (this.data.useSnapshot) {
      const all: any[] = this.data.getSnapshot().instruments || [];
      const linked = ref
        ? all.filter((i) => (i.links || []).some((l: string) => l.includes(ref)))
        : all.filter((i) => (i.links || []).some((l: string) => l.startsWith('45000') || l.startsWith('10020')));
      return { asOf, ref: ref || null, instruments: linked };
    }
    const links = await this.data.prisma.link.findMany({
      where: ref ? { refNo: { contains: ref } } : { refNo: { startsWith: '45000' } },
      include: { instrument: { include: { bank: true, counterparty: true, links: true, documents: true } } },
    });
    const seen = new Set<string>();
    const instruments: any[] = [];
    for (const l of links) {
      if (l.instrument && !seen.has(l.instrument.id.toString())) {
        seen.add(l.instrument.id.toString());
        instruments.push(this.data.mapInstrument(l.instrument));
      }
    }
    return { asOf, ref: ref || null, instruments };
  }

  @Get('instruments/:id/closure-checks')
  async getClosureChecks(@Param('id') id: string) {
    const asOf = await this.data.getAsOfDate();
    if (this.data.useSnapshot) {
      const inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id);
      if (inst) syncAutoClosureChecks(inst, asOf);
      return { rows: inst?.closure_checks || [] };
    }
    const rows = await this.data.prisma.closureCheck.findMany({
      where: { instrumentId: BigInt(id) },
      orderBy: { itemCode: 'asc' },
    });
    return serializeJson({ rows });
  }

  @Post('instruments/:id/closure-checks/:code')
  async toggleClosureCheck(
    @Param('id') id: string,
    @Param('code') code: string,
    @Body() body: { done: boolean; note?: string; document_id?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const AUTO_CHECK_CODES = new Set(['LC_2', 'LC_3', 'LC_5', 'LC_6']);
    if (this.data.useSnapshot) {
      const inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id);
      if (!inst) throw new NotFoundException('Instrument not found');
      const cc = (inst.closure_checks || []).find((c: any) => c.item_code === code);
      if (!cc) throw new NotFoundException(`Closure check ${code} not found`);
      const isAutoItem = Boolean(cc.auto) || AUTO_CHECK_CODES.has(code.toUpperCase());
      if (isAutoItem && body.done) {
        if (normalizeRole(user.role) !== 'APPROVER') {
          throw new ForbiddenException(`N-04: System/auto check ${code} cannot be ticked by ${user.role}. Only APPROVER may override with proof.`);
        }
        const reason = String(body.note || '').trim();
        if (reason.length < 10) {
          throw new ConflictException(`N-04: Overriding auto check ${code} requires a reason (>= 10 characters).`);
        }
        const docRef = String(body.document_id || '').trim();
        if (!docRef && (inst.docs || []).length === 0) {
          throw new ConflictException(`N-04: Overriding auto check ${code} requires an attached supporting document.`);
        }
        cc.overridden = true;
        cc.override_reason = reason;
        cc.override_doc_ref = docRef || 'attached_case_doc';
      }
      if (
        body.done &&
        !cc.auto &&
        String(cc.item_label || '').toLowerCase().includes('no documents pending') &&
        (inst.docs || []).length < 3 &&
        inst.status !== 'CLOSED'
      ) {
        throw new ConflictException('Cannot mark No documents pending done while required LC documents are still missing.');
      }
      const docsUpper = new Set((inst.docs || []).map((d: any) => String(d).toUpperCase()));
      if (body.done && code.toUpperCase() === 'BG_2' && !docsUpper.has('RELEASE_LETTER') && (!body.note || body.note.trim().length < 5)) {
        throw new ConflictException('Upload RELEASE_LETTER or provide a brief evidence note (>= 5 chars) confirming original BG return.');
      }
      cc.done = Boolean(body.done);
      cc.done_by = body.done ? user.email : null;
      cc.done_at = body.done ? new Date().toISOString() : null;
      cc.note = body.done ? (body.note || '').trim() || null : null;
      inst.closure_items_done = (inst.closure_checks || []).filter((c: any) => c.done).length;
      this.data.persistSnapshot();
      await this.data.logEvent(
        user,
        cc.overridden ? 'CLOSURE_CHECK_OVERRIDDEN' : 'CLOSURE_CHECK_UPDATED',
        'closure_check',
        `${id}:${code}`,
        null,
        { done: body.done, note: cc.note, done_by: cc.done_by, overridden: Boolean(cc.overridden), override_doc_ref: cc.override_doc_ref || null },
      );
      return cc;
    }
    const isAutoDb = AUTO_CHECK_CODES.has(code.toUpperCase());
    if (isAutoDb && body.done) {
      if (normalizeRole(user.role) !== 'APPROVER') {
        throw new ForbiddenException(`N-04: System/auto check ${code} cannot be ticked by ${user.role}. Only APPROVER may override with proof.`);
      }
      if (String(body.note || '').trim().length < 10) {
        throw new ConflictException(`N-04: Overriding auto check ${code} requires a reason (>= 10 characters).`);
      }
    }
    const updated = await this.data.prisma.closureCheck.update({
      where: { instrumentId_itemCode: { instrumentId: BigInt(id), itemCode: code } },
      data: { done: Boolean(body.done), doneBy: user.id && /^\d+$/.test(String(user.id)) ? BigInt(user.id) : null, doneAt: new Date() },
    });
    await this.data.logEvent(
      user,
      isAutoDb && body.done ? 'CLOSURE_CHECK_OVERRIDDEN' : 'CLOSURE_CHECK_UPDATED',
      'closure_check',
      `${id}:${code}`,
      null,
      { done: body.done, note: body.note || null, overridden: isAutoDb && body.done },
      BigInt(id),
    );
    return serializeJson(updated);
  }

  @Get('instruments/:id/custody')
  async getCustody(@Param('id') id: string) {
    const rows = await this.data.prisma.custodyLog.findMany({ where: { instrumentId: BigInt(id) }, orderBy: { since: 'desc' } });
    return serializeJson({ rows });
  }

  @Post('instruments/:id/custody')
  async addCustody(
    @Param('id') id: string,
    @Body() body: { holder: string; since?: string; note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const row = await this.data.prisma.custodyLog.create({
      data: {
        instrumentId: BigInt(id),
        holder: body.holder,
        since: body.since ? new Date(body.since) : new Date(),
        note: body.note || null,
        recordedBy: user.id && /^\d+$/.test(String(user.id)) ? BigInt(user.id) : null,
      },
    });
    await this.data.logEvent(user, 'CUSTODY_RECORDED', 'custody_log', row.id.toString(), null, body, BigInt(id));
    return serializeJson(row);
  }

  @Get('instruments/:id/drawings')
  async getDrawings(@Param('id') id: string) {
    const rows = await this.data.prisma.lcDrawing.findMany({ where: { instrumentId: BigInt(id) }, orderBy: { presentationNo: 'asc' } });
    return serializeJson({ rows });
  }

  @Get('instruments/:id/relations')
  async getRelations(@Param('id') id: string) {
    const iid = BigInt(id);
    const rows = await this.data.prisma.instrumentRelation.findMany({
      where: { OR: [{ fromInstrumentId: iid }, { toInstrumentId: iid }] },
    });
    return serializeJson({ rows });
  }

  @Get('instruments/:id/reductions')
  async getReductions(@Param('id') id: string) {
    const rows = await this.data.prisma.bgReductionSchedule.findMany({ where: { instrumentId: BigInt(id) }, orderBy: { dueDate: 'asc' } });
    return serializeJson({ rows });
  }

  @Get('instruments/:id/shares')
  async getShares(@Param('id') id: string) {
    const rows = await this.data.prisma.bgShare.findMany({ where: { instrumentId: BigInt(id) }, include: { bank: true } });
    return serializeJson({ rows });
  }

  @Get('instruments/:id/transfers')
  async getTransfers(@Param('id') id: string) {
    const rows = await this.data.prisma.lcTransfer.findMany({ where: { instrumentId: BigInt(id) } });
    return serializeJson({ rows });
  }

  @Get('instruments/:id/flow')
  async getInstrumentFlow(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const inst = (snap.instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id);
      if (!inst) throw new NotFoundException('Instrument not found');
      return {
        instrument_id: inst.id,
        deal_no: inst.deal_no,
        kind: inst.kind,
        status: inst.status,
        ...(inst.flow || { lanes: [], steps: [], required_documents: [], party_checks: [], next_action: null }),
      };
    }
    const inst = await this.data.prisma.instrument.findFirst({ where: { dealNo: id } });
    if (!inst) throw new NotFoundException('Instrument not found');
    return { instrument_id: Number(inst.id), deal_no: inst.dealNo, kind: inst.kind, status: inst.status, lanes: [], steps: [], required_documents: [], party_checks: [], next_action: null };
  }

  @Post('instruments/:id/steps/:step/confirm')
  async confirmFlowStep(
    @Param('id') id: string,
    @Param('step') step: string,
    @Body() body: { note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    if (this.data.useSnapshot) {
      throw new ForbiddenException('Writes are disabled in read-only snapshot mode (LG5). Start PostgreSQL or SQLite API mode.');
    }
    const enginePath = path.resolve(process.cwd(), '../../services/engine');
    const asOf = await this.data.getAsOfDate();
    await this.data.logEvent(user, 'STEP_CONFIRMED', 'flow_step', `${id}:${step}`, null, { note: body.note || '' });
    const { stdout } = await execFileAsync(
      'python',
      ['-m', 'lcbg_engine.cli', 'derive', '--instrument', id, '--as-of', asOf],
      { env: { ...process.env, PYTHONPATH: enginePath }, timeout: 30000 },
    );
    return JSON.parse(stdout);
  }

  @Post('instruments/:id/checks/:code/override')
  async overridePartyCheck(
    @Param('id') id: string,
    @Param('code') code: string,
    @Body() body: { reason?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    if (normalizeRole(user.role) !== 'APPROVER') {
      throw new ForbiddenException('Only APPROVER can override a party check (Spec §4).');
    }
    if (!body.reason || body.reason.trim().length < 20) {
      throw new ConflictException('Override reason must be at least 20 characters.');
    }
    if (this.data.useSnapshot) {
      throw new ForbiddenException('Writes are disabled in read-only snapshot mode (LG5).');
    }
    await this.data.logEvent(user, 'CHECK_OVERRIDDEN', 'party_check', `${id}:${code}`, null, { reason: body.reason });
    return { ok: true, instrument_id: id, code, override_by: user.email, override_reason: body.reason };
  }

  @Get('instruments/:id/money-ledger')
  async getMoneyLedger(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const inst = (snap.instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id);
      if (!inst) throw new NotFoundException('Instrument not found');
      return {
        instrument_id: inst.id,
        deal_no: inst.deal_no,
        rule_pack: inst.rule_pack,
        legs: inst.money_legs || [],
        breaks: (snap.money_breaks || []).filter((b: any) => b.deal_no === inst.deal_no),
      };
    }
    return { instrument_id: id, legs: [], breaks: [] };
  }

  @Get('instruments/:id/documents')
  async getInstrumentDocuments(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const inst = (snap.instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id);
      if (!inst) throw new NotFoundException('Instrument not found');
      return {
        instrument_id: inst.id,
        deal_no: inst.deal_no,
        required_documents: (inst.flow && inst.flow.required_documents) || [],
        docs: inst.docs || [],
      };
    }
    return { instrument_id: id, required_documents: [], docs: [] };
  }

  @Get('instruments/:id/deal-state')
  async getDealState(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    const asOf = await this.data.getAsOfDate();
    if (!this.data.useSnapshot) {
      const dbInst = await this.data.prisma.instrument.findUnique({ where: { id: BigInt(id) } }).catch(() => null);
      if (!dbInst) throw new NotFoundException('Instrument not found');
      return this.engine.buildDealState({
        inst: {
          deal_no: dbInst.dealNo,
          bank_ref_no: dbInst.bankRefNo,
          kind: dbInst.kind,
          status: dbInst.status,
          amount_inr: Number(dbInst.amountInr || 0),
          start_date: dbInst.startDate?.toISOString().slice(0, 10) || null,
          end_date: dbInst.endDate?.toISOString().slice(0, 10) || null,
          claim_expiry_date: dbInst.claimExpiryDate?.toISOString().slice(0, 10) || null,
          maturity_date: dbInst.maturityDate?.toISOString().slice(0, 10) || null,
          docs: [],
        },
        as_of: asOf,
        default_source: dbInst.sourceMode || 'SAP',
      });
    }
    const snap = this.data.getSnapshot();
    const inst = (snap.instruments || []).find((i: any) => String(i.id) === String(id) || i.deal_no === id);
    if (!inst) throw new NotFoundException('Instrument not found');
    const blockers = (snap.blockers || []).filter((b: any) => b.deal_no === inst.deal_no && b.status !== 'RESOLVED');
    return this.engine.buildDealState({ inst, as_of: asOf, blockers, default_source: 'SIMULATED' });
  }

  @Post('instruments/:id/rederive')
  async rederiveInstrument(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const asOf = await this.data.getAsOfDate();
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const inst = (snap.instruments || []).find((i: any) => String(i.id) === String(id) || i.deal_no === id);
      if (!inst) throw new NotFoundException('Instrument not found');
      const docs: string[] = inst.docs || [];
      const derivedBlockers = deriveBlockersForInstrument(inst, asOf);
      snap.blockers = (snap.blockers || []).filter((b: any) => b.deal_no !== inst.deal_no);
      snap.blockers.push(...derivedBlockers);
      inst.last_rederived_at = new Date().toISOString();
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'DEAL_REDERIVED', 'instrument', String(inst.id), null, { as_of: asOf, blockers: derivedBlockers.length });
      return { ok: true, deal_no: inst.deal_no, as_of: asOf, blockers: derivedBlockers };
    }
    const dbInst = await this.data.prisma.instrument.findFirst({
      where: /^\d+$/.test(id) ? { OR: [{ id: BigInt(id) }, { dealNo: id }] } : { dealNo: id },
      include: { documents: true },
    });
    if (!dbInst) throw new NotFoundException('Instrument not found');
    const derived = deriveBlockersForInstrument(
      {
        deal_no: dbInst.dealNo,
        kind: dbInst.kind,
        status: dbInst.status,
        docs: (dbInst.documents || []).map((d) => d.docType),
        data_issue: dbInst.dataIssue,
        end_date: dbInst.endDate?.toISOString().slice(0, 10) || null,
        claim_expiry_date: dbInst.claimExpiryDate?.toISOString().slice(0, 10) || null,
        maturity_date: dbInst.maturityDate?.toISOString().slice(0, 10) || null,
      },
      asOf,
    );
    for (const d of derived) {
      await this.data.prisma.blocker.upsert({
        where: { id: d.id },
        update: { why: d.why, daysWaiting: d.days_waiting, severity: d.severity, fixTypes: d.fix_types },
        create: {
          id: d.id,
          dealNo: d.deal_no,
          step: d.step,
          ruleId: d.rule_id,
          why: d.why,
          whoseMove: d.whose_move,
          reasonCode: d.reason_code,
          daysWaiting: d.days_waiting,
          normalDays: d.normal_days,
          severity: d.severity,
          fixTypes: d.fix_types,
          status: d.status,
          assignedTo: d.who_fixes,
        },
      });
    }
    await this.data.logEvent(user, 'DEAL_REDERIVED', 'instrument', dbInst.id.toString(), null, { as_of: asOf, blockers: derived.length }, dbInst.id);
    return { ok: true, deal_no: dbInst.dealNo, as_of: asOf, blockers: derived };
  }

  @Post('requests/precheck')
  async precheckRequest(
    @Body()
    body: {
      kind: 'IMPORT_LC' | 'ISSUED_BG' | 'RECEIVED_BG';
      bank: string;
      amount_inr: number;
      end_date?: string;
      latest_shipment_date?: string;
      presentation_days?: number;
      claim_expiry_date?: string;
      contract_end_date?: string;
      margin_pct?: number;
      counterparty?: string;
    },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const settings = await this.data.getSettingsMap();
    const issues: string[] = [];
    const checks: Record<string, { pass: boolean; detail: string; status?: string }> = {};

    const amountInr = Number(body?.amount_inr || 0);
    const bankCode = String(body?.bank || '').trim().toUpperCase();
    const bucket = body?.kind === 'IMPORT_LC' ? 'LC' : 'BG';

    if (!bankCode) issues.push('Issuing bank is required.');
    if (!body?.counterparty?.trim()) issues.push('Exact legal counterparty name is required (R02).');
    if (!amountInr || amountInr <= 0) issues.push('Amount must be > 0.');
    if (body?.kind === 'ISSUED_BG' && !body?.claim_expiry_date) issues.push('BG claim expiry date is required (DB-01).');
    if (body?.end_date && body?.claim_expiry_date && body.claim_expiry_date < body.end_date) {
      issues.push('BG claim expiry date must be on or after validity date (DB-01).');
    }
    // BG-04: Short claim period (< 1 year) -> legal-review flag (not hard block, Contract Act s.28 / Delhi HC L&T v PNB)
    if (body?.kind === 'ISSUED_BG' && body?.end_date && body?.claim_expiry_date && body.claim_expiry_date >= body.end_date) {
      const claimDays = Math.round((new Date(body.claim_expiry_date).getTime() - new Date(body.end_date).getTime()) / 86400000);
      if (claimDays < 365) {
        checks.CLAIM_PERIOD_REVIEW = { pass: true, status: 'WARN', detail: `Claim period is ${claimDays}d (< 1 year). Legal review recommended (Contract Act s.28).` };
      }
    }
    // LC-07: UCP 600 art. 14(c) 21-day presentation period pre-check
    if (body?.kind === 'IMPORT_LC' && body?.end_date && body?.latest_shipment_date) {
      const pres = Number(body.presentation_days ?? 21);
      const gapDays = Math.round((new Date(body.end_date).getTime() - new Date(body.latest_shipment_date).getTime()) / 86400000);
      if (gapDays < pres) {
        issues.push(`LC expiry must be at least ${pres} calendar days after latest shipment date (UCP 600 art. 14(c)).`);
        checks.R03 = { pass: false, detail: `Only ${gapDays}d between shipment and expiry (min ${pres}d).` };
      } else {
        checks.R03 = { pass: true, detail: `${gapDays}d presentation window (≥ ${pres}d).` };
      }
    }

    // R01: Bank limit headroom check
    let subHeadroom = 0;
    let totalHeadroom = 0;
    let limitFound = false;
    let defaultMarginPct = bucket === 'LC'
      ? Number(settings.default_lc_margin_pct ?? 15)
      : Number(settings.default_bg_margin_pct ?? 10);

    if (bankCode) {
      if (this.data.useSnapshot) {
        const snap = this.data.getSnapshot();
        const limits = (snap.bank_limits || []).filter((l: any) => String(l.bank_short || '').toUpperCase() === bankCode);
        if (limits.length > 0) {
          limitFound = true;
          const sub = limits.find((l: any) => l.limit_type === bucket);
          const tot = limits.find((l: any) => l.limit_type === 'TOTAL');
          subHeadroom = Number(sub?.headroom_inr ?? sub?.sanctioned_inr ?? 0);
          totalHeadroom = Number(tot?.headroom_inr ?? subHeadroom);
          if (sub?.margin_pct != null) defaultMarginPct = Number(sub.margin_pct);
        }
      } else {
        const bank = await this.data.prisma.bank.findFirst({ where: { shortCode: bankCode } });
        if (bank) {
          const latestSnap = await this.data.prisma.limitSnapshot.findFirst({ where: { bankId: bank.id }, orderBy: { asOf: 'desc' } });
          if (latestSnap) {
            const snaps = await this.data.prisma.limitSnapshot.findMany({ where: { bankId: bank.id, asOf: latestSnap.asOf } });
            if (snaps.length > 0) {
              limitFound = true;
              const sub = snaps.find((s) => s.limitType === bucket);
              const tot = snaps.find((s) => s.limitType === 'TOTAL');
              subHeadroom = Number(sub?.headroomInr ?? sub?.sanctionedInr ?? 0);
              totalHeadroom = Number(tot?.headroomInr ?? subHeadroom);
            }
          }
          const fac = await this.data.prisma.facilityLimit.findFirst({ where: { bankId: bank.id, limitType: bucket } });
          if (fac?.marginPct != null) defaultMarginPct = Number(fac.marginPct);
        }
      }
    }
    const r01Pass = !bankCode || !limitFound
      ? false
      : amountInr > 0 && subHeadroom >= amountInr && totalHeadroom >= amountInr;
    if (!bankCode) {
      checks.R01 = { pass: false, detail: 'Select a bank to check limit headroom.' };
    } else if (!limitFound) {
      checks.R01 = { pass: false, detail: `No ${bucket} limit configured for ${bankCode} (R01).` };
      issues.push(`R01: No ${bucket} facility limit found for ${bankCode}.`);
    } else if (!r01Pass) {
      checks.R01 = { pass: false, detail: `Insufficient headroom on ${bankCode}: ${bucket} headroom Rs ${subHeadroom}, TOTAL headroom Rs ${totalHeadroom}, requested Rs ${amountInr}.` };
      issues.push(`R01: Insufficient ${bankCode} limit headroom (available Rs ${Math.min(subHeadroom, totalHeadroom)} < requested Rs ${amountInr}).`);
    } else {
      checks.R01 = { pass: true, detail: `Pass: ${bankCode} ${bucket} headroom Rs ${subHeadroom}, TOTAL headroom Rs ${totalHeadroom}.` };
    }

    // R04: Validity >= contract end + DLP
    const dlpDays = Number(settings.dlp_days ?? 90);
    if (body?.contract_end_date && body?.end_date) {
      const cEndMs = Date.parse(body.contract_end_date);
      const vEndMs = Date.parse(body.end_date);
      const minRequiredMs = cEndMs + dlpDays * 86_400_000;
      const minRequiredIso = new Date(minRequiredMs).toISOString().slice(0, 10);
      if (vEndMs < minRequiredMs) {
        checks.R04 = { pass: false, detail: `Validity ${body.end_date} is earlier than contract end + ${dlpDays}d DLP (${minRequiredIso}).` };
        issues.push(`R04: Validity date must be on or after ${minRequiredIso} (contract end + ${dlpDays}d DLP).`);
      } else {
        checks.R04 = { pass: true, detail: `Validity ${body.end_date} covers contract end + ${dlpDays}d DLP (${minRequiredIso}).` };
      }
    } else if (body?.contract_end_date && !body?.end_date) {
      checks.R04 = { pass: false, detail: 'Validity date is required to check against contract end + DLP.' };
      issues.push('R04: Validity date is required when contract end date is specified.');
    } else {
      checks.R04 = { pass: true, detail: 'No contract end date supplied (R04 skipped).' };
    }

    // R05: Margin check
    const suppliedMarginPct = body?.margin_pct != null ? Number(body.margin_pct) : defaultMarginPct;
    const requiredMarginInr = Math.round((amountInr * defaultMarginPct) / 100);
    if (suppliedMarginPct < defaultMarginPct) {
      checks.R05 = { pass: false, detail: `Supplied margin ${suppliedMarginPct}% is below required ${defaultMarginPct}% (Rs ${requiredMarginInr}).` };
      issues.push(`R05: Cash margin ${suppliedMarginPct}% is below policy minimum ${defaultMarginPct}% (Rs ${requiredMarginInr}).`);
    } else {
      checks.R05 = { pass: true, detail: `Margin ${suppliedMarginPct}% meets policy (${defaultMarginPct}% = Rs ${requiredMarginInr}).` };
    }

    // R02: Legal counterparty name check (E3)
    const r02 = checkLegalCounterpartyName(String(body?.counterparty || ''));
    checks.R02 = { pass: r02.status === 'OK', status: r02.status, detail: r02.detail };
    if (r02.status !== 'OK') issues.push(r02.detail);

    // R03: Import LC expiry >= latest shipment + presentation days (E4)
    const presDays = Number((body as any)?.presentation_days ?? 21);
    const shipDate = String((body as any)?.latest_shipment_date || '');
    if (bucket === 'LC' && shipDate && body?.end_date) {
      const minExpMs = Date.parse(shipDate) + presDays * 86_400_000;
      const minExpIso = new Date(minExpMs).toISOString().slice(0, 10);
      if (Date.parse(body.end_date) < minExpMs) {
        checks.R03 = { pass: false, detail: `R03: LC expiry ${body.end_date} is earlier than shipment (${shipDate}) + ${presDays}d presentation (${minExpIso}).` };
        issues.push(checks.R03.detail);
      } else {
        checks.R03 = { pass: true, detail: `LC expiry covers shipment + ${presDays}d presentation (${minExpIso}).` };
      }
    } else if (bucket === 'LC') {
      checks.R03 = { pass: true, detail: 'No latest shipment date supplied (R03 skipped).' };
    }

    // R13: DoA tier (B3: config-driven, flags escalation above max band)
    const { tier: doaTier, approverRole, requiresEscalation, maxLimitInr } = getRequiredDoaTier(amountInr, bucket);
    checks.R13 = requiresEscalation
      ? { pass: false, status: 'ESCALATION_REQUIRED', detail: `R13: Amount Rs ${amountInr} exceeds standard ${bucket} APPROVER DoA limit (Rs ${maxLimitInr}). Board/escalation approval required (${doaTier}).` }
      : { pass: true, detail: `Requires ${approverRole} approval (DoA tier: ${doaTier}, max Rs ${maxLimitInr}).` };
    if (requiresEscalation) {
      issues.push(checks.R13.detail);
    }

    return {
      ok: issues.length === 0,
      sap_write: false,
      kind: body?.kind,
      issues,
      checks,
      required_margin_inr: requiredMarginInr,
      margin_pct: defaultMarginPct,
      doa_tier: doaTier,
      approver_role: approverRole,
      sap_instructions: [
        '1. Open SAP GUI transaction FTR_CREATE (Company Code 1000).',
        body?.kind === 'ISSUED_BG' ? '2. Select Product Type 86A (BG), Transaction Type 100 (Issue).' : '2. Select Product Type 311 (LC), Transaction Type 100 (Issue).',
        '3. Enter bank, exact legal counterparty, nominal amount, dates, and Profit Center.',
        `4. Attach ${approverRole} DoA approval (Gate 1 CREATION) and submit via FTR_EDIT.`,
      ],
    };
  }

  @Post('instruments/:id/uc1-signoff')
  async uc1Signoff(
    @Param('id') id: string,
    @Body() body: { step: 'OWNER_CONFIRM' | 'TREASURY_CLOSE'; note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    if (body.step === 'OWNER_CONFIRM' && normalizeRole(user.role) !== 'MAKER') {
      throw new ForbiddenException('Only MAKER (contract owner) can perform OWNER_CONFIRM.');
    }
    if (body.step === 'TREASURY_CLOSE' && normalizeRole(user.role) !== 'APPROVER') {
      throw new ForbiddenException('Only APPROVER can perform TREASURY_CLOSE.');
    }
    if (!this.data.useSnapshot) {
      const dbInst = await this.data.prisma.instrument.findUnique({
        where: { id: BigInt(id) },
        include: { documents: true },
      });
      if (!dbInst) throw new NotFoundException('Instrument not found');
      if (body.step === 'OWNER_CONFIRM') {
        await this.data.logEvent(
          user,
          'UC1_OWNER_CONFIRMED',
          'instrument',
          dbInst.id.toString(),
          { status: dbInst.status },
          { note: body.note || 'Underlying contract completed, no pending obligation.', step: 'OWNER_CONFIRM', owner_confirmed_by: user.email },
          dbInst.id,
        );
        return { ok: true, step: 'OWNER_CONFIRM', owner_confirmed_by: user.email, persisted: 'postgres' };
      }
      const ownerEvent = await this.data.prisma.eventLog.findFirst({
        where: { instrumentId: dbInst.id, eventType: 'UC1_OWNER_CONFIRMED' },
        orderBy: { occurredAt: 'desc' },
      });
      if (!ownerEvent?.actorId) {
        throw new ConflictException('Contract Owner confirmation is required before Treasury closure approval.');
      }
      this.auth.assertMakerNotChecker(ownerEvent.actorId, user.email, 'UC1 closure approval');
      const confirmedCancelEvent = await this.data.prisma.eventLog.findFirst({
        where: { instrumentId: dbInst.id, eventType: 'BANK_EVENT_CANCELLATION_CONFIRMED' },
        orderBy: { occurredAt: 'desc' },
      });
      const hasApprovedIndemnity = await this.data.prisma.agentProposal.findFirst({
        where: { instrumentId: dbInst.id, proposalType: 'CLOSURE_NO_ORIGINAL', status: 'APPROVED' },
      });
      if (!confirmedCancelEvent && !hasApprovedIndemnity) {
        throw new ConflictException('R11/C1 violation: A second-user-confirmed CANCELLATION bank event (or approved CLOSURE_NO_ORIGINAL gate) is required before closing.');
      }
      // C2: Closure checklist C1-C5 must be complete unless CLOSURE_NO_ORIGINAL is approved.
      if (!hasApprovedIndemnity) {
        const openChecklist = await this.data.prisma.closureCheck.findMany({
          where: { instrumentId: dbInst.id, done: false },
        });
        if (openChecklist.length > 0) {
          const codes = openChecklist.map((c) => c.itemCode).join(', ');
          throw new ConflictException(`C2 violation: Closure checklist incomplete (${codes}). Complete C1-C5 or get CLOSURE_NO_ORIGINAL approved.`);
        }
      }
      const asOfStr = await this.data.getAsOfDate();
      const freedLimit = Number(dbInst.amountInr || dbInst.amount || 0);
      const freedMargin = Number(dbInst.requiredMarginInr || 0);
      const cRate = Number(dbInst.commissionRate || 0);
      const cFrac = cRate > 0 && cRate < 1 ? cRate : cRate / 100;
      const yearlyCommAvoided = Math.round(freedLimit * cFrac);
      await this.data.prisma.instrument.update({
        where: { id: dbInst.id },
        data: { status: 'CLOSED', releaseDate: new Date(asOfStr), cancellationDate: new Date(asOfStr) },
      });
      await this.data.prisma.moneyReleased.upsert({
        where: { instrumentId: dbInst.id },
        update: {
          closedOn: new Date(asOfStr),
          limitFreedInr: freedLimit,
          marginReleasedInr: freedMargin,
          yearlyCommissionAvoided: yearlyCommAvoided,
        },
        create: {
          instrumentId: dbInst.id,
          closedOn: new Date(asOfStr),
          limitFreedInr: freedLimit,
          marginReleasedInr: freedMargin,
          yearlyCommissionAvoided: yearlyCommAvoided,
        },
      });
      await this.data.prisma.blocker.updateMany({
        where: { dealNo: dbInst.dealNo, status: 'OPEN' },
        data: { status: 'RESOLVED', resolvedBy: user.email, resolvedAt: new Date(), resolvedNote: 'Closed via UC1 approval.' },
      });
      await this.data.logEvent(
        user,
        'UC1_TREASURY_CLOSED',
        'instrument',
        dbInst.id.toString(),
        { status: dbInst.status },
        {
          summary: `Closed by ${user.email} — freed ₹${(freedLimit / 1e7).toFixed(2)} cr limit & ₹${(freedMargin / 1e5).toFixed(2)} L margin FD`,
          status: 'CLOSED',
          note: body.note || 'Approved for closure after bank cancellation verification.',
          step: 'TREASURY_CLOSE',
          treasury_approved_by: user.email,
        },
        dbInst.id,
      );
      return { ok: true, step: 'TREASURY_CLOSE', status: 'CLOSED', treasury_approved_by: user.email, limit_freed_inr: freedLimit, margin_released_inr: freedMargin, persisted: 'postgres' };
    }
    const snap = this.data.getSnapshot();
    const inst = (snap.instruments || []).find((i: any) => String(i.id) === String(id) || i.deal_no === id);
    if (!inst) throw new NotFoundException('Instrument not found');

    inst.uc1_workflow = inst.uc1_workflow || {};
    if (body.step === 'OWNER_CONFIRM') {
      inst.uc1_workflow.owner_confirmed_by = user.email;
      inst.uc1_workflow.owner_confirmed_at = new Date().toISOString();
      inst.uc1_workflow.owner_note = body.note || 'Underlying contract completed, no pending obligation.';
      syncAutoClosureChecks(inst, await this.data.getAsOfDate());
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'UC1_OWNER_CONFIRMED', 'instrument', String(inst.id), null, inst.uc1_workflow);
      return { ok: true, step: 'OWNER_CONFIRM', uc1_workflow: inst.uc1_workflow };
    }

    if (!inst.uc1_workflow.owner_confirmed_by) {
      throw new ConflictException('Contract Owner confirmation is required before Treasury closure approval.');
    }
    this.auth.assertMakerNotChecker(inst.uc1_workflow.owner_confirmed_by, user.email, 'UC1 closure approval');
    // LC-02: Paid LCs close via payment/LC checklist rather than a BG cancellation advice.
    const isLcKind = String(inst.kind || '').toUpperCase().includes('LC') && String(inst.kind || '').toUpperCase() !== 'SBLC';
    const hasPaymentEvent = (inst.bank_events || []).some((e: any) => e.event_type === 'PAYMENT');
    const isPaidLc = isLcKind && (String(inst.status || '').toUpperCase() === 'PAID' || String(inst.status || '').toUpperCase() === 'EXPIRED_UNUTILISED' || hasPaymentEvent);
    // C1: Require a second-user-confirmed CANCELLATION bank event for BGs (never raw upload alone).
    const confirmedCancelEvent = (inst.bank_events || []).find(
      (e: any) => e.event_type === 'CANCELLATION' && e.confirmation_status === 'CONFIRMED' && e.confirmed_by && e.confirmed_by !== e.recorded_by,
    );
    const hasApprovedIndemnity = Boolean(inst.indemnity_approved);
    if (!isPaidLc && !confirmedCancelEvent && !hasApprovedIndemnity) {
      throw new ConflictException('R11/C1 violation: A second-user-confirmed CANCELLATION bank event (or approved CLOSURE_NO_ORIGINAL gate) is required before closing.');
    }
    // C2: Pre-closure checklist items must be complete unless CLOSURE_NO_ORIGINAL is approved.
    // Post-closure / external feed checks (BG_5..BG_9) cannot block closure — BG_8 flips to true once CLOSED.
    const POST_CLOSURE_FEED_CODES = new Set(['BG_5', 'BG_6', 'BG_7', 'BG_8', 'BG_9']);
    if (!hasApprovedIndemnity && Array.isArray(inst.closure_checks) && inst.closure_checks.length > 0) {
      const incomplete = inst.closure_checks.filter(
        (c: any) =>
          !POST_CLOSURE_FEED_CODES.has(String(c.item_code || c.code || '').toUpperCase()) &&
          !(c.done === true || String(c.status || '').toUpperCase() === 'DONE'),
      );
      if (incomplete.length > 0) {
        const codes = incomplete.map((c: any) => c.item_code || c.code || c.label || 'ITEM').join(', ');
        throw new ConflictException(`C2 violation: Pre-closure checklist incomplete (${codes}). Complete required steps or get CLOSURE_NO_ORIGINAL approved.`);
      }
    }
    inst.uc1_workflow.treasury_approved_by = user.email;
    inst.uc1_workflow.treasury_approved_at = new Date().toISOString();
    inst.uc1_workflow.treasury_note = body.note || 'Approved for closure after bank cancellation verification.';
    const prevStatus = String(inst.status || '').toUpperCase();
    inst.status = 'CLOSED';
    if (prevStatus !== 'CLOSED' && prevStatus !== 'PAID' && String(inst.direction || '').toUpperCase() !== 'RECEIVED') {
      const bShort = String(inst.bank_short || '').toUpperCase();
      const bkt = String(inst.kind || '').toUpperCase().includes('LC') && String(inst.kind || '').toUpperCase() !== 'SBLC' ? 'LC' : 'BG';
      const relAmt = Number(inst.amount_inr || inst.amount || 0);
      for (const lim of ((snap.bank_limits || []) as any[])) {
        if (String(lim.bank_short || '').toUpperCase() === bShort && (lim.limit_type === bkt || lim.limit_type === 'TOTAL')) {
          const san = Number(lim.sanctioned_inr || 0);
          lim.used_inr = Math.max(0, Number(lim.used_inr || 0) - relAmt);
          lim.headroom_inr = san - lim.used_inr;
          lim.utilisation_pct = san > 0 ? Math.round((lim.used_inr / san) * 1000) / 10 : 0;
        }
      }
    }
    syncAutoClosureChecks(inst, await this.data.getAsOfDate());
    this.data.persistSnapshot();
    await this.data.logEvent(user, 'UC1_TREASURY_CLOSED', 'instrument', String(inst.id), null, inst.uc1_workflow);
    return { ok: true, step: 'TREASURY_CLOSE', status: inst.status, uc1_workflow: inst.uc1_workflow };
  }

  @Post('instruments/:id/verify-bank')
  async verifyReceivedBgBank(
    @Param('id') id: string,
    @Body() body: { sfms_ref?: string; ifsc_code?: string; confirmation_status: 'PENDING' | 'CONFIRMED' | 'DENIED'; note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const status = body.confirmation_status || 'PENDING';
    if (status === 'CONFIRMED' && normalizeRole(user.role) !== 'APPROVER') {
      throw new ForbiddenException('Only APPROVER can confirm bank verification.');
    }
    const ifscPattern = /^[A-Z]{4}0[A-Z0-9]{6}$/;
    const sfmsPattern = /^[A-Z0-9\-/]{6,40}$/;
    const cleanSfms = (body.sfms_ref || '').trim().toUpperCase();
    const cleanIfsc = (body.ifsc_code || '').trim().toUpperCase();

    if (cleanSfms && !sfmsPattern.test(cleanSfms)) {
      throw new ConflictException('D1: Invalid SFMS reference format (expected 6-40 alphanumeric chars, dashes, or slashes).');
    }
    if (cleanIfsc && !ifscPattern.test(cleanIfsc)) {
      throw new ConflictException('D1: Invalid IFSC code format (expected 4 letters + 0 + 6 alphanumeric chars, e.g. HDFC0000123).');
    }

    if (!this.data.useSnapshot) {
      const dbInst = await this.data.prisma.instrument.findUnique({
        where: { id: BigInt(id) },
        include: { documents: true },
      });
      if (!dbInst) throw new NotFoundException('Instrument not found');
      const prevEvent = await this.data.prisma.eventLog.findFirst({
        where: { instrumentId: dbInst.id, eventType: 'UC3_BANK_VERIFICATION' },
        orderBy: { occurredAt: 'desc' },
      });
      const prevAfter = (prevEvent?.after || {}) as Record<string, unknown>;
      const prevStatus = String(prevAfter.confirmation_status || '');
      const prevMaker = String(prevAfter.submitted_by || prevEvent?.actorId || '');
      const submittedSfms = String(prevAfter.sfms_ref || '').trim().toUpperCase();
      const submittedIfsc = String(prevAfter.ifsc_code || '').trim().toUpperCase();

      if (status === 'CONFIRMED') {
        if (prevStatus !== 'SUBMITTED' || !prevMaker) {
          throw new ConflictException('Two-step gate: a user must first submit bank verification (PENDING/SUBMITTED) before another user can mark it CONFIRMED.');
        }
        this.auth.assertMakerNotChecker(prevMaker, user.email, 'UC3 bank verification confirmation');
        const effectiveSfms = submittedSfms || cleanSfms;
        const effectiveIfsc = submittedIfsc || cleanIfsc;
        if (submittedSfms && cleanSfms && cleanSfms !== submittedSfms) {
          throw new ConflictException('D2: Approver cannot change submitted SFMS reference at confirm time. Reject/return to maker instead.');
        }
        if (submittedIfsc && cleanIfsc && cleanIfsc !== submittedIfsc) {
          throw new ConflictException('D2: Approver cannot change submitted IFSC code at confirm time. Reject/return to maker instead.');
        }
        if (!sfmsPattern.test(effectiveSfms)) {
          throw new ConflictException('D1: Valid SFMS reference is required before marking a received BG as CONFIRMED.');
        }
        if (!ifscPattern.test(effectiveIfsc)) {
          throw new ConflictException('D1: Valid issuing bank IFSC code is required before marking a received BG as CONFIRMED.');
        }
        const hasProof = (dbInst.documents || []).some(
          (d) => d.docType === 'BANK_VERIFICATION' || d.docType === 'BANK_CONFIRMATION',
        );
        if (!hasProof) {
          throw new ConflictException('Upload the bank confirmation advice (BANK_CONFIRMATION) before marking this BG as CONFIRMED.');
        }
      }
      const nextStatus = status === 'PENDING' ? 'SUBMITTED' : status;
      const bankVerification = {
        sfms_ref: nextStatus === 'CONFIRMED' ? (submittedSfms || cleanSfms) : cleanSfms,
        ifsc_code: nextStatus === 'CONFIRMED' ? (submittedIfsc || cleanIfsc) : cleanIfsc,
        confirmation_status: nextStatus,
        submitted_by: nextStatus === 'SUBMITTED' ? user.email : prevMaker,
        verified_by: nextStatus === 'CONFIRMED' ? user.email : null,
        verified_at: new Date().toISOString(),
        note: body.note || '',
      };
      await this.data.prisma.instrument.update({
        where: { id: dbInst.id },
        data: nextStatus === 'CONFIRMED'
          ? { sfmsAdvised: true, sfmsRef: bankVerification.sfms_ref, milestone: 'BANK_VERIFIED' }
          : nextStatus === 'DENIED'
            ? { sfmsAdvised: false, milestone: 'VERIFICATION_DENIED' }
            : { milestone: 'VERIFICATION_SUBMITTED' },
      });
      await this.data.logEvent(user, 'UC3_BANK_VERIFICATION', 'instrument', dbInst.id.toString(), null, bankVerification, dbInst.id);
      return {
        ok: true,
        confirmation_status: nextStatus,
        advance_blocked: nextStatus !== 'CONFIRMED',
        bank_verification: bankVerification,
        persisted: 'postgres',
      };
    }
    const snap = this.data.getSnapshot();
    const inst = (snap.instruments || []).find((i: any) => String(i.id) === String(id) || i.deal_no === id);
    if (!inst) throw new NotFoundException('Instrument not found');

    inst.docs = inst.docs || [];
    const prevStatus = inst.bank_verification?.confirmation_status || '';
    const prevMaker = inst.bank_verification?.submitted_by || '';
    const submittedSfms = String(inst.bank_verification?.sfms_ref || '').trim().toUpperCase();
    const submittedIfsc = String(inst.bank_verification?.ifsc_code || '').trim().toUpperCase();

    if (status === 'CONFIRMED') {
      if (prevStatus !== 'SUBMITTED' || !prevMaker) {
        throw new ConflictException('Two-step gate: a user must first submit bank verification (PENDING/SUBMITTED) before another user can mark it CONFIRMED.');
      }
      this.auth.assertMakerNotChecker(prevMaker, user.email, 'UC3 bank verification confirmation');
      const effectiveSfms = submittedSfms || cleanSfms;
      const effectiveIfsc = submittedIfsc || cleanIfsc;
      if (submittedSfms && cleanSfms && cleanSfms !== submittedSfms) {
        throw new ConflictException('D2: Approver cannot change submitted SFMS reference at confirm time. Reject/return to maker instead.');
      }
      if (submittedIfsc && cleanIfsc && cleanIfsc !== submittedIfsc) {
        throw new ConflictException('D2: Approver cannot change submitted IFSC code at confirm time. Reject/return to maker instead.');
      }
      if (!sfmsPattern.test(effectiveSfms)) {
        throw new ConflictException('D1: Valid SFMS reference is required before marking a received BG as CONFIRMED.');
      }
      if (!ifscPattern.test(effectiveIfsc)) {
        throw new ConflictException('D1: Valid issuing bank IFSC code is required before marking a received BG as CONFIRMED.');
      }
      if (!inst.docs.includes('BANK_VERIFICATION') && !inst.docs.includes('BANK_CONFIRMATION')) {
        throw new ConflictException('Upload the bank confirmation advice (BANK_CONFIRMATION) before marking this BG as CONFIRMED.');
      }
    }

    const nextStatus = status === 'PENDING' ? 'SUBMITTED' : status;
    inst.bank_verification = {
      sfms_ref: nextStatus === 'CONFIRMED' ? (submittedSfms || cleanSfms) : cleanSfms,
      ifsc_code: nextStatus === 'CONFIRMED' ? (submittedIfsc || cleanIfsc) : cleanIfsc,
      confirmation_status: nextStatus,
      submitted_by: nextStatus === 'SUBMITTED' ? user.email : prevMaker,
      verified_by: nextStatus === 'CONFIRMED' ? user.email : null,
      verified_at: new Date().toISOString(),
      note: body.note || '',
    };
    if (nextStatus === 'DENIED') {
      inst.docs = inst.docs.filter((d: string) => d !== 'BANK_VERIFICATION' && d !== 'BANK_CONFIRMATION');
    }
    this.data.persistSnapshot();
    await this.data.logEvent(user, 'UC3_BANK_VERIFICATION', 'instrument', String(inst.id), null, inst.bank_verification);
    return {
      ok: true,
      advance_blocked: status !== 'CONFIRMED',
      bank_verification: inst.bank_verification,
    };
  }

  @Post('instruments/:id/bank-event')
  async recordBankEvent(
    @Param('id') id: string,
    @Body()
    body: {
      event_type: 'ISSUED' | 'AMENDED' | 'AMENDMENT' | 'CHARGES' | 'PAYMENT' | 'CANCELLATION' | 'ACCEPTANCE' | 'DISCREPANCY' | 'MARGIN_RELEASE';
      doc_ref?: string;
      document_id?: string;
      confirm?: boolean;
      reject?: boolean;
      withdraw?: boolean;
      event_date?: string;
      amount_inr?: number;
      note?: string;
    },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const allowed = new Set(['ISSUED', 'AMENDED', 'AMENDMENT', 'CHARGES', 'PAYMENT', 'CANCELLATION', 'ACCEPTANCE', 'DISCREPANCY', 'MARGIN_RELEASE']);
    if (!allowed.has(body?.event_type)) {
      throw new BadRequestException('Invalid event_type. Expected ISSUED|AMENDED|CHARGES|PAYMENT|CANCELLATION|ACCEPTANCE|DISCREPANCY|MARGIN_RELEASE.');
    }
    const docRefOrId = (body?.document_id || body?.doc_ref || '').trim();
    if (!docRefOrId) {
      throw new ConflictException('Uploaded document ID is required to record a bank event.');
    }
    const docByEvent: Record<string, string> = {
      ISSUED: 'ISSUE_ADVICE',
      AMENDED: 'AMENDMENT_ADVICE',
      CHARGES: 'CHARGES_ADVICE',
      AMENDMENT: 'AMENDMENT_ADVICE',
      ACCEPTANCE: 'ACCEPTANCE_ADVICE',
      DISCREPANCY: 'DISCREPANCY_NOTICE',
      PAYMENT: 'PAYMENT_ADVICE',
      CANCELLATION: 'CANCELLATION_ADVICE',
      MARGIN_RELEASE: 'FD_RELEASE_ADVICE',
    };
    const requiredDocType = docByEvent[body.event_type];
    const strictTypes = new Set(['CANCELLATION', 'ISSUED', 'PAYMENT']);
    const asOfDate = await this.data.getAsOfDate();

    const payload = {
      event_type: body.event_type,
      doc_ref: docRefOrId,
      document_id: body.document_id || docRefOrId,
      doc_type: requiredDocType,
      event_date: body.event_date || asOfDate,
      amount_inr: body.amount_inr ?? null,
      note: (body.note || '').trim(),
      confirmation_status: body.event_type === 'CANCELLATION' ? 'PENDING_CONFIRMATION' : 'RECORDED',
      recorded_by: user.email,
      recorded_at: new Date().toISOString(),
    };

    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const inst = (snap.instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id || i.bank_ref_no === id);
      if (!inst) throw new NotFoundException('Instrument not found');
      const uploadedDocs: any[] = Array.isArray(inst.uploaded_documents) ? inst.uploaded_documents : [];

      if (body.event_type === 'CANCELLATION' && body.confirm) {
        const pending = (inst.bank_events || []).find(
          (e: any) => e.event_type === 'CANCELLATION' && e.confirmation_status === 'PENDING_CONFIRMATION',
        );
        if (!pending) {
          throw new ConflictException('No pending cancellation bank event found to confirm.');
        }
        this.auth.assertMakerNotChecker(pending.recorded_by || '', user.email, 'cancellation advice confirmation');
        pending.confirmation_status = 'CONFIRMED';
        pending.confirmed_by = user.email;
        pending.confirmed_at = new Date().toISOString();
        inst.docs = Array.isArray(inst.docs) ? inst.docs : [];
        if (!inst.docs.includes('CANCELLATION_ADVICE')) inst.docs.push('CANCELLATION_ADVICE');
        inst.status = 'READY_TO_CLOSE';
        this.data.persistSnapshot();
        await this.data.logEvent(user, 'BANK_EVENT_CANCELLATION_CONFIRMED', 'instrument', String(inst.id), null, pending);
        return { ok: true, status: inst.status, event: pending };
      }

      if (body.event_type === 'CANCELLATION' && body.reject) {
        const pending = (inst.bank_events || []).find(
          (e: any) => e.event_type === 'CANCELLATION' && e.confirmation_status === 'PENDING_CONFIRMATION',
        );
        if (!pending) {
          throw new ConflictException('No pending cancellation bank event found to reject.');
        }
        this.auth.assertMakerNotChecker(pending.recorded_by || '', user.email, 'cancellation advice rejection');
        const reason = (body.note || '').trim();
        if (!reason) {
          throw new BadRequestException('A rejection reason is required.');
        }
        pending.confirmation_status = 'REJECTED';
        pending.rejected_by = user.email;
        pending.rejected_at = new Date().toISOString();
        pending.rejection_reason = reason;
        this.data.persistSnapshot();
        await this.data.logEvent(user, 'BANK_EVENT_CANCELLATION_REJECTED', 'instrument', String(inst.id), null, pending);
        return { ok: true, status: inst.status, event: pending };
      }

      if (body.event_type === 'CANCELLATION' && body.withdraw) {
        const events: any[] = Array.isArray(inst.bank_events) ? inst.bank_events : [];
        const userLower = user.email.toLowerCase();
        const toRemove = events.filter(
          (e: any) =>
            e.event_type === 'CANCELLATION' &&
            e.confirmation_status === 'PENDING_CONFIRMATION' &&
            String(e.recorded_by || '').toLowerCase() === userLower,
        );
        if (toRemove.length === 0) {
          const anyPending = events.find(
            (e: any) => e.event_type === 'CANCELLATION' && e.confirmation_status === 'PENDING_CONFIRMATION',
          );
          if (anyPending) {
            throw new ForbiddenException('Only the user who recorded this pending event can withdraw it.');
          }
          throw new ConflictException('No pending cancellation bank event found to withdraw.');
        }
        inst.bank_events = events.filter(
          (e: any) =>
            !(
              e.event_type === 'CANCELLATION' &&
              e.confirmation_status === 'PENDING_CONFIRMATION' &&
              String(e.recorded_by || '').toLowerCase() === userLower
            ),
        );
        this.data.persistSnapshot();
        await this.data.logEvent(user, 'BANK_EVENT_CANCELLATION_WITHDRAWN', 'instrument', String(inst.id), { removed: toRemove.length }, null);
        return { ok: true, status: inst.status, withdrawn: true, removed: toRemove.length };
      }

      if (strictTypes.has(body.event_type)) {
        const matchedDoc = uploadedDocs.find(
          (d) =>
            String(d.doc_type || '').toUpperCase() === requiredDocType &&
            (String(d.id) === docRefOrId || String(d.file_name || '') === docRefOrId),
        );
        if (!matchedDoc) {
          throw new ConflictException(
            `A real uploaded ${requiredDocType} document ID is required for ${body.event_type} (free text is rejected). Upload the file first via POST /uploads/document.`,
          );
        }
      }

      inst.bank_events = [payload, ...(inst.bank_events || [])];
      inst.docs = Array.isArray(inst.docs) ? inst.docs : [];
      if (body.event_type === 'CANCELLATION') {
        // R11 is NOT cleared until a second user confirms.
        this.data.persistSnapshot();
        await this.data.logEvent(user, 'BANK_EVENT_CANCELLATION', 'instrument', String(inst.id), null, payload);
        return { ok: true, status: inst.status, awaiting_second_user: true, event: payload };
      }
      if (requiredDocType && !inst.docs.includes(requiredDocType)) inst.docs.push(requiredDocType);
      // LC-03: Prefer explicit event_date or uploaded advice doc_date over global asOfDate
      const refDoc = uploadedDocs.find((d) => String(d.id) === docRefOrId || String(d.file_name || '') === docRefOrId);
      if (!body.event_date && refDoc?.doc_date) {
        payload.event_date = String(refDoc.doc_date).slice(0, 10);
      }
      if (body.event_type === 'ISSUED' && (inst.status === 'REQUESTED' || inst.status === 'IN_APPROVAL' || inst.status === 'APPROVED_CREATE_IN_SAP')) {
        inst.status = 'ACTIVE';
        // E5: Only set bank_ref_no from explicit bank_ref_no (MT700 field 20 / BG number), never raw file ID/name.
        const explicitRef = String((body as any).bank_ref_no || '').trim();
        if (explicitRef) {
          inst.bank_ref_no = explicitRef;
        }
        // LC-15: Move deal amount from headroom into used_inr when ISSUED
        if (String(inst.direction || '').toUpperCase() !== 'RECEIVED') {
          const bShort = String(inst.bank_short || '').toUpperCase();
          const bkt = String(inst.kind || '').toUpperCase().includes('LC') && String(inst.kind || '').toUpperCase() !== 'SBLC' ? 'LC' : 'BG';
          const useAmt = Number(inst.amount_inr || inst.amount || 0);
          for (const lim of ((snap.bank_limits || []) as any[])) {
            if (String(lim.bank_short || '').toUpperCase() === bShort && (lim.limit_type === bkt || lim.limit_type === 'TOTAL')) {
              const san = Number(lim.sanctioned_inr || 0);
              lim.used_inr = Number(lim.used_inr || 0) + useAmt;
              lim.headroom_inr = san - lim.used_inr;
              lim.utilisation_pct = san > 0 ? Math.round((lim.used_inr / san) * 1000) / 10 : 0;
            }
          }
        }
      }
      // LC-01 & LC-06: Track LC PAYMENT drawings & running balance -> PARTIALLY_DRAWN / PAID
      if (body.event_type === 'PAYMENT') {
        const payAmt = Number(body.amount_inr ?? inst.amount_inr ?? inst.amount ?? 0);
        inst.drawings = Array.isArray(inst.drawings) ? inst.drawings : [];
        inst.drawings.push({
          doc_ref: docRefOrId,
          amount_inr: payAmt,
          value_date: payload.event_date,
          recorded_by: user.email,
        });
        const totalDrawn = inst.drawings.reduce((s: number, dr: any) => s + Number(dr.amount_inr || 0), 0);
        const face = Number(inst.amount_inr || inst.amount || 0);
        const tol = Number(inst.tolerance_pct || 0);
        const maxDraw = face * (1 + tol);
        inst.total_drawn_inr = totalDrawn;
        inst.balance_inr = Math.max(0, maxDraw - totalDrawn);
        if (face > 0 && totalDrawn >= face) {
          inst.status = 'PAID';
          // Release limit on full payment
          const bShort = String(inst.bank_short || '').toUpperCase();
          const bkt = String(inst.kind || '').toUpperCase().includes('LC') && String(inst.kind || '').toUpperCase() !== 'SBLC' ? 'LC' : 'BG';
          for (const lim of ((snap.bank_limits || []) as any[])) {
            if (String(lim.bank_short || '').toUpperCase() === bShort && (lim.limit_type === bkt || lim.limit_type === 'TOTAL')) {
              const san = Number(lim.sanctioned_inr || 0);
              lim.used_inr = Math.max(0, Number(lim.used_inr || 0) - face);
              lim.headroom_inr = san - lim.used_inr;
              lim.utilisation_pct = san > 0 ? Math.round((lim.used_inr / san) * 1000) / 10 : 0;
            }
          }
        } else if (totalDrawn > 0) {
          inst.status = 'PARTIALLY_DRAWN';
        }
      }
      if (body.event_type === 'DISCREPANCY') {
        inst.status = 'DISCREPANCY_PENDING';
      }
      this.data.persistSnapshot();
      await this.data.logEvent(user, `BANK_EVENT_${body.event_type}`, 'instrument', String(inst.id), null, payload);
      return { ok: true, status: inst.status, event: payload };
    }

    const dbInst = await this.data.prisma.instrument.findFirst({
      where: /^\d+$/.test(id) ? { OR: [{ id: BigInt(id) }, { dealNo: id }] } : { dealNo: id },
    });
    if (!dbInst) throw new NotFoundException('Instrument not found');

    if (body.event_type === 'CANCELLATION' && body.confirm) {
      const pendingEvent = await this.data.prisma.eventLog.findFirst({
        where: { instrumentId: dbInst.id, eventType: 'BANK_EVENT_CANCELLATION' },
        orderBy: { occurredAt: 'desc' },
      });
      if (!pendingEvent) {
        throw new ConflictException('No pending cancellation bank event found to confirm.');
      }
      const pendingAfter = (pendingEvent.after || {}) as Record<string, unknown>;
      this.auth.assertMakerNotChecker(String(pendingAfter.recorded_by || pendingEvent.actorId || ''), user.email, 'cancellation advice confirmation');
      await this.data.prisma.instrument.update({ where: { id: dbInst.id }, data: { status: 'READY_TO_CLOSE' } });
      await this.data.logEvent(
        user,
        'BANK_EVENT_CANCELLATION_CONFIRMED',
        'instrument',
        dbInst.id.toString(),
        { status: dbInst.status },
        { status: 'READY_TO_CLOSE', confirmed_by: user.email, doc_ref: docRefOrId },
        dbInst.id,
      );
      return { ok: true, status: 'READY_TO_CLOSE', confirmed_by: user.email, persisted: 'postgres' };
    }

    if (strictTypes.has(body.event_type)) {
      const matchedDoc = await this.data.prisma.document.findFirst({
        where: {
          instrumentId: dbInst.id,
          docType: requiredDocType,
          OR: [
            ...(/^\d+$/.test(docRefOrId) ? [{ id: BigInt(docRefOrId) }] : []),
            { fileName: docRefOrId },
          ],
        },
      });
      if (!matchedDoc) {
        throw new ConflictException(
          `A real uploaded ${requiredDocType} document ID is required for ${body.event_type} (free text is rejected). Upload the file first via POST /uploads/document.`,
        );
      }
    }

    if (body.event_type === 'CANCELLATION') {
      await this.data.logEvent(user, 'BANK_EVENT_CANCELLATION', 'instrument', dbInst.id.toString(), null, payload, dbInst.id);
      return { ok: true, id: dbInst.id.toString(), status: dbInst.status, awaiting_second_user: true, event: payload, persisted: 'postgres' };
    }
    if (body.event_type === 'ISSUED' && (dbInst.status === 'REQUESTED' || dbInst.status === 'IN_APPROVAL')) {
      await this.data.prisma.instrument.update({ where: { id: dbInst.id }, data: { status: 'ACTIVE' } });
    }
    await this.data.logEvent(user, `BANK_EVENT_${body.event_type}`, 'instrument', dbInst.id.toString(), null, payload, dbInst.id);
    return { ok: true, id: dbInst.id.toString(), event: payload, persisted: 'postgres' };
  }

  @Post('requests/draft')
  async createDraftRequest(
    @Body()
    body: {
      kind: 'IMPORT_LC' | 'ISSUED_BG' | 'RECEIVED_BG';
      bank: string;
      counterparty: string;
      amount_inr: number;
      currency?: string;
      end_date?: string;
      claim_expiry_date?: string;
      contract_end_date?: string;
      margin_pct?: number;
      po_ref?: string;
      note?: string;
    },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const check = await this.precheckRequest(body, email);
    if (!check.ok) {
      throw new ConflictException(check.issues.join(' '));
    }
    const dealNo = `REQ-${Date.now().toString().slice(-6)}`;
    const approvalSummary = `Gate 1 (CREATION): ${body.kind} at ${body.bank} for ${body.counterparty} — Rs ${body.amount_inr} (${dealNo})`;
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const newId = ((snap.instruments || []).reduce((m: number, i: any) => Math.max(m, Number(i.id || 0)), 0) || 1000) + 1;
      const inst = {
        id: newId,
        deal_no: dealNo,
        bank_short: body.bank,
        bank_ref_no: null,
        counterparty_name: body.counterparty,
        kind: body.kind,
        direction: body.kind === 'RECEIVED_BG' ? 'RECEIVED' : 'ISSUED',
        currency: body.currency || 'INR',
        amount: body.amount_inr,
        amount_inr: body.amount_inr,
        end_date: body.end_date || null,
        claim_expiry_date: body.claim_expiry_date || null,
        status: 'REQUESTED',
        docs: [],
        uploaded_documents: [],
        drawings: [],
        closure_checks: body.kind === 'IMPORT_LC'
          ? [
              { item_code: 'LC_1', item_label: 'LC payment(s) made & settled', done: false, auto: true },
              { item_code: 'LC_2', item_label: 'Unutilised balance released by bank', done: false, auto: true },
              { item_code: 'LC_3', item_label: 'Margin FD released', done: false, auto: true },
              { item_code: 'LC_4', item_label: 'Bill of Entry / IDPMS submitted', done: false, auto: true },
              { item_code: 'LC_5', item_label: 'Deal settled/expired in TRM', done: false, auto: true },
              { item_code: 'LC_6', item_label: 'Not on latest bank statement (R1)', done: false, auto: true },
              { item_code: 'LC_7', item_label: 'No documents pending', done: false, auto: false },
            ]
          : [
              { item_code: 'BG_1', item_label: 'Underlying obligation finished', done: false, auto: false },
              { item_code: 'BG_2', item_label: 'Original returned or release letter received (B7)', done: false, auto: false },
              { item_code: 'BG_3', item_label: 'Bank cancellation advice received (B8)', done: false, auto: true },
              { item_code: 'BG_4', item_label: 'Claim expiry passed or bank cancelled earlier', done: false, auto: true },
              { item_code: 'BG_5', item_label: 'Margin FD released', done: false, auto: true },
              { item_code: 'BG_6', item_label: 'Commission stopped after cancellation', done: false, auto: true },
              { item_code: 'BG_7', item_label: 'Contingent liability removed in FI', done: false, auto: true },
              { item_code: 'BG_8', item_label: 'Deal settled/expired in TRM', done: false, auto: true },
              { item_code: 'BG_9', item_label: 'Not on latest bank statement (R1)', done: false, auto: true },
            ],
        closure_items_done: 0,
        closure_items_total: body.kind === 'IMPORT_LC' ? 7 : 9,
        links: body.po_ref ? [body.po_ref] : [],
        created_by: user.email,
        note: body.note || '',
      };
      const gate1Proposal = {
        id: `prop-${Date.now()}`,
        gate: 'CREATION',
        agent: 'CREATION',
        instrument_id: String(newId),
        deal_no: dealNo,
        amount_inr: Number(body.amount_inr || 0),
        proposal_type: 'CREATION',
        summary: approvalSummary,
        doa_tier: check.doa_tier,
        approver_role: check.approver_role,
        confidence: 1.0,
        status: 'PENDING',
        created_by: user.email,
        created_at: new Date().toISOString(),
      };
      snap.instruments = [inst, ...(snap.instruments || [])];
      snap.agent_proposals = [gate1Proposal, ...(snap.agent_proposals || [])].slice(0, 100);
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'DRAFT_REQUEST_CREATED', 'instrument', String(newId), null, inst);
      return { ok: true, deal: inst, approval: gate1Proposal };
    }
    const createdProposal = await this.data.prisma.agentProposal.create({
      data: {
        agent: 'CREATION',
        proposalType: 'CREATION',
        payload: {
          summary: approvalSummary,
          deal_no: dealNo,
          amount_inr: Number(body.amount_inr || 0),
          doa_tier: check.doa_tier,
          approver_role: check.approver_role,
          created_by: user.email,
        },
        confidence: 1.0,
        status: 'PENDING',
      },
    });
    await this.data.logEvent(user, 'DRAFT_REQUEST_CREATED', 'request', dealNo, null, body);
    return serializeJson({ ok: true, deal_no: dealNo, approval_id: String(createdProposal.id) });
  }

  /** LC-06: Record a partial or full LC drawing with R06 cumulative tolerance check. */
  @Post('instruments/:id/drawings')
  async recordDrawing(
    @Param('id') id: string,
    @Body() body: { amount_inr: number; presentation_date?: string; docs_ref?: string; note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const drawAmt = Number(body?.amount_inr || 0);
    if (!Number.isFinite(drawAmt) || drawAmt <= 0) {
      throw new BadRequestException('Drawing amount_inr must be a positive number.');
    }
    if (!this.data.useSnapshot) {
      throw new ConflictException('Drawings write endpoint currently supports demo snapshot mode; run against Postgres migration for live writes.');
    }
    const inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id);
    if (!inst) throw new NotFoundException('Instrument not found');
    const face = Number(inst.amount_inr || 0);
    const tolPct = Number(inst.tolerance_pct || 0);
    const maxAllowed = face * (1 + tolPct / 100);
    const existingDrawings: any[] = Array.isArray(inst.drawings) ? inst.drawings : [];
    const totalDrawn = existingDrawings.reduce((s, d) => s + Number(d.amount_inr || 0), 0);
    if (totalDrawn + drawAmt > maxAllowed + 0.01) {
      throw new ConflictException(`R06: Cumulative drawings (${totalDrawn + drawAmt}) exceed LC face + tolerance (${maxAllowed.toFixed(2)}).`);
    }
    const drawing = {
      id: `draw-${Date.now()}`,
      presentation_date: body.presentation_date || (await this.data.getAsOfDate()),
      amount_inr: drawAmt,
      docs_ref: body.docs_ref || null,
      note: body.note || '',
      status: 'PRESENTED',
      recorded_by: user.email,
      recorded_at: new Date().toISOString(),
    };
    inst.drawings = [drawing, ...existingDrawings];
    const newTotal = totalDrawn + drawAmt;
    inst.paid_amount_inr = newTotal;
    inst.remaining_balance_inr = Math.max(0, Math.round((maxAllowed - newTotal) * 100) / 100);
    if (inst.remaining_balance_inr <= 0) inst.status = 'PAID';
    this.data.persistSnapshot();
    await this.data.logEvent(user, 'LC_DRAWING_RECORDED', 'instrument', String(inst.id), null, drawing);
    return { ok: true, drawing, total_drawn_inr: newTotal, remaining_balance_inr: inst.remaining_balance_inr, status: inst.status };
  }

  /** LC-11 / UC5: Record a bank discrepancy notice with 5-banking-day examination deadline. */
  @Post('instruments/:id/discrepancies')
  async recordDiscrepancy(
    @Param('id') id: string,
    @Body() body: { notice_date?: string; items: string[]; charges_inr?: number; note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    if (!this.data.useSnapshot) {
      throw new ConflictException('Discrepancy endpoint currently supports demo snapshot mode.');
    }
    const inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id);
    if (!inst) throw new NotFoundException('Instrument not found');
    const noticeDate = body.notice_date || (await this.data.getAsOfDate());
    const due = new Date(`${noticeDate}T00:00:00Z`);
    due.setUTCDate(due.getUTCDate() + 7); // ~5 banking days buffer
    const disc = {
      id: `disc-${Date.now()}`,
      notice_date: noticeDate,
      exam_deadline: due.toISOString().slice(0, 10),
      items: Array.isArray(body.items) ? body.items : [],
      charges_inr: Number(body.charges_inr || 0),
      decision: 'PENDING',
      decided_by: null,
      note: body.note || '',
      recorded_by: user.email,
      recorded_at: new Date().toISOString(),
    };
    inst.discrepancies = [disc, ...(Array.isArray(inst.discrepancies) ? inst.discrepancies : [])];
    this.data.persistSnapshot();
    await this.data.logEvent(user, 'LC_DISCREPANCY_RECORDED', 'instrument', String(inst.id), null, disc);
    return { ok: true, discrepancy: disc };
  }

  /** LC-11 / UC5: Approver HITL decision (WAIVED / REFUSED) on a pending discrepancy. */
  @Post('instruments/:id/discrepancies/:discId/decide')
  async decideDiscrepancy(
    @Param('id') id: string,
    @Param('discId') discId: string,
    @Body() body: { decision: 'WAIVED' | 'REFUSED'; reason: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role); // one-user model: Treasury runs this; approvals follow the approval policy
    if (!body?.reason || body.reason.trim().length < 5) {
      throw new BadRequestException('A decision reason (>= 5 chars) is required.');
    }
    const inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id);
    if (!inst) throw new NotFoundException('Instrument not found');
    const disc = (inst.discrepancies || []).find((d: any) => d.id === discId);
    if (!disc) throw new NotFoundException('Discrepancy not found');
    disc.decision = body.decision;
    disc.decision_reason = body.reason.trim();
    disc.decided_by = user.email;
    disc.decided_at = new Date().toISOString();
    this.data.persistSnapshot();
    await this.data.logEvent(user, `LC_DISCREPANCY_${body.decision}`, 'instrument', String(inst.id), null, disc);
    return { ok: true, discrepancy: disc };
  }

  /** UC6 / R08: Create versioned amendment (MT707/MT767) — holds until beneficiary acceptance. */
  @Post('instruments/:id/amendments')
  async recordAmendment(
    @Param('id') id: string,
    @Body() body: { field_changed: string; new_value: string | number; beneficiary_accepted?: boolean; note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id);
    if (!inst) throw new NotFoundException('Instrument not found');
    const nextVersion = Number(inst.version_no || 1) + 1;
    const accepted = Boolean(body.beneficiary_accepted);
    const amend = {
      id: `amd-${Date.now()}`,
      version_no: nextVersion,
      field_changed: body.field_changed,
      old_value: inst[body.field_changed] ?? null,
      new_value: body.new_value,
      status: accepted ? 'EFFECTIVE' : 'HOLD_AWAITING_BENEFICIARY_ACCEPTANCE',
      recorded_by: user.email,
      recorded_at: new Date().toISOString(),
      note: body.note || '',
    };
    inst.versions = [{ version_no: Number(inst.version_no || 1), snapshot_at: new Date().toISOString(), amount_inr: inst.amount_inr, end_date: inst.end_date }, ...(Array.isArray(inst.versions) ? inst.versions : [])];
    inst.amendments = [amend, ...(Array.isArray(inst.amendments) ? inst.amendments : [])];
    if (accepted) {
      inst.version_no = nextVersion;
      if (body.field_changed === 'amount_inr' || body.field_changed === 'end_date' || body.field_changed === 'claim_expiry_date') {
        (inst as Record<string, unknown>)[body.field_changed] = body.new_value;
      }
    }
    this.data.persistSnapshot();
    await this.data.logEvent(user, accepted ? 'AMENDMENT_EFFECTIVE' : 'AMENDMENT_HELD_R08', 'instrument', String(inst.id), null, amend);
    return { ok: true, amendment: amend, version_no: inst.version_no };
  }

  /** BG-02 / BG-03: Record BG reduction (pro-rata), invocation (5bd URDG 758 Art. 20), or claim paid. */
  @Post('instruments/:id/bg-event')
  async recordBgLifecycleEvent(
    @Param('id') id: string,
    @Body() body: { event_type: 'REDUCTION' | 'INVOCATION' | 'CLAIM_PAID'; amount_inr: number; event_date?: string; note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id);
    if (!inst) throw new NotFoundException('Instrument not found');
    const amt = Number(body.amount_inr || 0);
    const evDate = body.event_date || (await this.data.getAsOfDate());
    let examDeadline: string | null = null;
    if (body.event_type === 'REDUCTION') {
      const curAmt = Number(inst.amount_inr || 0);
      if (amt <= 0 || amt > curAmt) throw new BadRequestException('Reduction amount must be > 0 and <= current BG amount.');
      const ratio = (curAmt - amt) / curAmt;
      inst.amount_inr = Math.round((curAmt - amt) * 100) / 100;
      if (inst.required_margin_inr != null) {
        inst.required_margin_inr = Math.round(Number(inst.required_margin_inr) * ratio * 100) / 100;
      }
    } else if (body.event_type === 'INVOCATION') {
      inst.status = 'INVOKED';
      const d = new Date(`${evDate}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 7); // 5 business days URDG 758 Art. 20
      examDeadline = d.toISOString().slice(0, 10);
    } else if (body.event_type === 'CLAIM_PAID') {
      inst.status = 'PAID';
      inst.paid_amount_inr = Number(inst.paid_amount_inr || 0) + amt;
    }
    const ev = { id: `bgev-${Date.now()}`, event_type: body.event_type, amount_inr: amt, event_date: evDate, urdg_exam_deadline: examDeadline, note: body.note || '', recorded_by: user.email };
    inst.bg_events = [ev, ...(Array.isArray(inst.bg_events) ? inst.bg_events : [])];
    this.data.persistSnapshot();
    await this.data.logEvent(user, `BG_${body.event_type}`, 'instrument', String(inst.id), null, ev);
    return { ok: true, event: ev, amount_inr: inst.amount_inr, required_margin_inr: inst.required_margin_inr, status: inst.status };
  }

  /** P2 (RUL-07, RUL-08, RUL-15, WF-04): Unified case-level P2 checks & costed options. */
  @Get('instruments/:id/p2-checks')
  async getP2Checks(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    const asOf = await this.data.getAsOfDate();
    let inst: any = null;
    if (this.data.useSnapshot) {
      inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id);
    } else {
      const isNum = /^\d+$/.test(id);
      const dbInst = await this.data.prisma.instrument.findFirst({
        where: isNum ? { OR: [{ id: BigInt(id) }, { dealNo: id }] } : { dealNo: id },
        include: { bank: true, counterparty: true, documents: true },
      });
      if (dbInst) inst = this.data.mapInstrument(dbInst);
    }
    if (!inst) throw new NotFoundException('Instrument not found');
    const amt = Number(inst.amount_inr || inst.amount || 0);
    const rate = Number(inst.commission_rate ?? 0);
    // PW-6: commission_rate is stored as a fraction (e.g. 0.012 = 1.2%); do NOT divide fractions by 100.
    const rateFrac = rate > 0 && rate < 1 ? rate : rate / 100;
    const ratePctDisplay = Math.round(rateFrac * 10000) / 100;
    const extendCost6m = Math.round(amt * rateFrac * 0.5 * 100) / 100;
    const isBg = String(inst.kind || '').toUpperCase().includes('BG');
    const isReceivedBg = String(inst.kind || '').toUpperCase() === 'RECEIVED_BG';
    const docs = new Set((inst.docs || []).map((d: string) => String(d).toUpperCase()));
    return {
      deal_no: inst.deal_no,
      as_of: asOf,
      kind: inst.kind,
      extend_or_release: isBg
        ? {
            options: [
              { code: 'EXTEND_6M', label: 'Extend 6 months', estimated_cost_inr: extendCost6m, commission_rate_pct: ratePctDisplay },
              { code: 'RELEASE', label: 'Obtain release & close', estimated_cost_inr: 0, limit_freed_inr: amt },
            ],
            recommendation: rateFrac > 0 ? 'Compare contract need vs renewal cost' : 'Commission rate missing — needs review',
          }
        : null,
      received_bg_gate: isReceivedBg
        ? {
            verified: docs.has('BANK_VERIFICATION') || docs.has('BANK_CONFIRMATION'),
            advance_blocked: !(docs.has('BANK_VERIFICATION') || docs.has('BANK_CONFIRMATION')),
            sla_working_days: 5,
          }
        : null,
      lc_closure_auto: !isBg
        ? {
            trm_settled: ['SETTLED', 'EXPIRED', 'CLOSED', 'REVERSED_IN_SAP'].includes(String(inst.status || '').toUpperCase()),
            margin_release_proven: docs.has('FD_RELEASE_ADVICE') || Number(inst.required_margin_inr || 0) <= 0,
          }
        : null,
      gates_map: {
        CREATE: 'GATE_1_CREATION',
        AMEND: 'GATE_2_INCREASE_EXTENSION',
        DISCREPANCY_WAIVER: 'GATE_3_DISCREPANCY_WAIVER',
        INVOCATION: 'GATE_4_INVOCATION_RESPONSE',
        CLOSURE_NO_ORIGINAL: 'GATE_5_CLOSURE_NO_ORIGINAL',
      },
    };
  }

  /** PW-12: Live P5 extras (partial drawings balance, IDPMS/EDPMS ageing, FX reval, linked PO, invocation). */
  @Get('instruments/:id/p5-extras')
  async getP5Extras(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    const asOf = await this.data.getAsOfDate();
    let inst: any = null;
    if (this.data.useSnapshot) {
      inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id);
    } else {
      const isNum = /^\d+$/.test(id);
      const dbInst = await this.data.prisma.instrument.findFirst({
        where: isNum ? { OR: [{ id: BigInt(id) }, { dealNo: id }] } : { dealNo: id },
        include: { bank: true, counterparty: true, documents: true },
      });
      if (dbInst) inst = this.data.mapInstrument(dbInst);
    }
    if (!inst) throw new NotFoundException('Instrument not found');
    const extras = await this.engine.getP5CaseExtras({
      as_of: asOf,
      kind: inst.kind,
      amount_inr: Number(inst.amount_inr || inst.amount || 0),
      amount_fc: Number(inst.amount || inst.amount_inr || 0),
      currency: inst.currency || 'INR',
      tolerance_pct: Number(inst.tolerance_pct || 0),
      reference_date: inst.start_date || asOf,
      contract_due_date: inst.end_date || null,
      drawings: inst.drawings || [],
      linked_instruments: [],
    });
    return { deal_no: inst.deal_no, as_of: asOf, ...extras };
  }

  /** PW-9: Generate a deterministic draft bank letter for any blocker (human sends; never auto-sent). */
  @Post('instruments/:id/draft-letter')
  async draftBlockerLetter(
    @Param('id') id: string,
    @Body() body: { blocker_type?: string; new_expiry_date?: string; extend_cost_inr?: number },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    let inst: any = null;
    if (this.data.useSnapshot) {
      inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id);
    } else {
      const isNum = /^\d+$/.test(id);
      const dbInst = await this.data.prisma.instrument.findFirst({
        where: isNum ? { OR: [{ id: BigInt(id) }, { dealNo: id }] } : { dealNo: id },
        include: { bank: true, counterparty: true },
      });
      if (dbInst) inst = this.data.mapInstrument(dbInst);
    }
    if (!inst) throw new NotFoundException('Instrument not found');
    const draft = await this.engine.draftLetter({
      blocker_type: body?.blocker_type || 'CHASE',
      deal: inst,
      new_expiry_date: body?.new_expiry_date,
      extend_cost_inr: body?.extend_cost_inr,
    });
    await this.data.logEvent(user, 'DRAFT_LETTER_GENERATED', 'instrument', String(inst.id), null, { blocker_type: body?.blocker_type || 'CHASE' });
    return { deal_no: inst.deal_no, ...draft };
  }

  /** Proof-gated execution helper used by BOTH self-confirm (/decide) and approver approval (/approvals/:token/decide). */
  private async executeOption(
    inst: any,
    optCode: string,
    actor: any,
    noteText: string,
    asOfStr: string,
    eventType: 'SELF_CONFIRMED' | 'APPROVED_BY',
  ) {
    const code = String(optCode || '').toUpperCase();
    const isCancelOrRelease = ['RELEASE', 'LET_LAPSE', 'SEND_CANCEL_REQ', 'RETURN_ORIG', 'CLOSE_LC'].includes(code);

    if (isCancelOrRelease) {
      // NEVER close without proof! Move to awaiting bank cancellation advice.
      const nextFlag = code === 'SEND_CANCEL_REQ' ? 'Awaiting bank cancellation' : 'Awaiting bank cancellation advice';
      await this.data.prisma.instrument.update({
        where: { id: inst.id },
        data: { milestone: nextFlag },
      });
      await this.data.logEvent(
        actor,
        eventType,
        'instrument',
        inst.id.toString(),
        { status: inst.status, milestone: inst.milestone },
        {
          summary: `${eventType} ${code.replace(/_/g, ' ')} by ${actor.name} — ${noteText}. Moved to "${nextFlag}" (cannot close until required proof docs are MATCHED).`,
          status: inst.status,
          milestone: nextFlag,
          reason: noteText,
          option_code: code,
        },
        inst.id,
      );
      return {
        status: inst.status,
        milestone: nextFlag,
        message: `${eventType} — ${nextFlag}. Upload required MATCHED proof documents to close.`,
      };
    }

    if (code === 'WAIVE') {
      const nextFlag = 'Discrepancy waived — ready for payment';
      const nextStatus = inst.status === 'DISCREPANCY' || inst.status === 'ACTIVE' ? 'UTILISED' : inst.status;
      await this.data.prisma.instrument.update({
        where: { id: inst.id },
        data: { status: nextStatus, milestone: nextFlag },
      });
      // Resolve ONLY discrepancy blockers for this deal
      await this.data.prisma.blocker.updateMany({
        where: {
          dealNo: inst.dealNo,
          status: 'OPEN',
          OR: [
            { reasonCode: { contains: 'DISCREP', mode: 'insensitive' } },
            { why: { contains: 'discrep', mode: 'insensitive' } },
            { why: { contains: 'waive', mode: 'insensitive' } },
          ],
        },
        data: {
          status: 'RESOLVED',
          resolvedBy: actor.email || actor.name,
          resolvedAt: new Date(),
          resolvedNote: `${eventType}: ${noteText}`,
        },
      });
      await this.data.logEvent(
        actor,
        eventType,
        'instrument',
        inst.id.toString(),
        { status: inst.status, milestone: inst.milestone },
        {
          summary: `${eventType} WAIVE discrepancy by ${actor.name} — ${noteText}. Discrepancy cleared; ready for payment.`,
          status: nextStatus,
          milestone: nextFlag,
          reason: noteText,
          option_code: code,
        },
        inst.id,
      );
      return {
        status: nextStatus,
        milestone: nextFlag,
        message: `${eventType} — Discrepancy waived by ${actor.name}.`,
      };
    }

    if (code === 'REJECT') {
      const nextFlag = 'Presentation refused — returned to bank';
      await this.data.prisma.instrument.update({
        where: { id: inst.id },
        data: { milestone: nextFlag },
      });
      await this.data.logEvent(
        actor,
        eventType,
        'instrument',
        inst.id.toString(),
        { status: inst.status, milestone: inst.milestone },
        { summary: `${eventType} REJECT presentation by ${actor.name} — ${noteText}`, milestone: nextFlag, option_code: code },
        inst.id,
      );
      return { status: inst.status, milestone: nextFlag, message: `${eventType} — Presentation refused.` };
    }

    if (['EXTEND_6M', 'EXTEND_LC', 'EXTEND_SHIPMENT'].includes(code)) {
      const nextFlag = 'Extension request sent to bank';
      await this.data.prisma.instrument.update({
        where: { id: inst.id },
        data: { milestone: nextFlag },
      });
      await this.data.logEvent(
        actor,
        eventType,
        'instrument',
        inst.id.toString(),
        { status: inst.status, milestone: inst.milestone },
        { summary: `${eventType} ${code.replace(/_/g, ' ')} by ${actor.name} — ${noteText}`, milestone: nextFlag, option_code: code },
        inst.id,
      );
      return { status: inst.status, milestone: nextFlag, message: `${eventType} — Extension request drafted.` };
    }

    await this.data.logEvent(
      actor,
      eventType,
      'instrument',
      inst.id.toString(),
      null,
      { summary: `${eventType} ${code.replace(/_/g, ' ')} by ${actor.name} — ${noteText}`, reason: noteText, option_code: code },
      inst.id,
    );
    return { status: inst.status, milestone: inst.milestone, message: `${eventType} — ${code.replace(/_/g, ' ')}` };
  }

  /** Proof-gated closure: ONLY closes when required docs are MATCHED (never blind close). */
  @Post('instruments/:id/confirm-close')
  async confirmCloseWithProof(
    @Param('id') id: string,
    @Body() body: { note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const isNum = /^\d+$/.test(id);
    const inst = await this.data.prisma.instrument.findFirst({
      where: isNum ? { OR: [{ id: BigInt(id) }, { dealNo: id }] } : { dealNo: id },
      include: { documents: true, closureChecks: true },
    });
    if (!inst) throw new NotFoundException('Instrument not found');

    const docs = inst.documents || [];
    const matchedTypes = new Set(
      docs
        .filter((d) => ['MATCHED', 'VERIFIED'].includes(String(d.state || '').toUpperCase()))
        .map((d) => String(d.docType || '').toUpperCase()),
    );
    const isBg = String(inst.kind || '').toUpperCase().includes('BG') || String(inst.kind || '').toUpperCase() === 'SBLC';
    // An LC that lapses unused (no drawings) closes on the bank's cancellation advice alone.
    // A drawn LC closes on the Bill of Entry and the margin release advice.
    const isLcLapse = !isBg && String(inst.milestone || '').toLowerCase().includes('cancellation');
    const requiredForClose = isBg
      ? ['RELEASE_LETTER', 'CANCELLATION_ADVICE']
      : isLcLapse
        ? ['CANCELLATION_ADVICE']
        : ['BOE', 'FD_RELEASE_ADVICE'];
    const missing = requiredForClose.filter((dt) => {
      if (dt === 'RELEASE_LETTER') return !(matchedTypes.has('RELEASE_LETTER') || matchedTypes.has('COMPLETION_CERT') || matchedTypes.has('ORIGINAL_BG_RETURNED'));
      if (dt === 'CANCELLATION_ADVICE') return !matchedTypes.has('CANCELLATION_ADVICE');
      return !matchedTypes.has(dt);
    });

    if (missing.length > 0) {
      throw new BadRequestException({
        code: 'PROOF_REQUIRED',
        rule: 'R11',
        reason: `Cannot close without MATCHED proof document(s): ${missing.join(', ')}`,
      });
    }

    // Tick ONLY the proof-backed checks whose doc is actually MATCHED
    const doneById = user.id && /^\d+$/.test(String(user.id)) ? BigInt(user.id) : null;
    if (isLcLapse) {
      // LC lapse closes on cancellation advice alone: NEVER tick Shipping docs or Discrepancy!
      const checks = await this.data.prisma.closureCheck.findMany({ where: { instrumentId: inst.id } });
      const lapseIds = checks
        .filter((c) => {
          const lbl = String(c.itemLabel || '').toLowerCase();
          return lbl.includes('unused') || lbl.includes('cancel');
        })
        .map((c) => c.id);
      if (lapseIds.length > 0) {
        await this.data.prisma.closureCheck.updateMany({
          where: { id: { in: lapseIds } },
          data: { done: true, doneBy: doneById, doneAt: new Date() },
        });
      }
    } else {
      const proofCheckCodes = isBg ? ['BG_1', 'BG_2', 'BG_3'] : ['LC_1', 'LC_2', 'LC_5'];
      await this.data.prisma.closureCheck.updateMany({
        where: { instrumentId: inst.id, itemCode: { in: proofCheckCodes } },
        data: { done: true, doneBy: doneById, doneAt: new Date() },
      });
    }

    const asOfStr = await this.data.getAsOfDate();
    const amtInr = Number(inst.amountInr || inst.amount || 0);
    const cRate = Number(inst.commissionRate || 0);
    const cFrac = cRate > 0 && cRate < 1 ? cRate : cRate / 100;
    const yearlyCommAvoided = Math.round(amtInr * cFrac);
    const noteText = String(body?.note || '').trim() || 'Closed after proof documents matched';

    await this.data.prisma.instrument.update({
      where: { id: inst.id },
      data: {
        status: 'CLOSED',
        milestone: 'Closed — proof verified',
        releaseDate: new Date(asOfStr),
        cancellationDate: new Date(asOfStr),
      },
    });
    // Free ONLY the limit at close! Margin FD is added ONLY when the bank statement credit matches.
    await this.data.prisma.moneyReleased.upsert({
      where: { instrumentId: inst.id },
      update: { closedOn: new Date(asOfStr), limitFreedInr: amtInr, yearlyCommissionAvoided: yearlyCommAvoided },
      create: { instrumentId: inst.id, closedOn: new Date(asOfStr), limitFreedInr: amtInr, marginReleasedInr: 0, yearlyCommissionAvoided: yearlyCommAvoided },
    });
    await this.data.prisma.blocker.updateMany({
      where: { dealNo: inst.dealNo, status: 'OPEN' },
      data: { status: 'RESOLVED', resolvedBy: user.email, resolvedAt: new Date(), resolvedNote: `Closed with MATCHED proof: ${noteText}` },
    });
    await this.data.logEvent(
      user,
      'CLOSED',
      'instrument',
      inst.id.toString(),
      { status: inst.status },
      {
        summary: `Closed with MATCHED proof (${Array.from(matchedTypes).join(', ')}) — freed ₹${(amtInr / 1e7).toFixed(2)} cr limit. Margin FD waits for bank statement credit.`,
        status: 'CLOSED',
        matched_docs: Array.from(matchedTypes),
        note: noteText,
      },
      inst.id,
    );

    return {
      ok: true,
      status: 'CLOSED',
      limit_freed_inr: amtInr,
      margin_released_inr: 0,
      yearly_commission_avoided: yearlyCommAvoided,
      matched_docs: Array.from(matchedTypes),
      message: `Closed with verified proof — freed ₹${(amtInr / 1e7).toFixed(2)} cr limit`,
    };
  }

  /** Deploy 2 §C + §B5: Execute a card decision respecting approval_policy (OFF / ABOVE_AMOUNT / ALWAYS). */
  @Post('instruments/:id/decide')
  async decideCardOption(
    @Param('id') id: string,
    @Body() body: { option_code: string; reason?: string; note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const isNum = /^\d+$/.test(id);
    const inst = await this.data.prisma.instrument.findFirst({
      where: isNum ? { OR: [{ id: BigInt(id) }, { dealNo: id }] } : { dealNo: id },
      include: { bank: true, counterparty: true },
    });
    if (!inst) throw new NotFoundException('Instrument not found');

    const settings = await this.data.getSettingsMap();
    const policy = String(settings.approval_policy || 'ABOVE_AMOUNT').toUpperCase();
    const doaBandInr = Number(settings.approval_doa_inr ?? 25000000); // ₹2.5 cr default band
    const approverName = String(settings.approver_name || 'Vikram Mehta');
    const amtInr = Number(inst.amountInr || inst.amount || 0);
    const optCode = String(body?.option_code || '').toUpperCase();
    const noteText = String(body?.reason || body?.note || '').trim() || `Decision: ${optCode}`;

    const needsApproval = policy === 'ALWAYS' || (policy === 'ABOVE_AMOUNT' && amtInr > doaBandInr);
    if (needsApproval) {
      const token = `apr-${inst.id}-${Date.now()}`;
      const proposal = await this.data.prisma.agentProposal.create({
        data: {
          agent: optCode || 'DECISION',
          instrumentId: inst.id,
          proposalType: optCode || 'DECISION',
          payload: {
            token,
            deal_no: inst.dealNo,
            bank_ref_no: inst.bankRefNo,
            option_code: optCode,
            amount_inr: amtInr,
            summary: `${inst.bankRefNo || inst.dealNo}: ${optCode.replace(/_/g, ' ')} — ${noteText}`,
            approver_name: approverName,
            created_by: user.email,
          },
          confidence: 1.0,
          status: 'PENDING',
        },
      });
      await this.data.logEvent(
        user,
        'APPROVAL_REQUESTED',
        'instrument',
        inst.id.toString(),
        { status: inst.status },
        { summary: `Waiting for ${approverName} — ${optCode.replace(/_/g, ' ')} (${noteText})`, token, proposal_id: String(proposal.id), approver: approverName },
        inst.id,
      );
      return {
        ok: true,
        mode: 'WAITING_APPROVAL',
        approver: approverName,
        approval_token: token,
        proposal_id: String(proposal.id),
        policy,
        doa_band_inr: doaBandInr,
        amount_inr: amtInr,
        message: `Waiting for ${approverName}`,
      };
    }

    // OFF or within DoA band -> SELF_CONFIRMED (proof-gated: NEVER auto-closes!)
    const asOfStr = await this.data.getAsOfDate();
    const res = await this.executeOption(inst, optCode, user, noteText, asOfStr, 'SELF_CONFIRMED');
    return {
      ok: true,
      mode: 'SELF_CONFIRMED',
      status: res.status,
      milestone: res.milestone,
      policy,
      message: res.message,
    };
  }

  /** Deploy 2 §B5: Approver link / side panel detail endpoint (no login required in demo). */
  @Get('approvals/:token')
  async getApprovalByToken(@Param('token') token: string) {
    const proposals = await this.data.prisma.agentProposal.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
    const match = proposals.find((p) => String((p.payload as any)?.token || '') === token || String(p.id) === token);
    if (!match) throw new NotFoundException('Approval request not found');
    const pl = (match.payload || {}) as Record<string, unknown>;
    return serializeJson({
      id: String(match.id),
      token: String(pl.token || match.id),
      status: match.status,
      instrument_id: match.instrumentId ? Number(match.instrumentId) : null,
      deal_no: pl.deal_no || null,
      bank_ref_no: pl.bank_ref_no || null,
      option_code: pl.option_code || match.proposalType,
      amount_inr: Number(pl.amount_inr || 0),
      summary: String(pl.summary || ''),
      approver_name: String(pl.approver_name || 'Vikram Mehta'),
      created_by: String(pl.created_by || 'Treasury'),
      review_note: match.reviewNote || null,
      created_at: match.createdAt.toISOString(),
    });
  }

  /** Deploy 2 §C: Approver decides Approve / Return with note; APPROVE executes the option, RETURN keeps note on card. */
  @Post('approvals/:token/decide')
  async decideApprovalByToken(
    @Param('token') token: string,
    @Body() body: { decision: 'APPROVE' | 'RETURN'; note?: string },
  ) {
    const proposals = await this.data.prisma.agentProposal.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
    const match = proposals.find((p) => String((p.payload as any)?.token || '') === token || String(p.id) === token);
    if (!match) throw new NotFoundException('Approval request not found');
    const pl = (match.payload || {}) as Record<string, unknown>;
    const approverName = String(pl.approver_name || 'Vikram Mehta');
    const optCode = String(pl.option_code || match.proposalType || '').toUpperCase();
    const isApprove = String(body?.decision || '').toUpperCase() === 'APPROVE';
    const noteText = String(body?.note || '').trim() || (isApprove ? 'Approved' : 'Returned for clarification');

    await this.data.prisma.agentProposal.update({
      where: { id: match.id },
      data: {
        status: isApprove ? 'APPROVED' : 'RETURNED',
        reviewNote: noteText,
        reviewedAt: new Date(),
      },
    });

    const aprActor = { id: 'approver-1', email: approverName, name: approverName, role: 'APPROVER', profit_centers: [] };
    if (isApprove && match.instrumentId) {
      const inst = await this.data.prisma.instrument.findUnique({ where: { id: match.instrumentId } });
      if (inst) {
        const asOfStr = await this.data.getAsOfDate();
        const execRes = await this.executeOption(inst, optCode, aprActor, noteText, asOfStr, 'APPROVED_BY');
        return {
          ok: true,
          status: 'APPROVED',
          event_type: 'APPROVED_BY',
          approver: approverName,
          note: noteText,
          instrument_status: execRes.status,
          milestone: execRes.milestone,
          message: execRes.message,
        };
      }
    }

    if (!isApprove && match.instrumentId) {
      const returnFlag = `Returned by ${approverName}: ${noteText}`;
      await this.data.prisma.instrument.update({
        where: { id: match.instrumentId },
        data: { milestone: returnFlag },
      });
    }

    const evType = isApprove ? 'APPROVED_BY' : 'RETURNED_BY';
    await this.data.logEvent(
      aprActor as any,
      evType,
      'instrument',
      match.instrumentId ? match.instrumentId.toString() : String(pl.deal_no || match.id),
      { approval_status: 'PENDING' },
      { summary: `${evType} ${approverName} — ${noteText}`, approver: approverName, note: noteText, option_code: optCode },
      match.instrumentId || undefined,
    );
    return {
      ok: true,
      status: isApprove ? 'APPROVED' : 'RETURNED',
      event_type: evType,
      approver: approverName,
      note: noteText,
    };
  }
}
