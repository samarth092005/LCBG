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
import { EngineClientService } from '../engine-client.service';
import { renderDraftLetter } from '../mail/templates';
import { REPORTS_CATALOG, ReportsService, toCsv, toPdfBuffer, toXlsxBuffer } from '../reports.service';

const execFileAsync = promisify(execFile);

@ApiTags('Dashboard')
@Controller()
export class DashboardController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
    private readonly ai: AiService,
    private readonly auth: AuthService,
    private readonly engine: EngineClientService,
  ) {}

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
      const allInsts = await this.data.getScopedInstruments(user);
      const businesses = Array.from(new Set(allInsts.map((i: any) => String(i.business || i.business_unit || i.profit_center || '').trim()).filter(Boolean))).sort();
      return {
        asOf,
        lastSyncAt: latestRun?.finished_at || null,
        businesses,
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
            oldestDays: openBreaks.reduce((max: number, b: any) => {
              const age = Number(b.age_days || 0);
              if (age > max) return age;
              if (b.opened_at || b.detected_at) {
                const d = Math.max(0, Math.floor((new Date(asOf).getTime() - new Date(b.opened_at || b.detected_at).getTime()) / 86400000));
                return Math.max(max, d);
              }
              return max;
            }, 0),
          },
          paymentsDue30d: {
            count: payDue.length,
            valueInr: payDue.reduce((a: number, b: any) => a + Number(b.amount_inr || 0), 0),
          },
        },
        roiSummary: (() => {
          // Strictly exclude IN_CLAIM_PERIOD BGs — only overdue/dead-past-claim BGs qualify for estimate
          const eligible = overdue.filter((i: any) => String(i.status || '').toUpperCase() === 'OVERDUE_FOR_CLOSURE' && (i.kind === 'ISSUED_BG' || i.kind === 'SBLC'));
          const releasableLimitInr = eligible.reduce((a: number, b: any) => a + Number(b.amount_inr || 0), 0);
          const releasableMarginFdInr = eligible.reduce((a: number, b: any) => a + Number(b.required_margin_inr || 0), 0);
          const commissionWastedInr = eligible.reduce((a: number, b: any) => a + Number(b.commission_wasted_to_date || 0), 0);
          const annualisedSavingsEstimateInr = eligible.reduce((a: number, b: any) => {
            const amt = Number(b.amount_inr || 0);
            const ratePct = Number(b.commission_rate_pct || 0.75);
            return a + amt * (ratePct / 100);
          }, 0);
          const monthlyCommissionBleedInr = Math.round(annualisedSavingsEstimateInr / 12);
          return {
            deadBgCount: eligible.length,
            releasableLimitInr: Math.round(releasableLimitInr),
            releasableMarginFdInr: Math.round(releasableMarginFdInr),
            commissionWastedInr: Math.round(commissionWastedInr),
            monthlyCommissionBleedInr,
            annualisedSavingsEstimateInr: Math.round(annualisedSavingsEstimateInr),
            disclaimer: 'Estimate subject to bank confirmation & closure evidence (R11). Excludes BGs still in claim period.',
          };
        })(),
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
    // Deploy 1 review fix #3 & #4: Exact open-at-bank rule (includes EXPIRED, excludes CLOSED, RELEASED,
    // unissued requests, RECEIVED_BG, EXPORT_LC).
    const EXCLUDED_OPEN = new Set(['CLOSED', 'RELEASED', 'REQUESTED', 'IN_APPROVAL', 'APPROVED_CREATE_IN_SAP', 'DATA_ISSUE']);
    const open = insts.filter(
      (i) =>
        !EXCLUDED_OPEN.has(String(i.status || '').toUpperCase()) &&
        i.direction === 'ISSUED' &&
        ['ISSUED_BG', 'SBLC', 'IMPORT_LC', 'INLAND_LC'].includes(String(i.kind || '').toUpperCase()),
    );
    const bgs = open.filter((i) => i.kind === 'ISSUED_BG' || i.kind === 'SBLC');
    const lcs = open.filter((i) => i.kind === 'IMPORT_LC' || i.kind === 'INLAND_LC');
    const exportLcs = insts.filter(
      (i) => i.kind === 'EXPORT_LC' && !['CLOSED', 'RELEASED'].includes(String(i.status || '').toUpperCase()),
    );
    // Deploy 2 §A.1: Overdue for closure = issued BG/LC with status EXPIRED, or flag containing past claim / overdue.
    const overdue = open.filter((i) => {
      const st = String(i.status || '').toUpperCase();
      const fl = String(i.milestone || i.attention_flag || '').toLowerCase();
      return st === 'OVERDUE_FOR_CLOSURE' || st === 'EXPIRED' || fl.includes('past claim') || fl.includes('overdue');
    });
    const payDue = open.filter((i) => {
      const st = String(i.status || '').toUpperCase();
      const fl = String(i.milestone || i.attention_flag || '').toLowerCase();
      return st === 'PAYMENT_DUE' || fl.includes('usance due') || fl.includes('payment due');
    });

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
    // Deploy 1 §B: Compute live utilisation per bank/bucket from OPEN issued instruments
    const liveUsedMap: Record<string, number> = {};
    for (const i of open) {
      const code = String(i.bank_short || '').toUpperCase();
      if (!code) continue;
      const amt = Number(i.amount_inr || 0);
      const isLc = String(i.kind || '').toUpperCase().includes('LC') && String(i.kind || '').toUpperCase() !== 'SBLC';
      const bucket = isLc ? 'LC' : 'BG';
      liveUsedMap[`${code}:${bucket}`] = (liveUsedMap[`${code}:${bucket}`] || 0) + amt;
      liveUsedMap[`${code}:TOTAL`] = (liveUsedMap[`${code}:TOTAL`] || 0) + amt;
    }
    const sumUsed = open.reduce((a, b) => a + Number(b.amount_inr || 0), 0);
    const topSub = limits
      .filter((l) => l.limitType !== 'TOTAL')
      .map((l) => {
        const code = String(l.bank?.shortCode || '').toUpperCase();
        const used = liveUsedMap[`${code}:${l.limitType}`] || 0;
        const sanc = Number(l.sanctionedInr || 0);
        return { bank: code, type: l.limitType, pct: sanc > 0 ? Math.round((used / sanc) * 1000) / 10 : 0 };
      })
      .sort((a, b) => b.pct - a.pct)[0];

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
    const pendingDecisionsCount = await this.data.prisma.agentProposal.count({ where: { status: 'PENDING' } });

    const statusCounts: Record<string, number> = {};
    for (const i of insts) statusCounts[i.status] = (statusCounts[i.status] || 0) + 1;

    const allDbInsts = (await this.data.getScopedInstruments(user)).map((i) => this.data.mapInstrument(i));
    const businesses = Array.from(new Set(allDbInsts.map((i: any) => String(i.business || i.business_unit || i.profit_center || '').trim()).filter(Boolean))).sort();
    return serializeJson({
      asOf,
      lastSyncAt: latestRun?.finishedAt?.toISOString() || null,
      businesses,
      tiles: {
        openExposure: {
          lcCount: lcs.length,
          lcValueInr: lcs.reduce((a, b) => a + Number(b.amount_inr || 0), 0),
          exportLcCount: exportLcs.length,
          exportLcValueInr: exportLcs.reduce((a, b) => a + Number(b.amount_inr || 0), 0),
          bgCount: bgs.length,
          bgValueInr: bgs.reduce((a, b) => a + Number(b.amount_inr || 0), 0),
        },
        limitUsed: {
          overallPct: sumSanctioned > 0 ? Math.round((sumUsed / sumSanctioned) * 1000) / 10 : 0,
          topSubLimit: topSub ? { bank: topSub.bank, type: topSub.type, pct: topSub.pct } : null,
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
          oldestDays: openBreaks.reduce((max, b) => {
            const dt = b.openedAt ? new Date(b.openedAt).getTime() : NaN;
            if (Number.isNaN(dt)) return max;
            const days = Math.max(0, Math.floor((nowMs - dt) / 86400000));
            return Math.max(max, days);
          }, 0),
        },
        paymentsDue30d: {
          count: payDue.length,
          valueInr: payDue.reduce((a, b) => a + Number(b.amount_inr || 0), 0),
        },
      },
      roiSummary: (() => {
        const eligible = overdue.filter((i: any) => i.kind === 'ISSUED_BG' || i.kind === 'SBLC');
        const releasableLimitInr = eligible.reduce((a: number, b: any) => a + Number(b.amount_inr || 0), 0);
        const releasableMarginFdInr = eligible.reduce((a: number, b: any) => a + Number(b.required_margin_inr || 0), 0);
        const commissionWastedInr = eligible.reduce((a: number, b: any) => a + Number(b.commission_wasted_to_date || 0), 0);
        const annualisedSavingsEstimateInr = eligible.reduce((a: number, b: any) => {
          const amt = Number(b.amount_inr || 0);
          const rate = Number(b.commission_rate || 0.0075);
          const frac = rate > 0 && rate < 1 ? rate : rate / 100;
          return a + amt * frac;
        }, 0);
        const monthlyCommissionBleedInr = Math.round(annualisedSavingsEstimateInr / 12);
        return {
          deadBgCount: eligible.length,
          releasableLimitInr: Math.round(releasableLimitInr),
          releasableMarginFdInr: Math.round(releasableMarginFdInr),
          commissionWastedInr: Math.round(commissionWastedInr),
          monthlyCommissionBleedInr,
          annualisedSavingsEstimateInr: Math.round(annualisedSavingsEstimateInr),
          disclaimer: 'Estimate subject to bank confirmation & closure evidence (R11). Excludes BGs still in claim period.',
        };
      })(),
      exposureByBank: banks.map((b) => {
        const code = String(b.shortCode || '').toUpperCase();
        const lc = limits.find((l) => l.bankId === b.id && l.limitType === 'LC');
        const bg = limits.find((l) => l.bankId === b.id && l.limitType === 'BG');
        return {
          bank: b.shortCode,
          lcUsedInr: liveUsedMap[`${code}:LC`] || 0,
          bgUsedInr: liveUsedMap[`${code}:BG`] || 0,
          lcLimitInr: Number(lc?.sanctionedInr || 0),
          bgLimitInr: Number(bg?.sanctionedInr || 0),
        };
      }),
      statusMix: Object.entries(statusCounts)
        .map(([status, count]) => ({ status, count }))
        .sort((a, b) => b.count - a.count),
      expiryLadder: (() => {
        const base = new Date(asOf).getTime();
        return Array.from({ length: 10 }, (_, idx) => {
          const startDay = idx * 7;
          const endDay = startDay + 7;
          let bg = 0;
          let lc = 0;
          for (const i of open) {
            const refDate = i.end_date || i.claim_expiry_date;
            if (!refDate) continue;
            const diffDays = Math.floor((new Date(refDate).getTime() - base) / 86400000);
            if (diffDays >= startDay && diffDays < endDay) {
              const cr = Number(i.amount_inr || 0) / 1e7;
              if (String(i.kind).includes('LC') && String(i.kind) !== 'SBLC') lc += cr;
              else bg += cr;
            }
          }
          return { w: `W${idx + 1}`, bg: Math.round(bg * 10) / 10, lc: Math.round(lc * 10) / 10 };
        });
      })(),
      todaysActions: openAlerts.map((a) => ({
        id: Number(a.id),
        instrument_id: a.instrument ? Number(a.instrument.id) : null,
        rule_id: a.ruleId,
        severity: a.severity,
        title: a.title,
        deal_no: a.instrument?.dealNo || null,
        bank_ref_no: a.instrument?.bankRefNo || null,
        status: a.status,
        recommended_action: a.recommendedAction,
      })),
      cfoSummary: (() => {
        const deadOrExpired = open.filter((b) => {
          const st = String(b.status || '').toUpperCase();
          const fl = String(b.milestone || b.attention_flag || '').toLowerCase();
          return st === 'OVERDUE_FOR_CLOSURE' || st === 'EXPIRED' || fl.includes('past claim') || fl.includes('overdue');
        });
        const marginBlocked = open.reduce((a, b) => a + Number(b.required_margin_inr || 0), 0);
        const deadComm = deadOrExpired.reduce((a, b) => {
          const amt = Number(b.amount_inr || 0);
          const rate = Number(b.commission_rate || 0);
          const frac = rate > 0 && rate < 1 ? rate : rate / 100;
          return a + Number(b.commission_wasted_to_date || Math.round(amt * frac * 0.25));
        }, 0);
        return {
          limitUsedInr: Math.round(sumUsed),
          limitTiedUpInr: Math.round(deadOrExpired.reduce((a, b) => a + Number(b.amount_inr || 0), 0)),
          marginBlockedInr: Math.round(marginBlocked),
          deadBgCommissionInr: Math.round(deadComm),
          freedThisMonthInr: Math.round(releasedRows.reduce((a, b) => a + Number(b.limitFreedInr || 0), 0)),
          pendingDecisions: pendingDecisionsCount,
        };
      })(),
      queueByActor: await this.engine
        .groupQueue(
          openAlerts.map((a) => ({
            id: Number(a.id),
            title: a.title,
            deal_no: a.instrument?.dealNo || null,
            owner: (a as any).owner || (String(a.title || '').toLowerCase().includes('bank') ? 'BANK' : 'OUR_TEAM'),
          })),
        )
        .catch(() => ({
          BANK: openAlerts.filter((a) => String(a.title || '').toLowerCase().includes('bank')).map((a) => ({ id: Number(a.id), title: a.title, deal_no: a.instrument?.dealNo || null })),
          COUNTERPARTY: [],
          OUR_TEAM: openAlerts.filter((a) => !String(a.title || '').toLowerCase().includes('bank')).map((a) => ({ id: Number(a.id), title: a.title, deal_no: a.instrument?.dealNo || null })),
          DATA: [],
        })),
    });
  }

  @Get('metrics/trend')
  async getMetricsTrend() {
    const rows = await this.data.prisma.dailyExposureSnapshot.findMany({ orderBy: { asOf: 'asc' } });
    return serializeJson({ rows });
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
}
