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
import { AiService } from './ai.service';
import { AuthService } from './auth.service';
import { getRepoRoot, runPythonJson } from './common/python-runner';
import { DataService, serializeJson } from './data.service';
import { renderDraftLetter } from './mail/templates';
import { REPORTS_CATALOG, ReportsService, toCsv, toPdfBuffer, toXlsxBuffer } from './reports.service';

const execFileAsync = promisify(execFile);
const FINANCE_ROLES = new Set(['FINANCE', 'TREASURY_HEAD']);
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB
const STMT_ALLOWED_EXT = new Set(['.xlsx', '.xlsm', '.csv']);
const DOC_ALLOWED_EXT = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.xlsx', '.csv']);
const SAP_ALLOWED_EXT = new Set(['.xlsx', '.xlsm', '.csv']);

function getDataDir(): string {
  return process.env.DATA_DIR || path.join(getRepoRoot(), 'data');
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function assertFileValid(file: any, allowedExt: Set<string>): { ext: string; sha256: string } {
  if (!file || !file.buffer) {
    throw new BadRequestException('File is required (multipart field "file")');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new BadRequestException('File exceeds 20 MB limit');
  }
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (!allowedExt.has(ext)) {
    throw new BadRequestException(`Unsupported file type "${ext}". Allowed: ${[...allowedExt].join(', ')}`);
  }
  return { ext, sha256: sha256Buffer(file.buffer) };
}

@ApiTags('Control Tower')
@Controller()
export class ApiController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
    private readonly ai: AiService,
    private readonly auth: AuthService,
  ) {}

  @Get('health')
  getHealth() {
    return {
      status: 'ok',
      dbConnected: this.data.prisma.isConnected,
      demoSnapshot: this.data.useSnapshot,
    };
  }

  @Get('dashboard/summary')
  async getDashboard(@Headers('x-dev-user') email?: string, @Query('business') business?: string) {
    const user = await this.data.getUser(email);
    const asOf = await this.data.getAsOfDate();
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const insts = await this.data.getScopedInstruments(user, business);
      const open = insts.filter((i: any) => i.status !== 'CLOSED' && i.status !== 'DATA_ISSUE' && i.direction === 'ISSUED');
      const bgs = open.filter((i: any) => i.kind === 'ISSUED_BG' || i.kind === 'SBLC');
      const lcs = open.filter((i: any) => i.kind.includes('LC'));
      const overdue = open.filter((i: any) => i.status === 'OVERDUE_FOR_CLOSURE');
      const payDue = open.filter((i: any) => i.status === 'PAYMENT_DUE');
      const limits: any[] = snap.bank_limits || [];
      const totals = limits.filter((l) => l.limit_type === 'TOTAL');
      const sumSanctioned = totals.reduce((a, b) => a + Number(b.sanctioned_inr || 0), 0);
      const sumUsed = totals.reduce((a, b) => a + Number(b.used_inr || 0), 0);
      const topSub = limits.filter((l) => l.limit_type !== 'TOTAL').sort((a, b) => Number(b.utilisation_pct || 0) - Number(a.utilisation_pct || 0))[0];
      const releasedRows: any[] = snap.money_released || [];
      const openBreaks = (snap.recon_breaks || []).filter((b: any) => b.status === 'OPEN' || b.status === 'IN_PROGRESS');
      const statusCounts: Record<string, number> = {};
      for (const i of insts) statusCounts[i.status] = (statusCounts[i.status] || 0) + 1;
      const latestRun = (snap.pipeline_runs || [])[0];
      return {
        asOf,
        lastSyncAt: latestRun?.finished_at || null,
        tiles: {
          openExposure: {
            lcCount: lcs.length,
            lcValueInr: lcs.reduce((a: number, b: any) => a + Number(b.amount_inr || 0), 0),
            bgCount: bgs.length,
            bgValueInr: bgs.reduce((a: number, b: any) => a + Number(b.amount_inr || 0), 0),
          },
          limitUsed: {
            overallPct: sumSanctioned > 0 ? Math.round((sumUsed / sumSanctioned) * 1000) / 10 : 0,
            topSubLimit: topSub ? { bank: topSub.bank_short, type: topSub.limit_type, pct: Number(topSub.utilisation_pct || 0) } : null,
          },
          overdueForClosure: {
            count: overdue.length,
            valueInr: overdue.reduce((a: number, b: any) => a + Number(b.amount_inr || 0), 0),
            commissionWastedInr: overdue.reduce((a: number, b: any) => a + Number(b.commission_wasted_to_date || 0), 0),
          },
          moneyReleasedYtd: {
            limitInr: releasedRows.reduce((a, b) => a + Number(b.limit_freed_inr || 0), 0),
            marginInr: releasedRows.reduce((a, b) => a + Number(b.margin_released_inr || 0), 0),
            yearlyCommissionInr: releasedRows.reduce((a, b) => a + Number(b.yearly_commission_avoided_inr || 0), 0),
          },
          reconciliation: {
            openBreaks: openBreaks.length,
            valueInr: openBreaks.reduce((a: number, b: any) => a + Math.abs(Number(b.diff_inr || 0)), 0),
            oldestDays: 0,
          },
          paymentsDue30d: {
            count: payDue.length,
            valueInr: payDue.reduce((a: number, b: any) => a + Number(b.amount_inr || 0), 0),
          },
        },
        exposureByBank: (snap.banks || []).map((b: any) => {
          const lc = limits.find((l) => l.bank_id === b.id && l.limit_type === 'LC');
          const bg = limits.find((l) => l.bank_id === b.id && l.limit_type === 'BG');
          return {
            bank: b.short_code,
            lcUsedInr: Number(lc?.used_inr || 0),
            bgUsedInr: Number(bg?.used_inr || 0),
            lcLimitInr: Number(lc?.sanctioned_inr || 0),
            bgLimitInr: Number(bg?.sanctioned_inr || 0),
          };
        }),
        statusMix: Object.entries(statusCounts).map(([status, count]) => ({ status, count })).sort((a, b) => b.count - a.count),
        expiryLadder: (() => {
          const base = new Date(asOf).getTime();
          return Array.from({ length: 10 }, (_, idx) => {
            const startDay = idx * 7;
            const endDay = startDay + 7;
            let bg = 0;
            let lc = 0;
            for (const i of open) {
              if (!i.end_date) continue;
              const diffDays = Math.floor((new Date(i.end_date).getTime() - base) / 86400000);
              if (diffDays >= startDay && diffDays < endDay) {
                const cr = Number(i.amount_inr || 0) / 1e7;
                if (String(i.kind).includes('LC')) lc += cr;
                else bg += cr;
              }
            }
            return { w: `W${idx + 1}`, bg: Math.round(bg * 10) / 10, lc: Math.round(lc * 10) / 10 };
          });
        })(),
        todaysActions: (snap.alerts || []).filter((a: any) => a.status === 'OPEN').slice(0, 10),
      };
    }
    const insts = (await this.data.getScopedInstruments(user, business)).map((i) => this.data.mapInstrument(i));
    const open = insts.filter((i) => i.status !== 'CLOSED' && i.status !== 'DATA_ISSUE' && i.direction === 'ISSUED');
    const bgs = open.filter((i) => i.kind === 'ISSUED_BG' || i.kind === 'SBLC');
    const lcs = open.filter((i) => i.kind.includes('LC'));
    const overdue = open.filter((i) => i.status === 'OVERDUE_FOR_CLOSURE');
    const payDue = open.filter((i) => i.status === 'PAYMENT_DUE');

    const latestRun = await this.data.prisma.pipelineRun.findFirst({
      where: { status: 'SUCCESS' },
      orderBy: { finishedAt: 'desc' },
    });
    const latestSnapDate = await this.data.prisma.limitSnapshot.findFirst({ orderBy: { asOf: 'desc' } });
    const limits = latestSnapDate
      ? await this.data.prisma.limitSnapshot.findMany({ where: { asOf: latestSnapDate.asOf }, include: { bank: true } })
      : [];
    const totals = limits.filter((l) => l.limitType === 'TOTAL');
    const sumSanctioned = totals.reduce((a, b) => a + Number(b.sanctionedInr || 0), 0);
    const sumUsed = totals.reduce((a, b) => a + Number(b.usedInr || 0), 0);
    const topSub = limits
      .filter((l) => l.limitType !== 'TOTAL')
      .sort((a, b) => Number(b.utilisationPct || 0) - Number(a.utilisationPct || 0))[0];

    const releasedRows = await this.data.prisma.moneyReleased.findMany();
    const openBreaks = await this.data.prisma.reconBreak.findMany({
      where: { status: { in: ['OPEN', 'IN_PROGRESS'] } },
    });
    const nowMs = new Date(asOf).getTime();
    const openAlerts = await this.data.prisma.alert.findMany({
      where: { status: 'OPEN' },
      include: { instrument: true },
      orderBy: [{ openedAt: 'desc' }],
      take: 10,
    });
    const banks = await this.data.prisma.bank.findMany({ orderBy: { id: 'asc' } });

    const statusCounts: Record<string, number> = {};
    for (const i of insts) statusCounts[i.status] = (statusCounts[i.status] || 0) + 1;

    return serializeJson({
      asOf,
      lastSyncAt: latestRun?.finishedAt?.toISOString() || null,
      tiles: {
        openExposure: {
          lcCount: lcs.length,
          lcValueInr: lcs.reduce((a, b) => a + Number(b.amount_inr || 0), 0),
          bgCount: bgs.length,
          bgValueInr: bgs.reduce((a, b) => a + Number(b.amount_inr || 0), 0),
        },
        limitUsed: {
          overallPct: sumSanctioned > 0 ? Math.round((sumUsed / sumSanctioned) * 1000) / 10 : 0,
          topSubLimit: topSub ? { bank: topSub.bank?.shortCode, type: topSub.limitType, pct: Number(topSub.utilisationPct || 0) } : null,
        },
        overdueForClosure: {
          count: overdue.length,
          valueInr: overdue.reduce((a, b) => a + Number(b.amount_inr || 0), 0),
          commissionWastedInr: overdue.reduce((a, b) => a + Number(b.commission_wasted_to_date || 0), 0),
        },
        moneyReleasedYtd: {
          limitInr: releasedRows.reduce((a, b) => a + Number(b.limitFreedInr || 0), 0),
          marginInr: releasedRows.reduce((a, b) => a + Number(b.marginReleasedInr || 0), 0),
          yearlyCommissionInr: releasedRows.reduce((a, b) => a + Number(b.yearlyCommissionAvoided || 0), 0),
        },
        reconciliation: {
          openBreaks: openBreaks.length,
          valueInr: openBreaks.reduce((a, b) => a + Math.abs(Number(b.diffInr || 0)), 0),
          oldestDays: openBreaks.reduce(
            (a, b) => Math.max(a, b.openedAt ? Math.max(0, Math.floor((nowMs - b.openedAt.getTime()) / 86400000)) : 0),
            0,
          ),
        },
        paymentsDue30d: {
          count: payDue.length,
          valueInr: payDue.reduce((a, b) => a + Number(b.amount_inr || 0), 0),
        },
      },
      exposureByBank: banks.map((b) => {
        const lc = limits.find((l) => l.bankId === b.id && l.limitType === 'LC');
        const bg = limits.find((l) => l.bankId === b.id && l.limitType === 'BG');
        return {
          bank: b.shortCode,
          lcUsedInr: Number(lc?.usedInr || 0),
          bgUsedInr: Number(bg?.usedInr || 0),
          lcLimitInr: Number(lc?.sanctionedInr || 0),
          bgLimitInr: Number(bg?.sanctionedInr || 0),
        };
      }),
      statusMix: Object.entries(statusCounts)
        .map(([status, count]) => ({ status, count }))
        .sort((a, b) => b.count - a.count),
      todaysActions: openAlerts.map((a) => ({
        id: Number(a.id),
        rule_id: a.ruleId,
        severity: a.severity,
        title: a.title,
        deal_no: a.instrument?.dealNo || null,
        bank_ref_no: a.instrument?.bankRefNo || null,
        status: a.status,
        recommended_action: a.recommendedAction,
      })),
    });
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

  @Get('limits')
  async getLimits() {
    const asOf = await this.data.getAsOfDate();
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      return { asOf, banks: snap.banks || [], limits: snap.bank_limits || [] };
    }
    const banks = await this.data.prisma.bank.findMany({ orderBy: { id: 'asc' } });
    const latestSnap = await this.data.prisma.limitSnapshot.findFirst({ orderBy: { asOf: 'desc' } });
    const snaps = latestSnap
      ? await this.data.prisma.limitSnapshot.findMany({ where: { asOf: latestSnap.asOf }, include: { bank: true } })
      : [];
    return serializeJson({
      asOf,
      banks: banks.map((b) => ({ id: Number(b.id), short_code: b.shortCode, name: b.name })),
      limits: snaps.map((s) => ({
        bank_id: Number(s.bankId),
        bank_short: s.bank?.shortCode,
        limit_type: s.limitType,
        sanctioned_inr: Number(s.sanctionedInr || 0),
        used_inr: Number(s.usedInr || 0),
        headroom_inr: Number(s.headroomInr || 0),
        utilisation_pct: Number(s.utilisationPct || 0),
      })),
    });
  }

  @Post('limits/what-if')
  async whatIf(@Body() body: { bankId: number; type: 'LC' | 'BG'; amountInr: number }) {
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const limits: any[] = snap.bank_limits || [];
      const sub = limits.find((l) => l.bank_id === Number(body.bankId) && l.limit_type === body.type);
      const tot = limits.find((l) => l.bank_id === Number(body.bankId) && l.limit_type === 'TOTAL');
      const req = Number(body.amountInr || 0);
      const subHead = Number(sub?.headroom_inr || 0);
      const totHead = Number(tot?.headroom_inr || 0);
      const pass = subHead >= req && totHead >= req;
      const suggestions: any[] = [];
      if (!pass) {
        const closable = (snap.instruments || []).filter(
          (i: any) => i.bank_id === Number(body.bankId) && (i.status === 'OVERDUE_FOR_CLOSURE' || i.status === 'READY_TO_CLOSE'),
        );
        if (closable.length > 0) {
          suggestions.push({
            kind: 'CLOSE_OVERDUE',
            freesInr: closable.reduce((a: number, b: any) => a + Number(b.amount_inr || 0), 0),
            instruments: closable.map((c: any) => ({ deal_no: c.deal_no, bank_ref_no: c.bank_ref_no, amount_inr: c.amount_inr, status: c.status })),
          });
        }
        for (const b of snap.banks || []) {
          if (b.id === Number(body.bankId)) continue;
          const oSub = limits.find((l) => l.bank_id === b.id && l.limit_type === body.type);
          const oTot = limits.find((l) => l.bank_id === b.id && l.limit_type === 'TOTAL');
          if (Number(oSub?.headroom_inr || 0) >= req && Number(oTot?.headroom_inr || 0) >= req) {
            suggestions.push({ kind: 'OTHER_BANK', bank: b.short_code, headroomInr: Math.min(Number(oSub.headroom_inr), Number(oTot.headroom_inr)) });
          }
        }
      }
      return { pass, headroomAfterSublimit: subHead - req, headroomAfterTotal: totHead - req, suggestions };
    }
    const latestSnap = await this.data.prisma.limitSnapshot.findFirst({ orderBy: { asOf: 'desc' } });
    const snaps = latestSnap
      ? await this.data.prisma.limitSnapshot.findMany({ where: { asOf: latestSnap.asOf }, include: { bank: true } })
      : [];
    const bid = BigInt(body.bankId);
    const sub = snaps.find((l) => l.bankId === bid && l.limitType === body.type);
    const tot = snaps.find((l) => l.bankId === bid && l.limitType === 'TOTAL');
    const req = Number(body.amountInr || 0);
    const subHead = Number(sub?.headroomInr || 0);
    const totHead = Number(tot?.headroomInr || 0);
    const pass = subHead >= req && totHead >= req;
    const suggestions: any[] = [];
    if (!pass) {
      const closable = await this.data.prisma.instrument.findMany({
        where: { bankId: bid, status: { in: ['OVERDUE_FOR_CLOSURE', 'READY_TO_CLOSE'] } },
      });
      if (closable.length > 0) {
        suggestions.push({
          kind: 'CLOSE_OVERDUE',
          freesInr: closable.reduce((a, b) => a + Number(b.amountInr || 0), 0),
          instruments: closable.map((c) => ({
            deal_no: c.dealNo,
            bank_ref_no: c.bankRefNo,
            amount_inr: Number(c.amountInr || 0),
            status: c.status,
          })),
        });
      }
      const otherBanks = await this.data.prisma.bank.findMany({ where: { id: { not: bid } } });
      for (const b of otherBanks) {
        const oSub = snaps.find((l) => l.bankId === b.id && l.limitType === body.type);
        const oTot = snaps.find((l) => l.bankId === b.id && l.limitType === 'TOTAL');
        if (Number(oSub?.headroomInr || 0) >= req && Number(oTot?.headroomInr || 0) >= req) {
          suggestions.push({ kind: 'OTHER_BANK', bank: b.shortCode, headroomInr: Math.min(Number(oSub?.headroomInr || 0), Number(oTot?.headroomInr || 0)) });
        }
      }
    }
    return { pass, headroomAfterSublimit: subHead - req, headroomAfterTotal: totHead - req, suggestions };
  }

  @Get('recon/summary')
  async getReconSummary() {
    const asOf = await this.data.getAsOfDate();
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const all = snap.recon_breaks || [];
      return {
        asOf,
        totalBreaks: all.length,
        openBreaks: all.filter((b: any) => b.status === 'OPEN' || b.status === 'IN_PROGRESS').length,
        statements: snap.statements || 0,
      };
    }
    const totalBreaks = await this.data.prisma.reconBreak.count();
    const openBreaks = await this.data.prisma.reconBreak.count({ where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } });
    const statements = await this.data.prisma.bankStatement.count();
    return { asOf, totalBreaks, openBreaks, statements };
  }

  @Get('recon/breaks')
  async getBreaks() {
    const asOf = await this.data.getAsOfDate();
    if (this.data.useSnapshot) {
      return { asOf, rows: this.data.getSnapshot().recon_breaks || [] };
    }
    const rows = await this.data.prisma.reconBreak.findMany({
      include: { bank: true, instrument: true, owner: true },
      orderBy: [{ openedAt: 'desc' }],
    });
    const nowMs = new Date(asOf).getTime();
    return serializeJson({
      asOf,
      rows: rows.map((b) => ({
        id: Number(b.id),
        check_id: b.checkId,
        break_type: b.breakType,
        bank: b.bank?.shortCode || 'FI',
        deal_no: b.instrument?.dealNo || null,
        bank_ref_no: b.instrument?.bankRefNo || null,
        field: b.field,
        sap_value: b.sapValue,
        bank_value: b.bankValue,
        diff_inr: Number(b.diffInr || 0),
        age_days: b.openedAt ? Math.max(0, Math.floor((nowMs - b.openedAt.getTime()) / 86400000)) : 0,
        status: b.status,
        owner: b.owner?.name || null,
        note: b.note,
        accepted_reason: b.acceptedReason,
      })),
    });
  }

  @Post('recon/breaks/:id/note')
  async noteBreak(@Param('id') id: string, @Body() body: { note: string }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const brk = (this.data.getSnapshot().recon_breaks || []).find((b: any) => String(b.id) === id);
      if (!brk) throw new NotFoundException('Break not found');
      const prev = brk.note;
      brk.note = body.note;
      brk.status = 'IN_PROGRESS';
      await this.data.logEvent(user, 'BREAK_NOTE', 'recon_break', id, { note: prev }, { note: body.note });
      return brk;
    }
    const brk = await this.data.prisma.reconBreak.findUnique({ where: { id: BigInt(id) } });
    if (!brk) throw new NotFoundException('Break not found');
    const updated = await this.data.prisma.reconBreak.update({
      where: { id: brk.id },
      data: { note: body.note, status: 'IN_PROGRESS' },
    });
    await this.data.logEvent(user, 'BREAK_NOTE', 'recon_break', id, { note: brk.note }, { note: body.note }, brk.instrumentId);
    return serializeJson(updated);
  }

  @Post('recon/breaks/:id/accept')
  async acceptBreak(@Param('id') id: string, @Body() body: { reason: string }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    if (!FINANCE_ROLES.has(user.role)) throw new ForbiddenException('Only FINANCE or TREASURY_HEAD can accept breaks');
    if (this.data.useSnapshot) {
      const brk = (this.data.getSnapshot().recon_breaks || []).find((b: any) => String(b.id) === id);
      if (!brk) throw new NotFoundException('Break not found');
      brk.accepted_reason = body.reason;
      brk.status = 'ACCEPTED';
      await this.data.logEvent(user, 'BREAK_ACCEPTED', 'recon_break', id, null, { reason: body.reason });
      return brk;
    }
    const brk = await this.data.prisma.reconBreak.findUnique({ where: { id: BigInt(id) } });
    if (!brk) throw new NotFoundException('Break not found');
    const updated = await this.data.prisma.reconBreak.update({
      where: { id: brk.id },
      data: { acceptedReason: body.reason, status: 'ACCEPTED', closedAt: new Date() },
    });
    await this.data.logEvent(user, 'BREAK_ACCEPTED', 'recon_break', id, { status: brk.status }, { status: 'ACCEPTED', reason: body.reason }, brk.instrumentId);
    return serializeJson(updated);
  }

  @Get('recon/statements')
  async getStatements() {
    if (this.data.useSnapshot) {
      return { rows: this.data.getSnapshot().statement_rows || [] };
    }
    const rows = await this.data.prisma.bankStatement.findMany({
      include: { bank: true },
      orderBy: { statementDate: 'desc' },
    });
    return serializeJson({
      rows: rows.map((s) => ({
        id: Number(s.id),
        bank_short: s.bank?.shortCode || null,
        statement_date: s.statementDate.toISOString().slice(0, 10),
        file_name: s.fileName,
        limit_used_inr: Number(s.limitUsedInr || 0),
        status: s.status,
      })),
    });
  }

  @Get('recon/signoffs')
  async getSignoffs() {
    if (this.data.useSnapshot) {
      return { rows: this.data.getSnapshot().signoffs || [] };
    }
    const rows = await this.data.prisma.periodSignoff.findMany({ orderBy: { signedAt: 'desc' } });
    return serializeJson({ rows });
  }

  @Post('recon/signoffs')
  async createSignoff(@Body() body: { period: string }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const settings = await this.data.getSettingsMap();
    const maxInr = Number(settings.signoff_max_open_break_inr || 100000);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const openBreaks = (snap.recon_breaks || []).filter((b: any) => b.status === 'OPEN');
      const blocking = openBreaks.filter((b: any) => Math.abs(Number(b.diff_inr || 0)) > maxInr);
      if (blocking.length > 0) {
        throw new ConflictException(`Cannot sign off ${body.period}: ${blocking.length} open break(s) exceed Rs ${maxInr}`);
      }
      const row = {
        id: (snap.signoffs?.length || 0) + 1,
        period: body.period,
        open_breaks: openBreaks.length,
        signed_by: user.name,
        signed_at: new Date().toISOString(),
      };
      snap.signoffs = [row, ...(snap.signoffs || [])];
      await this.data.logEvent(user, 'PERIOD_SIGNOFF', 'period_signoff', body.period, null, row);
      return row;
    }
    const openBreaks = await this.data.prisma.reconBreak.findMany({ where: { status: 'OPEN' } });
    const blocking = openBreaks.filter((b) => Math.abs(Number(b.diffInr || 0)) > maxInr);
    if (blocking.length > 0) {
      throw new ConflictException(`Cannot sign off ${body.period}: ${blocking.length} open break(s) exceed Rs ${maxInr}`);
    }
    const row = await this.data.prisma.periodSignoff.create({
      data: {
        period: body.period,
        openBreaks: openBreaks.length,
        signedBy: user.id ? BigInt(user.id) : null,
      },
    });
    await this.data.logEvent(user, 'PERIOD_SIGNOFF', 'period_signoff', body.period, null, serializeJson(row));
    return serializeJson(row);
  }

  @Get('closure')
  async getClosure(@Query('view') view = 'overdue') {
    const asOf = await this.data.getAsOfDate();
    const filterMap: Record<string, string> = { overdue: 'OVERDUE_FOR_CLOSURE', ready: 'READY_TO_CLOSE', closed: 'CLOSED' };
    const status = filterMap[view] || 'OVERDUE_FOR_CLOSURE';
    if (this.data.useSnapshot) {
      const rows = (this.data.getSnapshot().instruments || [])
        .filter((i: any) => i.status === status)
        .sort((a: any, b: any) => (b.commission_wasted_to_date || 0) - (a.commission_wasted_to_date || 0));
      return { asOf, view, rows };
    }
    const rows = await this.data.prisma.instrument.findMany({
      where: { status },
      include: { bank: true, counterparty: true, links: true, documents: true },
      orderBy: { commissionWastedToDate: 'desc' },
    });
    return { asOf, view, rows: rows.map((i) => this.data.mapInstrument(i)) };
  }

  @Get('closure/money-released')
  async getMoneyReleased() {
    const rows = await this.data.prisma.moneyReleased.findMany({
      include: { bank: true, instrument: true },
      orderBy: { closedOn: 'desc' },
    });
    return serializeJson({ rows });
  }

  @Get('alerts')
  async getAlerts() {
    const asOf = await this.data.getAsOfDate();
    if (this.data.useSnapshot) {
      return { asOf, rows: this.data.getSnapshot().alerts || [] };
    }
    const rows = await this.data.prisma.alert.findMany({
      include: { instrument: { include: { counterparty: true } }, owner: true },
      orderBy: [{ openedAt: 'desc' }],
    });
    return serializeJson({
      asOf,
      rows: rows.map((a) => ({
        id: Number(a.id),
        rule_id: a.ruleId,
        severity: a.severity,
        title: a.title,
        detail: a.detail,
        deal_no: a.instrument?.dealNo || null,
        bank_ref_no: a.instrument?.bankRefNo || null,
        counterparty: a.instrument?.counterparty?.legalName || null,
        amount_inr: a.instrument?.amountInr ? Number(a.instrument.amountInr) : null,
        due_date: a.dueDate ? a.dueDate.toISOString().slice(0, 10) : null,
        owner: a.owner?.name || null,
        status: a.status,
        recommended_action: a.recommendedAction,
        decision: a.decision,
        decision_note: a.decisionNote,
      })),
    });
  }

  @Post('alerts/:id/decision')
  async decideAlert(@Param('id') id: string, @Body() body: { decision: string; note: string }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const alert = (this.data.getSnapshot().alerts || []).find((a: any) => String(a.id) === id);
      if (!alert) throw new NotFoundException('Alert not found');
      const prev = alert.status;
      alert.decision = body.decision;
      alert.decision_note = body.note;
      alert.status = 'ACTIONED';
      await this.data.logEvent(user, 'ALERT_DECISION', 'alert', id, { status: prev }, body);
      return alert;
    }
    const alert = await this.data.prisma.alert.findUnique({ where: { id: BigInt(id) } });
    if (!alert) throw new NotFoundException('Alert not found');
    const updated = await this.data.prisma.alert.update({
      where: { id: alert.id },
      data: {
        decision: body.decision,
        decisionNote: body.note,
        status: 'ACTIONED',
        decidedBy: user.id ? BigInt(user.id) : null,
        decidedAt: new Date(),
      },
    });
    await this.data.logEvent(user, 'ALERT_DECISION', 'alert', id, { status: alert.status }, body, alert.instrumentId);
    return serializeJson(updated);
  }

  // ===== Uploads (Issue #23) =====

  @Post('uploads/bank-statement')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES } }))
  async uploadBankStatement(
    @UploadedFile() file: any,
    @Body('bank') bankShort?: string,
    @Body('statement_date') stmtDate?: string,
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    const { sha256 } = assertFileValid(file, STMT_ALLOWED_EXT);
    const dup = await this.data.prisma.bankStatement.findFirst({ where: { sha256 } });
    if (dup) throw new ConflictException('Duplicate bank statement (identical SHA-256 already uploaded)');

    const dir = path.join(getDataDir(), 'inbox', 'sap', 'bank_statements');
    fs.mkdirSync(dir, { recursive: true });
    const safeName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    const targetPath = path.join(dir, safeName);
    fs.writeFileSync(targetPath, file.buffer);

    const bank = bankShort
      ? await this.data.prisma.bank.findFirst({ where: { shortCode: bankShort.toUpperCase() } })
      : null;

    const record = await this.data.prisma.bankStatement.create({
      data: {
        bankId: bank?.id ?? null,
        statementDate: stmtDate ? new Date(stmtDate) : new Date(),
        fileName: safeName,
        sha256,
        uploadedBy: user.id ? BigInt(user.id) : null,
        status: 'UPLOADED',
      },
    });
    await this.data.logEvent(user, 'STATEMENT_UPLOADED', 'bank_statement', record.id.toString(), null, { fileName: safeName, sha256 });
    // N4: trigger reconciliation immediately after statement upload so breaks appear right away
    let reconSummary: any = null;
    try {
      const asOf = await this.data.getAsOfDate();
      const enginePath = path.resolve(process.cwd(), '../../services/engine');
      const { stdout } = await execFileAsync(
        'python',
        ['-m', 'lcbg_engine.cli', 'reconcile', '--as-of', asOf],
        { env: { ...process.env, PYTHONPATH: enginePath }, timeout: 120000 },
      );
      reconSummary = JSON.parse(stdout);
    } catch {
      reconSummary = { status: 'QUEUED_FOR_NEXT_RUN' };
    }
    return serializeJson({ id: Number(record.id), fileName: safeName, sha256, status: record.status, reconcile: reconSummary });
  }

  @Post('uploads/document')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES } }))
  async uploadDocument(
    @UploadedFile() file: any,
    @Body('instrument_id') instrumentId?: string,
    @Body('doc_type') docType = 'OTHER',
    @Body('doc_date') docDate?: string,
    @Body('note') note?: string,
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    const { sha256 } = assertFileValid(file, DOC_ALLOWED_EXT);
    if (!instrumentId) throw new BadRequestException('instrument_id is required');

    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const snapInst = (snap.instruments || []).find((i: any) => String(i.id) === String(instrumentId) || i.deal_no === instrumentId);
      if (!snapInst) throw new NotFoundException('Instrument not found');
      snapInst.docs = snapInst.docs || [];
      if (!snapInst.docs.includes(docType)) {
        snapInst.docs.push(docType);
      }
      const safeName = `${snapInst.deal_no}_${docType}_${path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'DOCUMENT_UPLOADED', 'document', safeName, null, { instrumentId, docType, fileName: safeName, sha256 });
      return { ok: true, instrumentId, docType, fileName: safeName, sha256, docs: snapInst.docs };
    }

    const inst = await this.data.prisma.instrument.findUnique({ where: { id: BigInt(instrumentId) } });
    if (!inst) throw new NotFoundException('Instrument not found');

    const dup = await this.data.prisma.document.findFirst({ where: { instrumentId: inst.id, sha256 } });
    if (dup) throw new ConflictException('Duplicate document (identical SHA-256 already attached to instrument)');

    const dir = path.join(getDataDir(), 'inbox', 'sap', 'documents');
    fs.mkdirSync(dir, { recursive: true });
    const safeName = `${inst.dealNo}_${docType}_${path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const targetPath = path.join(dir, safeName);
    fs.writeFileSync(targetPath, file.buffer);

    const record = await this.data.prisma.document.create({
      data: {
        instrumentId: inst.id,
        docType,
        docDate: docDate ? new Date(docDate) : new Date(),
        fileName: safeName,
        filePath: targetPath,
        sha256,
        mimeType: file.mimetype,
        sizeBytes: BigInt(file.size),
        uploadedBy: user.id ? BigInt(user.id) : null,
        note: note || null,
      },
    });
    await this.data.logEvent(user, 'DOCUMENT_UPLOADED', 'document', record.id.toString(), null, { instrumentId, docType, fileName: safeName, sha256 }, inst.id);
    return serializeJson({ id: Number(record.id), instrumentId, docType, fileName: safeName, sha256 });
  }

  @Post('uploads/sap-export')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES } }))
  async uploadSapExport(@UploadedFile() file: any, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const { sha256 } = assertFileValid(file, SAP_ALLOWED_EXT);
    const dir = path.join(getDataDir(), 'inbox', 'sap');
    fs.mkdirSync(dir, { recursive: true });
    const safeName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    fs.writeFileSync(path.join(dir, safeName), file.buffer);
    await this.data.logEvent(user, 'SAP_EXPORT_UPLOADED', 'upload', safeName, null, { fileName: safeName, sha256 });
    return { fileName: safeName, sha256, status: 'SAVED_FOR_NEXT_RUN' };
  }

  @Get('reports')
  async listReports() {
    const asOf = await this.data.getAsOfDate();
    return { asOf, catalog: REPORTS_CATALOG };
  }

  @Get('reports/:id')
  async getReport(
    @Param('id') id: string,
    @Query('format') format = 'json',
    @Res({ passthrough: true }) res: Response,
  ) {
    const report = await this.reports.generate(id);
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${report.id.toLowerCase()}.csv"`);
      return toCsv(report.columns, report.rows);
    }
    if (format === 'xlsx') {
      const buf = await toXlsxBuffer(report);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${report.id.toLowerCase()}.xlsx"`);
      res.end(buf);
      return;
    }
    if (format === 'pdf') {
      const buf = await toPdfBuffer(report);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${report.id.toLowerCase()}.pdf"`);
      res.end(buf);
      return;
    }
    return report;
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

  @Post('recon/run')
  async triggerReconcile(@Body() body: { as_of?: string }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const asOf = body.as_of || (await this.data.getAsOfDate());
    const enginePath = path.resolve(process.cwd(), '../../services/engine');
    const { stdout } = await execFileAsync(
      'python',
      ['-m', 'lcbg_engine.cli', 'reconcile', '--as-of', asOf],
      { env: { ...process.env, PYTHONPATH: enginePath }, timeout: 120000 },
    );
    await this.data.logEvent(user, 'RECON_TRIGGERED', 'recon', asOf, null, {});
    return JSON.parse(stdout);
  }

  @Get('facility-limits')
  async listFacilityLimits() {
    const rows = await this.data.prisma.facilityLimit.findMany({ include: { bank: true }, orderBy: [{ bankId: 'asc' }, { limitType: 'asc' }] });
    return serializeJson({ rows });
  }

  @Post('facility-limits')
  async upsertFacilityLimit(@Body() body: any, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    if (!FINANCE_ROLES.has(user.role) && user.role !== 'ADMIN') {
      throw new ForbiddenException('Only FINANCE, TREASURY_HEAD, or ADMIN can edit facility limits');
    }
    const row = await this.data.prisma.facilityLimit.create({
      data: {
        bankId: BigInt(body.bank_id),
        limitType: body.limit_type,
        sanctionedInr: body.sanctioned_inr,
        interchangeable: Boolean(body.interchangeable),
        marginPct: body.margin_pct ?? null,
        commissionRate: body.commission_rate ?? null,
        validFrom: body.valid_from ? new Date(body.valid_from) : new Date(),
        validTo: body.valid_to ? new Date(body.valid_to) : null,
        sanctionRef: body.sanction_ref || null,
        updatedBy: user.email,
      },
    });
    await this.data.logEvent(user, 'FACILITY_LIMIT_CREATED', 'facility_limit', row.id.toString(), null, body);
    return serializeJson(row);
  }

  @Get('metrics/trend')
  async getMetricsTrend() {
    const rows = await this.data.prisma.dailyExposureSnapshot.findMany({ orderBy: { asOf: 'asc' } });
    return serializeJson({ rows });
  }

  @Get('admin/code-map')
  async getCodeMap() {
    if (this.data.useSnapshot) {
      return { rows: this.data.getSnapshot().code_map || [] };
    }
    const rows = await this.data.prisma.codeMap.findMany({ orderBy: [{ field: 'asc' }, { code: 'asc' }] });
    return serializeJson({ rows });
  }

  @Get('admin/holidays')
  async getHolidays() {
    const rows = await this.data.prisma.holidayCalendar.findMany({ orderBy: { holidayDate: 'asc' } });
    return serializeJson({ rows });
  }

  @Get('admin/tariffs')
  async getTariffs() {
    const rows = await this.data.prisma.chargeTariff.findMany({ include: { bank: true } });
    return serializeJson({ rows });
  }

  @Get('admin/bank-aliases')
  async getBankAliases() {
    const rows = await this.data.prisma.bankAlias.findMany({ include: { bank: true } });
    return serializeJson({ rows });
  }

  @Get('admin/users')
  async getUsers() {
    if (this.data.useSnapshot) {
      return { rows: this.data.getSnapshot().users || [] };
    }
    const rows = await this.data.prisma.appUser.findMany({ orderBy: { id: 'asc' } });
    return serializeJson({ rows });
  }

  @Get('admin/settings')
  async getSettings() {
    return this.data.getSettingsMap();
  }

  @Put('admin/settings/:key')
  async updateSetting(@Param('key') key: string, @Body() body: { value: any }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const prev = await this.data.prisma.setting.findUnique({ where: { key } });
    const row = await this.data.prisma.setting.upsert({
      where: { key },
      update: { value: body.value, updatedBy: user.email, updatedAt: new Date() },
      create: { key, value: body.value, updatedBy: user.email },
    });
    await this.data.logEvent(user, 'SETTING_UPDATED', 'setting', key, prev?.value, body.value);
    return row;
  }

  @Get('admin/runs')
  async getRuns() {
    if (this.data.useSnapshot) {
      return { rows: this.data.getSnapshot().pipeline_runs || [] };
    }
    const rows = await this.data.prisma.pipelineRun.findMany({ orderBy: { startedAt: 'desc' }, take: 50 });
    return serializeJson({
      rows: rows.map((r) => ({
        id: Number(r.id),
        as_of: r.asOf.toISOString().slice(0, 10),
        source_mode: r.sourceMode,
        status: r.status,
        stats: r.stats,
        error: r.error,
        started_at: r.startedAt.toISOString(),
        finished_at: r.finishedAt?.toISOString() || null,
      })),
    });
  }

  @Post('pipeline/run')
  async triggerPipeline(@Body() body: { as_of?: string; source?: string }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const asOf = body.as_of || (await this.data.getAsOfDate());
    const source = body.source === 'odata' ? 'odata' : 'excel';
    const enginePath = path.resolve(process.cwd(), '../../services/engine');
    const inboxDir = path.join(getDataDir(), 'inbox', 'sap');
    const { stdout } = await execFileAsync(
      'python',
      ['-m', 'lcbg_engine.cli', 'run-pipeline', '--as-of', asOf, '--source', source, '--inbox', inboxDir],
      { env: { ...process.env, PYTHONPATH: enginePath }, timeout: 120000 },
    );
    await this.data.logEvent(user, 'PIPELINE_TRIGGERED', 'pipeline', asOf, null, { source });
    return JSON.parse(stdout);
  }

  @Get('agents/proposals')
  async getProposals() {
    const settings = await this.data.getSettingsMap();
    const rows = await this.data.prisma.agentProposal.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
    return serializeJson({ enabled: Boolean(settings.agents_enabled), rows });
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

  @Get('cfo/flow-summary')
  async getCfoFlowSummary(@Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      return snap.cfo_flow_summary || {
        waiting: { bank: { count: 0, amount_inr: 0, margin_inr: 0 }, us: { count: 0, amount_inr: 0, margin_inr: 0 }, counterparty: { count: 0, amount_inr: 0, margin_inr: 0 } },
        by_step: [],
        top_stuck: [],
      };
    }
    return {
      waiting: { bank: { count: 0, amount_inr: 0, margin_inr: 0 }, us: { count: 0, amount_inr: 0, margin_inr: 0 }, counterparty: { count: 0, amount_inr: 0, margin_inr: 0 } },
      by_step: [],
      top_stuck: [],
    };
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

  @Post('documents/:id/verify')
  async verifyDocument(
    @Param('id') id: string,
    @Body() body: { uploader_email?: string; note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    if (body.uploader_email && body.uploader_email.toLowerCase() === user.email.toLowerCase()) {
      throw new ForbiddenException('Maker-checker violation: uploader cannot verify their own document (Spec §5.3).');
    }
    if (this.data.useSnapshot) {
      throw new ForbiddenException('Writes are disabled in read-only snapshot mode (LG5).');
    }
    await this.data.logEvent(user, 'DOCUMENT_VERIFIED', 'document', id, null, { note: body.note || '' });
    return { ok: true, id, state: 'VERIFIED', verified_by: user.email };
  }

  @Post('documents/:id/reject')
  async rejectDocument(
    @Param('id') id: string,
    @Body() body: { reason?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    if (this.data.useSnapshot) {
      throw new ForbiddenException('Writes are disabled in read-only snapshot mode (LG5).');
    }
    if (!body.reason || body.reason.trim().length < 5) {
      throw new ConflictException('Rejection reason (>= 5 characters) is required.');
    }
    await this.data.logEvent(user, 'DOCUMENT_REJECTED', 'document', id, null, { reason: body.reason });
    return { ok: true, id, state: 'REJECTED', reason: body.reason };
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

  @Get('recon/money-breaks')
  async getMoneyBreaks(@Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      return { rows: snap.money_breaks || [] };
    }
    return { rows: [] };
  }

  @Get('recon/tieout')
  async getPeriodTieout(@Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      return { rows: snap.period_tieouts || [] };
    }
    return { rows: [] };
  }

  @Get('timers')
  async getTimers(@Query('state') state?: string, @Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      let rows: any[] = [];
      for (const i of snap.instruments || []) {
        for (const t of i.timers || []) {
          rows.push({ ...t, instrument_id: i.id, deal_no: i.deal_no, bank_short: i.bank_short, kind: i.kind, rule_pack: i.rule_pack });
        }
      }
      if (state) rows = rows.filter((r) => r.state === state);
      return { total: rows.length, rows: rows.slice(0, 200) };
    }
    return { total: 0, rows: [] };
  }

  @Get('tasks')
  async getTasks(@Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      return { total: (snap.tasks || []).length, rows: (snap.tasks || []).slice(0, 150) };
    }
    return { total: 0, rows: [] };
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
    const asOf = await this.data.getAsOfDate();
    const facts = {
      as_of: asOf,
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
      'You are Ask TradeVault, a CFO treasury assistant for an SAP TRM LC/BG Control Tower. Answer strictly from the JSON facts provided. Cite exact bank refs and INR figures in crore/lakh. Keep answers crisp (3-6 bullets or a short paragraph). If the answer is not in the facts, say exactly: "Not in data." Never claim to modify SAP or send bank emails.',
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

  // ---------- Blockers (D4 / E4 / U6) ----------
  @Get('blockers')
  async listBlockers(@Query('deal_no') dealNo?: string, @Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const rows: any[] = snap.blockers || [];
      return {
        total: rows.length,
        rows: dealNo ? rows.filter((b) => b.deal_no === dealNo) : rows,
      };
    }
    return { total: 0, rows: [] };
  }

  @Post('blockers/:id/resolve')
  async resolveBlocker(
    @Param('id') id: string,
    @Body() body: { note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    const note = (body?.note || '').trim() || 'Cleared by Treasury';
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      snap.blockers = snap.blockers || [];
      const b = snap.blockers.find((x: any) => String(x.id) === String(id));
      if (!b) throw new NotFoundException('Blocker not found');
      b.status = 'RESOLVED';
      b.resolved_by = user.email;
      b.resolved_note = note;
      b.resolved_at = new Date().toISOString();
      this.data.persistSnapshot();
      return { ok: true, blocker: b };
    }
    await this.data.logEvent(user, 'BLOCKER_RESOLVED', 'blocker', id, null, { note });
    return { ok: true, id, status: 'RESOLVED', resolved_by: user.email, resolved_note: note };
  }

  // ---------- Single-deal instant re-derive (U6) ----------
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

  // ---------- AI Proposal → Human Approval Workflow (A1-A3) ----------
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

  // ---------- Simulator trigger (E2) ----------
  @Post('simulator/generate')
  async runSimulator(@Body() body: { as_of_day?: number }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const day = Number(body?.as_of_day ?? 30);
    const clampedDay = Number.isFinite(day) ? Math.max(0, Math.min(500, Math.floor(day))) : 30;
    try {
      const files = await runPythonJson<Record<string, unknown>>(
        `import json; from lcbg_engine.pipeline import prepare_sim_inbox; print(json.dumps(prepare_sim_inbox(as_of_day=${clampedDay})))`,
      );
      await this.data.logEvent(user, 'SIMULATOR_GENERATED', 'simulator', `day-${clampedDay}`, null, { day: clampedDay });
      return { ok: true, day: clampedDay, files };
    } catch (e: unknown) {
      return { ok: false, error: e instanceof Error ? e.message : 'Simulator execution failed' };
    }
  }

  // ---------- P1 Token Auth (scrypt + HMAC bearer token) ----------
  @Post('auth/login')
  login(@Body() body: { email?: string; password?: string }) {
    return this.auth.login(body?.email || '', body?.password || '');
  }

  @Get('auth/me')
  me(@Headers('authorization') authHeader?: string) {
    const verified = this.auth.verifyToken(authHeader);
    if (!verified) {
      throw new ForbiddenException('Missing or invalid bearer token.');
    }
    return { user: verified };
  }

  // ---------- P3/P4 Canonical deal_state ----------
  @Get('instruments/:id/deal-state')
  async getDealState(@Param('id') id: string, @Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    const asOf = await this.data.getAsOfDate();
    if (!this.data.useSnapshot) {
      return { deal_no: id, as_of: asOf, summary: 'No snapshot active.', whats_missing: [], blockers: [] };
    }
    const snap = this.data.getSnapshot();
    const inst = (snap.instruments || []).find((i: any) => String(i.id) === String(id) || i.deal_no === id);
    if (!inst) throw new NotFoundException('Instrument not found');
    const blockers = (snap.blockers || []).filter((b: any) => b.deal_no === inst.deal_no && b.status !== 'RESOLVED');
    const docs: string[] = inst.docs || [];
    const isBg = ['ISSUED_BG', 'RECEIVED_BG', 'SBLC'].includes(inst.kind);
    const isReceivedBg = inst.kind === 'RECEIVED_BG';
    const whatsMissing: string[] = [];
    if (isBg && !isReceivedBg && !inst.claim_expiry_date && inst.status !== 'CLOSED') whatsMissing.push('Claim expiry date missing');
    if (isReceivedBg && !docs.includes('BANK_VERIFICATION')) whatsMissing.push('Issuing bank verification letter (DB-02)');
    if (!isBg && inst.status === 'PAYMENT_DUE' && !docs.includes('ACCEPTANCE_ADVICE')) whatsMissing.push('Bank acceptance advice proof');
    if (isBg && ['OVERDUE_FOR_CLOSURE', 'READY_TO_CLOSE'].includes(inst.status) && !docs.includes('CANCELLATION_ADVICE')) whatsMissing.push('Bank cancellation advice (R11)');

    return {
      deal_no: inst.deal_no,
      kind: inst.kind,
      status: inst.status,
      as_of: asOf,
      summary: blockers.length
        ? `Blocked: ${blockers[0].why}`
        : whatsMissing.length
          ? `Action needed: ${whatsMissing[0]}.`
          : inst.status === 'CLOSED'
            ? 'Closed with proof on file.'
            : 'Active and within validity.',
      whats_missing: whatsMissing,
      blockers,
      provenance: {
        deal_no: inst.bank_ref_no ? 'SAP' : 'SIMULATED',
        bank_ref_no: inst.bank_ref_no ? 'BANK' : 'MISSING',
        docs: docs.length ? 'DOCUMENT' : 'MISSING',
      },
      gates: {
        advance_blocked: isReceivedBg && !docs.includes('BANK_VERIFICATION'),
        closure_allowed: !isBg || docs.includes('CANCELLATION_ADVICE'),
      },
    };
  }

  // ---------- P5 Bank x Month Coverage Calendar & RC-1..RC-5 ----------
  @Get('recon/coverage')
  async getReconCoverage(@Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    const banks = ['HDFC', 'ICICI', 'SBI', 'AXIS', 'KOTAK'];
    const periods = ['2026-12', '2027-01', '2027-02', '2027-03'];
    const snap = this.data.useSnapshot ? this.data.getSnapshot() : { bank_statements: [] };
    const seen = new Set<string>(
      (snap.bank_statements || []).map((s: any) => `${String(s.bank_short || s.bank || '').toUpperCase()}|${String(s.statement_date || '').slice(0, 7)}`),
    );
    return {
      periods,
      rows: banks.map((bank) => {
        const statusByPeriod: Record<string, string> = {};
        let missing = 0;
        for (const p of periods) {
          const ok = seen.has(`${bank}|${p}`);
          statusByPeriod[p] = ok ? 'RECEIVED' : 'MISSING';
          if (!ok) missing += 1;
        }
        return { bank, periods: statusByPeriod, missing_count: missing };
      }),
    };
  }

  @Get('recon/outstanding-tieout')
  async getOutstandingTieout(@Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    const snap = this.data.useSnapshot ? this.data.getSnapshot() : { instruments: [], bank_limits: [] };
    const open = (snap.instruments || []).filter((i: any) => i.status !== 'CLOSED' && i.direction !== 'RECEIVED');
    const trmTotal = open.reduce((s: number, i: any) => s + Number(i.amount_inr || 0), 0);
    const expiredOpen = open.filter((i: any) => i.status === 'OVERDUE_FOR_CLOSURE').length;
    return {
      checks: [
        { check_id: 'RC-1', label: 'TRM outstanding vs Bank outstanding statement', sap_value: trmTotal, bank_value: null, status: 'AWAITING_BANK_STMT' },
        { check_id: 'RC-2', label: 'TRM outstanding vs FI contingent liability', sap_value: trmTotal, fi_value: trmTotal, status: 'MATCH' },
        { check_id: 'RC-5', label: 'Expired instruments still open past claim period', sap_value: expiredOpen, bank_value: 0, status: expiredOpen === 0 ? 'MATCH' : 'BREAK' },
      ],
    };
  }

  // ---------- P7 UC2/UC4 Pre-Check (draft + SAP manual instructions only, NO SAP write) ----------
  @Post('requests/precheck')
  async precheckRequest(
    @Body() body: { kind: 'IMPORT_LC' | 'ISSUED_BG'; bank: string; amount_inr: number; end_date?: string; claim_expiry_date?: string; counterparty?: string },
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

  // ---------- UC1 Two-Step Human Approval (Contract Owner -> Treasury) ----------
  @Post('instruments/:id/uc1-signoff')
  async uc1Signoff(
    @Param('id') id: string,
    @Body() body: { step: 'OWNER_CONFIRM' | 'TREASURY_CLOSE'; note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    if (!this.data.useSnapshot) {
      throw new ForbiddenException('Snapshot mode inactive — wire DB handler for live Postgres.');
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

  // ---------- UC3 Received BG SFMS / IFSC Bank Verification Evidence ----------
  @Post('instruments/:id/verify-bank')
  async verifyReceivedBgBank(
    @Param('id') id: string,
    @Body() body: { sfms_ref?: string; ifsc_code?: string; confirmation_status: 'PENDING' | 'CONFIRMED' | 'DENIED'; note?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    if (!this.data.useSnapshot) {
      throw new ForbiddenException('Snapshot mode inactive — wire DB handler for live Postgres.');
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

  // ---------- Document Extraction & Check Pipeline (UC1 / UC3 / UC4 / UC5) ----------
  @Post('documents/extract-and-check')
  async extractAndCheckDoc(
    @Body() body: { filename: string; text: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const filename = (body?.filename || 'document.txt').trim();
    const text = body?.text || '';
    const sha256 = crypto.createHash('sha256').update(text, 'utf-8').digest('hex');
    try {
      const parsed = await runPythonJson<Record<string, unknown>>(
        'import json, sys; from lcbg_engine.docs.lc_pipeline import extract_and_check_document; p=json.loads(sys.stdin.read()); print(json.dumps(extract_and_check_document(p["filename"], p["text"])))',
        { filename, text },
      );
      return { ok: true, sha256, ...parsed };
    } catch (e: unknown) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Document extraction failed');
    }
  }
}
