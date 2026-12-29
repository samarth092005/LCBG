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

@ApiTags('Instruments')
@Controller()
export class InstrumentsController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
    private readonly ai: AiService,
    private readonly auth: AuthService,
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
        user.role === 'BUSINESS' &&
        user.profit_centers.length > 0 &&
        inst.profit_center &&
        !user.profit_centers.includes(inst.profit_center)
      ) {
        throw new ForbiddenException('Instrument outside your profit centre scope');
      }
      return {
        ...inst,
        alerts: (snap.alerts || []).filter((a: any) => a.deal_no === inst.deal_no),
        breaks: (snap.recon_breaks || []).filter((b: any) => b.deal_no === inst.deal_no),
        history: (snap.event_log || []).filter((e: any) => e.entity_id === String(inst.id)),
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
    if (user.role === 'BUSINESS' && user.profit_centers.length > 0 && inst.profitCenter && !user.profit_centers.includes(inst.profitCenter)) {
      throw new ForbiddenException('Instrument outside your profit centre scope');
    }
    const history = await this.data.prisma.eventLog.findMany({
      where: { OR: [{ instrumentId: inst.id }, { entity: 'instrument', entityId: inst.id.toString() }] },
      orderBy: { occurredAt: 'desc' },
    });
    return serializeJson({
      ...this.data.mapInstrument(inst),
      versions: inst.versions,
      closure_checks: inst.closureChecks,
      alerts: inst.alerts,
      breaks: inst.breaks,
      validations: inst.validations,
      history,
    });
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
    if (!FINANCE_ROLES.has(user.role)) {
      throw new ForbiddenException('FI postings and reference keys are restricted to FINANCE and TREASURY_HEAD');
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
      const history = (this.data.getSnapshot().event_log || []).filter((e: any) => e.entity_id === id);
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
    if (this.data.useSnapshot) {
      const inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id);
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
    @Body() body: { done: boolean },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const inst = (this.data.getSnapshot().instruments || []).find((i: any) => String(i.id) === id);
      if (!inst) throw new NotFoundException('Instrument not found');
      const cc = (inst.closure_checks || []).find((c: any) => c.item_code === code);
      if (!cc) throw new NotFoundException(`Closure check ${code} not found`);
      if (
        body.done &&
        !cc.auto &&
        String(cc.item_label || '').toLowerCase().includes('no documents pending') &&
        (inst.docs || []).length < 3 &&
        inst.status !== 'CLOSED'
      ) {
        throw new ConflictException('Cannot mark No documents pending done while required LC documents are still missing.');
      }
      cc.done = Boolean(body.done);
      inst.closure_items_done = (inst.closure_checks || []).filter((c: any) => c.done).length;
      await this.data.logEvent(user, 'CLOSURE_CHECK_UPDATED', 'closure_check', `${id}:${code}`, null, { done: body.done });
      return cc;
    }
    const updated = await this.data.prisma.closureCheck.update({
      where: { instrumentId_itemCode: { instrumentId: BigInt(id), itemCode: code } },
      data: { done: Boolean(body.done), doneBy: user.id ? BigInt(user.id) : null, doneAt: new Date() },
    });
    await this.data.logEvent(user, 'CLOSURE_CHECK_UPDATED', 'closure_check', `${id}:${code}`, null, { done: body.done }, BigInt(id));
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
    const row = await this.data.prisma.custodyLog.create({
      data: {
        instrumentId: BigInt(id),
        holder: body.holder,
        since: body.since ? new Date(body.since) : new Date(),
        note: body.note || null,
        recordedBy: user.id ? BigInt(user.id) : null,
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
    if (user.role !== 'TREASURY_HEAD') {
      throw new ForbiddenException('Only TREASURY_HEAD can override a party check (Spec §4).');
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
      return runPythonJson(
        'import json, sys; from datetime import date; from lcbg_engine.deal_state import build_deal_state; p=json.loads(sys.stdin.read()); print(json.dumps(build_deal_state(p["inst"], as_of=date.fromisoformat(p["as_of"]), default_source="SAP")))',
        {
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
        },
      );
    }
    const snap = this.data.getSnapshot();
    const inst = (snap.instruments || []).find((i: any) => String(i.id) === String(id) || i.deal_no === id);
    if (!inst) throw new NotFoundException('Instrument not found');
    const blockers = (snap.blockers || []).filter((b: any) => b.deal_no === inst.deal_no && b.status !== 'RESOLVED');
    return runPythonJson(
      'import json, sys; from datetime import date; from lcbg_engine.deal_state import build_deal_state; p=json.loads(sys.stdin.read()); print(json.dumps(build_deal_state(p["inst"], as_of=date.fromisoformat(p["as_of"]), blockers=p["blockers"], default_source="SIMULATED")))',
      { inst, as_of: asOf, blockers },
    );
  }

  @Post('instruments/:id/rederive')
  async rederiveInstrument(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const asOf = await this.data.getAsOfDate();
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const inst = (snap.instruments || []).find((i: any) => String(i.id) === String(id) || i.deal_no === id);
      if (!inst) throw new NotFoundException('Instrument not found');
      const docs: string[] = inst.docs || [];
      const derivedBlockers: any[] = [];
      if (inst.kind === 'RECEIVED_BG' && !docs.includes('BANK_VERIFICATION')) {
        derivedBlockers.push({
          id: `${inst.deal_no}:DB-02`,
          deal_no: inst.deal_no,
          step: 'S3',
          rule_id: 'DB-02',
          why: 'Received BG has not been verified with the issuing bank.',
          whose_move: 'BANK',
          reason_code: 'VERIFY_PENDING',
          severity: 'CRITICAL',
          fix_types: ['CHASE', 'UPLOAD'],
          status: 'OPEN',
        });
      }
      if (inst.status === 'PAYMENT_DUE' && !docs.includes('ACCEPTANCE_ADVICE')) {
        derivedBlockers.push({
          id: `${inst.deal_no}:DOC-ACCEPT`,
          deal_no: inst.deal_no,
          step: 'S4',
          rule_id: 'DOC-CHECK',
          why: 'Payment due in SAP, but bank acceptance advice proof is not uploaded.',
          whose_move: 'BANK',
          reason_code: 'MISSING_PROOF',
          severity: 'HIGH',
          fix_types: ['UPLOAD', 'CHASE'],
          status: 'OPEN',
        });
      }
      if (inst.status === 'OVERDUE_FOR_CLOSURE' && !docs.includes('CANCELLATION_ADVICE')) {
        derivedBlockers.push({
          id: `${inst.deal_no}:CLOSE-BG`,
          deal_no: inst.deal_no,
          step: 'S6',
          rule_id: 'R11',
          why: 'Claim period passed, but bank cancellation advice is missing.',
          whose_move: 'BANK',
          reason_code: 'CANCEL_ADVICE_PENDING',
          severity: 'HIGH',
          fix_types: ['CHASE', 'UPLOAD'],
          status: 'OPEN',
        });
      }
      snap.blockers = (snap.blockers || []).filter((b: any) => b.deal_no !== inst.deal_no);
      snap.blockers.push(...derivedBlockers);
      inst.last_rederived_at = new Date().toISOString();
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'DEAL_REDERIVED', 'instrument', String(inst.id), null, { as_of: asOf, blockers: derivedBlockers.length });
      return { ok: true, deal_no: inst.deal_no, as_of: asOf, blockers: derivedBlockers };
    }
    return { ok: true, deal_no: id, as_of: asOf, blockers: [] };
  }

  @Post('requests/precheck')
  async precheckRequest(
    @Body() body: { kind: 'IMPORT_LC' | 'ISSUED_BG' | 'RECEIVED_BG'; bank: string; amount_inr: number; end_date?: string; claim_expiry_date?: string; counterparty?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const issues: string[] = [];
    if (!body?.bank) issues.push('Issuing bank is required.');
    if (!body?.counterparty) issues.push('Exact legal counterparty name is required (R02).');
    if (!body?.amount_inr || body.amount_inr <= 0) issues.push('Amount must be > 0.');
    if (body?.kind === 'ISSUED_BG' && !body?.claim_expiry_date) issues.push('BG claim expiry date is required (DB-01).');
    if (body?.end_date && body?.claim_expiry_date && body.claim_expiry_date < body.end_date) {
      issues.push('BG claim expiry date must be on or after validity date (DB-01).');
    }
    return {
      ok: issues.length === 0,
      sap_write: false,
      kind: body?.kind,
      issues,
      sap_instructions: [
        '1. Open SAP GUI transaction FTR_CREATE (Company Code 1000).',
        body?.kind === 'ISSUED_BG' ? '2. Select Product Type 86A (BG), Transaction Type 100 (Issue).' : '2. Select Product Type 311 (LC), Transaction Type 100 (Issue).',
        '3. Enter bank, exact legal counterparty, nominal amount, dates, and Profit Center.',
        '4. Submit to Checker via FTR_EDIT after DoA approval is attached.',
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
    if (!this.data.useSnapshot) {
      const dbInst = await this.data.prisma.instrument.findUnique({ where: { id: BigInt(id) } });
      if (!dbInst) throw new NotFoundException('Instrument not found');
      await this.data.logEvent(user, body.step === 'OWNER_CONFIRM' ? 'UC1_OWNER_CONFIRMED' : 'UC1_TREASURY_CLOSED', 'instrument', id, null, { note: body.note || '', step: body.step }, dbInst.id);
      if (body.step === 'TREASURY_CLOSE') {
        await this.data.prisma.instrument.update({ where: { id: dbInst.id }, data: { status: 'CLOSED' } });
      }
      return { ok: true, step: body.step, persisted: 'postgres' };
    }
    const snap = this.data.getSnapshot();
    const inst = (snap.instruments || []).find((i: any) => String(i.id) === String(id) || i.deal_no === id);
    if (!inst) throw new NotFoundException('Instrument not found');

    inst.uc1_workflow = inst.uc1_workflow || {};
    if (body.step === 'OWNER_CONFIRM') {
      inst.uc1_workflow.owner_confirmed_by = user.email;
      inst.uc1_workflow.owner_confirmed_at = new Date().toISOString();
      inst.uc1_workflow.owner_note = body.note || 'Underlying contract completed, no pending obligation.';
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'UC1_OWNER_CONFIRMED', 'instrument', String(inst.id), null, inst.uc1_workflow);
      return { ok: true, step: 'OWNER_CONFIRM', uc1_workflow: inst.uc1_workflow };
    }

    if (!inst.uc1_workflow.owner_confirmed_by) {
      throw new ConflictException('Contract Owner confirmation is required before Treasury closure approval.');
    }
    this.auth.assertMakerNotChecker(inst.uc1_workflow.owner_confirmed_by, user.email, 'UC1 closure approval');
    const docs: string[] = inst.docs || [];
    if (!docs.includes('CANCELLATION_ADVICE') && !inst.indemnity_approved) {
      throw new ConflictException('R11 violation: Bank cancellation advice (or approved indemnity) is required before closing.');
    }
    inst.uc1_workflow.treasury_approved_by = user.email;
    inst.uc1_workflow.treasury_approved_at = new Date().toISOString();
    inst.uc1_workflow.treasury_note = body.note || 'Approved for closure after bank cancellation verification.';
    inst.status = 'CLOSED';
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
    if (!this.data.useSnapshot) {
      const dbInst = await this.data.prisma.instrument.findUnique({ where: { id: BigInt(id) } });
      if (!dbInst) throw new NotFoundException('Instrument not found');
      const status = body.confirmation_status || 'PENDING';
      if (status === 'CONFIRMED' && (!(body.sfms_ref || '').trim() || !(body.ifsc_code || '').trim())) {
        throw new ConflictException('SFMS reference and IFSC code are required before marking a received BG as CONFIRMED.');
      }
      await this.data.logEvent(user, 'UC3_BANK_VERIFICATION', 'instrument', id, null, { sfms_ref: body.sfms_ref, ifsc_code: body.ifsc_code, status }, dbInst.id);
      return { ok: true, confirmation_status: status === 'PENDING' ? 'SUBMITTED' : status, advance_blocked: status !== 'CONFIRMED', persisted: 'postgres' };
    }
    const snap = this.data.getSnapshot();
    const inst = (snap.instruments || []).find((i: any) => String(i.id) === String(id) || i.deal_no === id);
    if (!inst) throw new NotFoundException('Instrument not found');

    const status = body.confirmation_status || 'PENDING';
    inst.docs = inst.docs || [];
    const prevStatus = inst.bank_verification?.confirmation_status || '';
    const prevMaker = inst.bank_verification?.submitted_by || '';

    if (status === 'CONFIRMED') {
      if (prevStatus !== 'SUBMITTED' || !prevMaker) {
        throw new ConflictException('Two-step gate: a user must first submit bank verification (PENDING/SUBMITTED) before another user can mark it CONFIRMED.');
      }
      this.auth.assertMakerNotChecker(prevMaker, user.email, 'UC3 bank verification confirmation');
      if (!(body.sfms_ref || '').trim()) {
        throw new ConflictException('SFMS reference is required before marking a received BG as CONFIRMED.');
      }
      if (!(body.ifsc_code || '').trim()) {
        throw new ConflictException('Issuing bank IFSC code is required before marking a received BG as CONFIRMED.');
      }
      if (!inst.docs.includes('BANK_VERIFICATION') && !inst.docs.includes('BANK_CONFIRMATION')) {
        throw new ConflictException('Upload the bank confirmation advice (BANK_CONFIRMATION) before marking this BG as CONFIRMED.');
      }
    }

    const nextStatus = status === 'PENDING' ? 'SUBMITTED' : status;
    inst.bank_verification = {
      sfms_ref: (body.sfms_ref || '').trim(),
      ifsc_code: (body.ifsc_code || '').trim().toUpperCase(),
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
      event_type: 'ISSUED' | 'AMENDED' | 'CHARGES' | 'PAYMENT' | 'CANCELLATION';
      doc_ref?: string;
      event_date?: string;
      amount_inr?: number;
      note?: string;
    },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const allowed = new Set(['ISSUED', 'AMENDED', 'CHARGES', 'PAYMENT', 'CANCELLATION']);
    if (!allowed.has(body?.event_type)) {
      throw new BadRequestException('Invalid event_type. Expected ISSUED|AMENDED|CHARGES|PAYMENT|CANCELLATION.');
    }
    if (!body?.doc_ref?.trim()) {
      throw new ConflictException('Document reference is required to record a bank event.');
    }
    const payload = {
      event_type: body.event_type,
      doc_ref: body.doc_ref.trim(),
      event_date: body.event_date || new Date().toISOString().slice(0, 10),
      amount_inr: body.amount_inr ?? null,
      note: (body.note || '').trim(),
      recorded_by: user.email,
      recorded_at: new Date().toISOString(),
    };
    const docByEvent: Record<string, string> = {
      ISSUED: 'ISSUE_ADVICE',
      AMENDED: 'AMENDMENT_ADVICE',
      CHARGES: 'CHARGES_ADVICE',
      PAYMENT: 'PAYMENT_ADVICE',
      CANCELLATION: 'CANCELLATION_ADVICE',
    };
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const inst = (snap.instruments || []).find((i: any) => String(i.id) === id || i.deal_no === id || i.bank_ref_no === id);
      if (!inst) throw new NotFoundException('Instrument not found');
      inst.bank_events = [payload, ...(inst.bank_events || [])];
      inst.docs = Array.isArray(inst.docs) ? inst.docs : [];
      const docType = docByEvent[body.event_type];
      if (docType && !inst.docs.includes(docType)) inst.docs.push(docType);
      if (body.event_type === 'ISSUED' && (inst.status === 'REQUESTED' || inst.status === 'IN_APPROVAL')) {
        inst.status = 'ACTIVE';
        if (!inst.bank_ref_no) inst.bank_ref_no = payload.doc_ref;
      }
      if (body.event_type === 'CANCELLATION') {
        inst.status = 'READY_TO_CLOSE';
      }
      this.data.persistSnapshot();
      await this.data.logEvent(user, `BANK_EVENT_${body.event_type}`, 'instrument', String(inst.id), null, payload);
      return { ok: true, status: inst.status, event: payload };
    }
    await this.data.logEvent(user, `BANK_EVENT_${body.event_type}`, 'instrument', id, null, payload);
    return { ok: true, id, event: payload };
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
        links: body.po_ref ? [body.po_ref] : [],
        created_by: user.email,
        note: body.note || '',
      };
      snap.instruments = [inst, ...(snap.instruments || [])];
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'DRAFT_REQUEST_CREATED', 'instrument', String(newId), null, inst);
      return { ok: true, deal: inst };
    }
    await this.data.logEvent(user, 'DRAFT_REQUEST_CREATED', 'request', dealNo, null, body);
    return { ok: true, deal_no: dealNo };
  }
}
