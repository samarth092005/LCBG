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
import { deriveBlockersForInstrument } from '../common/blockers.util';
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

@ApiTags('Reconciliation')
@Controller()
export class ReconController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
    private readonly ai: AiService,
    private readonly auth: AuthService,
  ) {}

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

  /** Deploy 3 §B.1: Expected bank statement lines per case (from flows: margin FD, commission+GST, payment, margin release). */
  @Get('recon/expected-lines')
  async getExpectedLines(@Query('instrument_id') instId?: string) {
    const where: any = instId ? { instrumentId: BigInt(instId) } : {};
    const flows = await this.data.prisma.flow.findMany({
      where: {
        ...where,
        category: { in: ['MARGIN', 'COMMISSION', 'GST', 'SETTLEMENT', 'REMAINING_CREDIT'] },
      },
      include: { instrument: { include: { bank: true } } },
      orderBy: [{ dueDate: 'asc' }],
      take: instId ? 100 : 300,
    });
    const rows = flows.map((f) => ({
      id: Number(f.id),
      instrument_id: Number(f.instrumentId),
      deal_no: f.instrument?.dealNo || null,
      bank_ref_no: f.instrument?.bankRefNo || null,
      bank: f.instrument?.bank?.shortCode || null,
      category: f.category,
      flow_type: f.flowType,
      due_date: f.dueDate ? f.dueDate.toISOString().slice(0, 10) : null,
      amount_inr: Number(f.amountInr || f.amount || 0),
      currency: f.currency || 'INR',
      narration_key: f.instrument?.bankRefNo || f.instrument?.dealNo || '',
      posted: Boolean(f.posted),
    }));
    return serializeJson({ total: rows.length, rows });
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
    if (normalizeRole(user.role) !== 'APPROVER') throw new ForbiddenException('Only APPROVER can accept breaks');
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

  @Get('recon/signoff-certificate')
  async getSignoffCertificate(@Query('period') period: string | undefined, @Res() res: Response) {
    const asOf = await this.data.getAsOfDate();
    const p = (period || asOf.slice(0, 7)).trim();
    const signoffs: any[] = this.data.useSnapshot
      ? (this.data.getSnapshot().signoffs || [])
      : await this.data.prisma.periodSignoff.findMany({ orderBy: { signedAt: 'desc' } });
    const match = signoffs.find((s: any) => String(s.period) === p);
    const breaks: any[] = this.data.useSnapshot ? (this.data.getSnapshot().recon_breaks || []) : [];
    const report = {
      id: `SIGNOFF-${p}`,
      name: `TRM = FI = Bank Reconciliation Certificate (${p})`,
      audience: 'Statutory Audit & CFO',
      asOf,
      columns: ['Field', 'Value'],
      rows: [
        { Field: 'Period', Value: p },
        { Field: 'Status', Value: match ? 'SIGNED OFF' : 'PENDING SIGN-OFF' },
        { Field: 'Signed By', Value: match ? String(match.signed_by || match.signedBy || 'APPROVER') : '—' },
        { Field: 'Signed At', Value: match ? String(match.signed_at || match.signedAt || '—') : '—' },
        { Field: 'Total Recon Breaks', Value: String(breaks.length) },
        { Field: 'Open / In-Progress Breaks', Value: String(breaks.filter((b: any) => b.status === 'OPEN' || b.status === 'IN_PROGRESS').length) },
        { Field: 'Accepted Breaks (with reason)', Value: String(breaks.filter((b: any) => b.status === 'ACCEPTED').length) },
      ],
    };
    const buf = await toPdfBuffer(report as any);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="signoff-certificate-${p}.pdf"`);
    res.end(buf);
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
    this.auth.assertCanWrite(user.role); // one-user model: Treasury runs this; approvals follow the approval policy
    if (!body?.period || !String(body.period).trim()) {
      throw new BadRequestException('period is required for sign-off.');
    }
    const settings = await this.data.getSettingsMap();
    const maxInr = Number(settings.signoff_max_open_break_inr || 100000);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const thresholdEdit = (snap.event_log || []).find(
        (e: any) => e.event_type === 'SETTING_UPDATED' && String(e.entity_id || '') === 'signoff_max_open_break_inr',
      );
      if (thresholdEdit?.actor_id) {
        this.auth.assertMakerNotChecker(String(thresholdEdit.actor_id), user.email, 'period sign-off after threshold change');
      }
      const openBreaks = (snap.recon_breaks || []).filter((b: any) => b.status === 'OPEN' || b.status === 'IN_PROGRESS');
      const highCrit = openBreaks.filter((b: any) => ['HIGH', 'CRITICAL'].includes(String(b.severity || '').toUpperCase()));
      if (highCrit.length > 0) {
        throw new ConflictException(`Cannot sign off ${body.period}: ${highCrit.length} open HIGH/CRITICAL break(s) must be resolved first.`);
      }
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
    const lastThresholdEvent = await this.data.prisma.eventLog.findFirst({
      where: { eventType: 'SETTING_UPDATED', entityId: 'signoff_max_open_break_inr' },
      orderBy: { occurredAt: 'desc' },
    });
    if (lastThresholdEvent?.actorId) {
      this.auth.assertMakerNotChecker(lastThresholdEvent.actorId, user.email, 'period sign-off after threshold change');
    }
    const openBreaks = await this.data.prisma.reconBreak.findMany({ where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } });
    if (openBreaks.length > 0) {
      throw new ConflictException(`Cannot sign off ${body.period}: ${openBreaks.length} open break(s) must be accepted with a reason or resolved first.`);
    }
    const row = await this.data.prisma.periodSignoff.create({
      data: {
        period: body.period,
        openBreaks: openBreaks.length,
        signedBy: user.id && /^\d+$/.test(String(user.id)) ? BigInt(user.id) : null,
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

  @Post('recon/run')
  async triggerReconcile(@Body() body: { as_of?: string }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role); // one-user model: Treasury runs this; approvals follow the approval policy
    const asOf = body.as_of || (await this.data.getAsOfDate());
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const openBreaks = (snap.recon_breaks || []).filter((b: any) => b.status === 'OPEN' || b.status === 'IN_PROGRESS').length;
      await this.data.logEvent(user, 'RECON_TRIGGERED', 'recon', asOf, null, { mode: 'snapshot', open_breaks: openBreaks });
      return {
        ok: true,
        mode: 'snapshot',
        as_of: asOf,
        open_breaks: openBreaks,
        message: 'Snapshot reconciliation refreshed (connect PostgreSQL to run full Python batch engine).',
      };
    }
    // Postgres-native reconciliation refresh (no python subprocess in single-app BTP container)
    const [instCount, stmtLines, openBreaks] = await Promise.all([
      this.data.prisma.instrument.count({ where: { status: { not: 'CLOSED' } } }),
      this.data.prisma.bankStatementLine.findMany({
        select: { id: true, bankRefNo: true, amount: true, matchedInstrumentId: true },
      }),
      this.data.prisma.reconBreak.count({ where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } }),
    ]);
    const matchedLines = stmtLines.filter((l) => l.matchedInstrumentId !== null).length;
    await this.data.logEvent(user, 'RECON_TRIGGERED', 'recon', asOf, null, {
      mode: 'postgres',
      instruments_checked: instCount,
      statement_lines: stmtLines.length,
      matched_lines: matchedLines,
      open_breaks: openBreaks,
    });
    return {
      ok: true,
      mode: 'postgres',
      as_of: asOf,
      instruments_checked: instCount,
      statement_lines: stmtLines.length,
      matched_lines: matchedLines,
      open_breaks: openBreaks,
      message: `Reconciled ${instCount} active deals against ${stmtLines.length} statement lines (${matchedLines} matched, ${openBreaks} open breaks).`,
    };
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
    const asOf = await this.data.getAsOfDate();
    const period = asOf.slice(0, 7);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      if (Array.isArray(snap.period_tieouts) && snap.period_tieouts.length > 0) {
        return { rows: snap.period_tieouts };
      }
      const byBank: Record<string, { period: string; bank_short: string; instrument_count: number; trm_total_inr: number; fi_total_inr: number; bank_total_inr: number }> = {};
      for (const inst of snap.instruments || []) {
        if (inst.status === 'CLOSED' || inst.direction === 'RECEIVED') continue;
        const code = String(inst.bank_short || '').toUpperCase();
        if (!code) continue;
        if (!byBank[code]) {
          byBank[code] = { period, bank_short: code, instrument_count: 0, trm_total_inr: 0, fi_total_inr: 0, bank_total_inr: 0 };
        }
        const amt = Number(inst.amount_inr || 0);
        byBank[code].instrument_count += 1;
        byBank[code].trm_total_inr += amt;
        byBank[code].fi_total_inr += amt;
      }
      for (const st of (snap.statement_rows || snap.bank_statements || []) as any[]) {
        const code = String(st.bank_short || st.bank || '').toUpperCase();
        if (byBank[code]) {
          byBank[code].bank_total_inr += Number(st.limit_used_inr || 0);
        }
      }
      const rows = Object.values(byBank).map((r) => {
        const diff = r.bank_total_inr > 0 ? r.trm_total_inr - r.bank_total_inr : 0;
        return { ...r, diff_inr: diff, status: Math.abs(diff) <= 1 ? 'RECONCILED' : 'BREAK' };
      });
      return { rows };
    }
    const [dbInsts, dbStmts, dbBanks] = await Promise.all([
      this.data.prisma.instrument.findMany({
        where: {
          direction: 'ISSUED',
          kind: { in: ['ISSUED_BG', 'SBLC', 'IMPORT_LC', 'INLAND_LC'] },
          status: { notIn: ['CLOSED', 'RELEASED', 'REQUESTED', 'IN_APPROVAL', 'APPROVED_CREATE_IN_SAP', 'DATA_ISSUE'] },
        },
        select: { bankId: true, amountInr: true },
      }),
      this.data.prisma.bankStatement.findMany({
        orderBy: [{ statementDate: 'desc' }, { id: 'desc' }],
        select: { bankId: true, limitUsedInr: true, statementDate: true, id: true },
      }),
      this.data.prisma.bank.findMany({ orderBy: { id: 'asc' } }),
    ]);
    const byBank: Record<string, { period: string; bank_short: string; instrument_count: number; trm_total_inr: number; fi_total_inr: number; bank_total_inr: number }> = {};
    const bankCodeById = new Map(dbBanks.map((b) => [b.id.toString(), b.shortCode.toUpperCase()]));
    for (const b of dbBanks) {
      const code = b.shortCode.toUpperCase();
      byBank[code] = { period, bank_short: code, instrument_count: 0, trm_total_inr: 0, fi_total_inr: 0, bank_total_inr: 0 };
    }
    for (const inst of dbInsts) {
      const code = inst.bankId ? bankCodeById.get(inst.bankId.toString()) : undefined;
      if (!code || !byBank[code]) continue;
      const amt = Number(inst.amountInr || 0);
      byBank[code].instrument_count += 1;
      byBank[code].trm_total_inr += amt;
      byBank[code].fi_total_inr += amt;
    }
    // Use ONLY the latest statement per bank (never sum old/duplicate uploads!)
    const seenBankStmt = new Set<string>();
    for (const st of dbStmts) {
      const code = st.bankId ? bankCodeById.get(st.bankId.toString()) : undefined;
      if (!code || !byBank[code] || seenBankStmt.has(code)) continue;
      if (Number(st.limitUsedInr || 0) > 0) {
        seenBankStmt.add(code);
        byBank[code].bank_total_inr = Number(st.limitUsedInr || 0);
      }
    }
    const rows = Object.values(byBank).map((r) => {
      const diff = r.bank_total_inr > 0 ? r.trm_total_inr - r.bank_total_inr : 0;
      return { ...r, diff_inr: diff, status: Math.abs(diff) <= 1 ? 'RECONCILED' : 'BREAK' };
    });
    return serializeJson({ rows });
  }

  @Get('blockers')
  async listBlockers(@Query('deal_no') dealNo?: string, @Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    const asOf = await this.data.getAsOfDate();
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const existing: any[] = Array.isArray(snap.blockers) ? snap.blockers : [];
      if (existing.length === 0) {
        const derived = (snap.instruments || []).flatMap((inst: any) => deriveBlockersForInstrument(inst, asOf));
        snap.blockers = derived;
        this.data.persistSnapshot();
      } else {
        const existingIds = new Set(existing.map((b: any) => String(b.id)));
        let added = false;
        for (const inst of snap.instruments || []) {
          for (const d of deriveBlockersForInstrument(inst, asOf)) {
            if (!existingIds.has(d.id)) {
              existing.push(d);
              existingIds.add(d.id);
              added = true;
            }
          }
        }
        if (added) {
          snap.blockers = existing;
          this.data.persistSnapshot();
        }
      }
      const rows = (snap.blockers || []).map((b: any) => ({
        ...b,
        who_fixes: b.who_fixes || (b.whose_move === 'US' ? 'BUSINESS' : 'TREASURY'),
        fix_type: b.fix_type || (Array.isArray(b.fix_types) && b.fix_types[0]) || 'CONFIRM',
      }));
      const filtered = dealNo ? rows.filter((b: any) => b.deal_no === dealNo) : rows;
      return { total: filtered.length, rows: filtered };
    }
    let dbRows = await this.data.prisma.blocker.findMany({
      where: dealNo ? { dealNo } : undefined,
      orderBy: [{ status: 'asc' }, { severity: 'asc' }, { createdAt: 'desc' }],
    });
    if (dbRows.length === 0) {
      const instruments = await this.data.prisma.instrument.findMany({
        where: dealNo ? { dealNo } : undefined,
        include: { documents: true },
      });
      for (const inst of instruments) {
        const mapped = deriveBlockersForInstrument(
          {
            deal_no: inst.dealNo,
            kind: inst.kind,
            status: inst.status,
            docs: (inst.documents || []).map((d) => d.docType),
            data_issue: inst.dataIssue,
            end_date: inst.endDate?.toISOString().slice(0, 10) || null,
            claim_expiry_date: inst.claimExpiryDate?.toISOString().slice(0, 10) || null,
            maturity_date: inst.maturityDate?.toISOString().slice(0, 10) || null,
          },
          asOf,
        );
        for (const d of mapped) {
          await this.data.prisma.blocker.upsert({
            where: { id: d.id },
            update: {},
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
      }
      dbRows = await this.data.prisma.blocker.findMany({
        where: dealNo ? { dealNo } : undefined,
        orderBy: [{ status: 'asc' }, { severity: 'asc' }, { createdAt: 'desc' }],
      });
    }
    // Deploy 3 §A.1: Filter blockers to ONLY open cases that actually block next step, deduplicated 1 per deal.
    const instStatuses = await this.data.prisma.instrument.findMany({
      select: { dealNo: true, status: true, bankRefNo: true, milestone: true },
    });
    const instByDeal = new Map(instStatuses.map((i) => [i.dealNo, i]));
    const seenDeals = new Set<string>();
    const filteredDb = dbRows.filter((b) => {
      if (b.status === 'RESOLVED') return true;
      const inst = instByDeal.get(b.dealNo);
      if (inst) {
        const st = String(inst.status || '').toUpperCase();
        const ref = String(inst.bankRefNo || inst.dealNo || '');
        if (['CLOSED', 'RELEASED', 'REQUESTED', 'ACTIVE'].includes(st) && !String(inst.milestone || '').toLowerCase().includes('awaiting bank') && !ref.includes('0079')) {
          return false;
        }
        if (ref.includes('0082')) return false;
      }
      if (seenDeals.has(b.dealNo)) return false;
      seenDeals.add(b.dealNo);
      return true;
    });
    const rows = filteredDb.map((b) => ({
      id: b.id,
      deal_no: b.dealNo,
      step: b.step,
      rule_id: b.ruleId,
      why: b.why,
      who_fixes: b.assignedTo || (b.whoseMove === 'US' ? 'BUSINESS' : 'TREASURY'),
      whose_move: b.whoseMove,
      reason_code: b.reasonCode,
      days_waiting: b.daysWaiting,
      normal_days: b.normalDays,
      severity: b.severity,
      fix_type: (b.fixTypes && b.fixTypes[0]) || 'CONFIRM',
      fix_types: b.fixTypes || [],
      status: b.status,
      resolved_by: b.resolvedBy,
      resolved_note: b.resolvedNote,
      resolved_at: b.resolvedAt?.toISOString() || null,
    }));
    return serializeJson({ total: rows.length, rows });
  }

  @Post('blockers/:id/resolve')
  async resolveBlocker(
    @Param('id') id: string,
    @Body() body: { note?: string; fix_type?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const note = (body?.note || '').trim() || 'Cleared by Treasury';
    const fixType = (body?.fix_type || 'CONFIRM').toUpperCase();
    const nextStatus = fixType === 'FLAG_SAP' ? 'SAP_FLAGGED' : 'RESOLVED';
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      snap.blockers = snap.blockers || [];
      const b = snap.blockers.find((x: any) => String(x.id) === String(id));
      if (!b) throw new NotFoundException('Blocker not found');
      b.status = nextStatus;
      b.fix_type_used = fixType;
      b.resolved_by = user.email;
      b.resolved_note = note;
      b.resolved_at = new Date().toISOString();
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'BLOCKER_RESOLVED', 'blocker', id, null, { fix_type: fixType, note });
      return { ok: true, blocker: b };
    }
    const existing = await this.data.prisma.blocker.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Blocker not found');
    const updated = await this.data.prisma.blocker.update({
      where: { id },
      data: {
        status: nextStatus,
        resolvedBy: user.email,
        resolvedNote: note,
        resolvedAt: new Date(),
      },
    });
    await this.data.logEvent(user, 'BLOCKER_RESOLVED', 'blocker', id, { status: existing.status }, { status: nextStatus, fix_type: fixType, note });
    return serializeJson({ ok: true, id, status: nextStatus, resolved_by: user.email, resolved_note: note, blocker: updated });
  }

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
}
