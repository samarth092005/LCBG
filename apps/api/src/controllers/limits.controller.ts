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

@ApiTags('Limits')
@Controller()
export class LimitsController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
    private readonly ai: AiService,
    private readonly auth: AuthService,
  ) {}

  @Get('limits')
  async getLimits() {
    const asOf = await this.data.getAsOfDate();
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const stats: Record<string, { open_count: number; overdue_count: number; margin_fd_inr: number; charges_paid_inr: number; wasted_commission_inr: number }> = {};
      for (const inst of snap.instruments || []) {
        if (inst.status === 'CLOSED' || String(inst.direction || '').toUpperCase() === 'RECEIVED') continue;
        const code = String(inst.bank_short || '').toUpperCase();
        if (!code) continue;
        if (!stats[code]) {
          stats[code] = { open_count: 0, overdue_count: 0, margin_fd_inr: 0, charges_paid_inr: 0, wasted_commission_inr: 0 };
        }
        stats[code].open_count += 1;
        if (inst.status === 'OVERDUE_FOR_CLOSURE' || inst.status === 'READY_TO_CLOSE') stats[code].overdue_count += 1;
        stats[code].margin_fd_inr += Number(inst.required_margin_inr || 0);
        stats[code].charges_paid_inr += Number(inst.commission_paid_inr || inst.charges_paid_inr || inst.commission_to_date || 0);
        // #33: Match /overview KPI — count avoidable commission only on OVERDUE_FOR_CLOSURE instruments
        if (inst.status === 'OVERDUE_FOR_CLOSURE') {
          stats[code].wasted_commission_inr += Number(inst.commission_wasted_to_date || 0);
        }
      }
      return { asOf, banks: snap.banks || [], limits: snap.bank_limits || [], bank_stats: stats };
    }
    const banks = await this.data.prisma.bank.findMany({ orderBy: { id: 'asc' } });
    const latestSnap = await this.data.prisma.limitSnapshot.findFirst({ orderBy: { asOf: 'desc' } });
    const snaps = latestSnap
      ? await this.data.prisma.limitSnapshot.findMany({ where: { asOf: latestSnap.asOf }, include: { bank: true } })
      : [];
    // Deploy 1 review fix #4: Count ACTIVE, AMENDED, EXTENDED, REDUCED, UTILISED, INVOKED, EXPIRED (still at bank),
    // ISSUED_AWAITING_ADVICE, IMPORTED_CHECKING. Exclude CLOSED, RELEASED, RECEIVED_BG, EXPORT_LC, and unissued requests.
    const PENDING_STATUSES = ['REQUESTED', 'IN_APPROVAL', 'APPROVED_CREATE_IN_SAP'];
    const allIssued = await this.data.prisma.instrument.findMany({
      where: {
        direction: 'ISSUED',
        kind: { in: ['ISSUED_BG', 'SBLC', 'IMPORT_LC', 'INLAND_LC'] },
        status: { notIn: ['CLOSED', 'RELEASED'] },
      },
      include: { bank: true, flows: true },
    });
    const usedByBankBucket: Record<string, number> = {};
    const pendingByBankBucket: Record<string, number> = {};
    const stats: Record<string, { open_count: number; overdue_count: number; margin_fd_inr: number; charges_paid_inr: number; wasted_commission_inr: number; pending_inr: number }> = {};
    for (const inst of allIssued) {
      const code = String(inst.bank?.shortCode || '').toUpperCase();
      if (!code) continue;
      const amt = Number(inst.amountInr || inst.amount || 0);
      const isLc = String(inst.kind || '').toUpperCase().includes('LC') && String(inst.kind || '').toUpperCase() !== 'SBLC';
      const bucket = isLc ? 'LC' : 'BG';
      if (!stats[code]) {
        stats[code] = { open_count: 0, overdue_count: 0, margin_fd_inr: 0, charges_paid_inr: 0, wasted_commission_inr: 0, pending_inr: 0 };
      }
      if (PENDING_STATUSES.includes(String(inst.status || '').toUpperCase())) {
        pendingByBankBucket[`${code}:${bucket}`] = (pendingByBankBucket[`${code}:${bucket}`] || 0) + amt;
        pendingByBankBucket[`${code}:TOTAL`] = (pendingByBankBucket[`${code}:TOTAL`] || 0) + amt;
        stats[code].pending_inr += amt;
        continue;
      }
      usedByBankBucket[`${code}:${bucket}`] = (usedByBankBucket[`${code}:${bucket}`] || 0) + amt;
      usedByBankBucket[`${code}:TOTAL`] = (usedByBankBucket[`${code}:TOTAL`] || 0) + amt;
      stats[code].open_count += 1;
      const flagLow = String(inst.milestone || '').toLowerCase();
      if (flagLow.includes('overdue') || flagLow.includes('past claim') || String(inst.status).toUpperCase() === 'EXPIRED') {
        stats[code].overdue_count += 1;
      }
      const marginNet = (inst.flows || [])
        .filter((f) => String(f.category || '').toUpperCase().startsWith('MARGIN'))
        .reduce((a, f) => a + Number(f.amountInr || f.amount || 0), 0);
      const commPaid = (inst.flows || [])
        .filter((f) => String(f.category || '').toUpperCase() === 'COMMISSION')
        .reduce((a, f) => a + Number(f.amountInr || f.amount || 0), 0);
      stats[code].margin_fd_inr += Math.max(0, Math.round(marginNet || Number(inst.requiredMarginInr || 0)));
      stats[code].charges_paid_inr += Math.round(commPaid);
    }
    return serializeJson({
      asOf,
      banks: banks.map((b) => ({ id: Number(b.id), short_code: b.shortCode, name: b.name })),
      limits: snaps.map((s) => {
        const code = String(s.bank?.shortCode || '').toUpperCase();
        const ltype = String(s.limitType || 'TOTAL').toUpperCase();
        const sanctioned = Number(s.sanctionedInr || 0);
        const liveUsed = usedByBankBucket[`${code}:${ltype}`] ?? 0;
        const pendingInr = pendingByBankBucket[`${code}:${ltype}`] ?? 0;
        const headroom = sanctioned - liveUsed;
        const utilPct = sanctioned > 0 ? Math.round((liveUsed / sanctioned) * 1000) / 10 : 0;
        return {
          bank_id: Number(s.bankId),
          bank_short: s.bank?.shortCode,
          limit_type: s.limitType,
          sanctioned_inr: sanctioned,
          used_inr: liveUsed,
          pending_inr: pendingInr,
          headroom_inr: headroom,
          utilisation_pct: utilPct,
        };
      }),
      bank_stats: stats,
    });
  }

  @Post('limits/what-if')
  async whatIf(@Body() body: { bankId?: number; bank_id?: number; type: 'LC' | 'BG'; amountInr?: number; amount_inr?: number }) {
    const bankIdNum = Number(body.bankId ?? body.bank_id);
    const reqAmt = Number(body.amountInr ?? body.amount_inr ?? 0);
    if (!Number.isFinite(bankIdNum) || bankIdNum <= 0) {
      throw new BadRequestException('Valid bankId (or bank_id) is required.');
    }
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const limits: any[] = snap.bank_limits || [];
      const sub = limits.find((l) => Number(l.bank_id) === bankIdNum && l.limit_type === body.type);
      const tot = limits.find((l) => Number(l.bank_id) === bankIdNum && l.limit_type === 'TOTAL');
      const req = reqAmt;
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

  @Get('facility-limits')
  async listFacilityLimits() {
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      return { rows: snap.bank_limits || [] };
    }
    const rows = await this.data.prisma.facilityLimit.findMany({ include: { bank: true }, orderBy: [{ bankId: 'asc' }, { limitType: 'asc' }] });
    return serializeJson({ rows });
  }

  @Post('facility-limits')
  async upsertFacilityLimit(@Body() body: any, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    if (normalizeRole(user.role) !== 'APPROVER') {
      throw new ForbiddenException('Only APPROVER can edit facility limits');
    }
    const sanctionedInr = Number(body.sanctioned_inr || 0);
    if (!Number.isFinite(sanctionedInr) || sanctionedInr <= 0) {
      throw new BadRequestException('sanctioned_inr must be a positive number.');
    }
    const limitType = String(body.limit_type || 'TOTAL').toUpperCase();
    if (!['TOTAL', 'BG', 'LC'].includes(limitType)) {
      throw new BadRequestException('limit_type must be TOTAL, BG, or LC.');
    }

    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const banks: any[] = snap.banks || [];
      const bankShort = String(body.bank_short || '').toUpperCase();
      const bankObj =
        banks.find((b) => body.bank_id !== undefined && Number(b.id) === Number(body.bank_id)) ||
        banks.find((b) => String(b.short_code || '').toUpperCase() === bankShort);
      if (!bankObj) {
        throw new BadRequestException(`Unknown bank (${body.bank_short || body.bank_id || 'missing'}).`);
      }
      const limits: any[] = snap.bank_limits || [];
      let row = limits.find(
        (l) => Number(l.bank_id) === Number(bankObj.id) && String(l.limit_type || '').toUpperCase() === limitType,
      );
      const prev = row
        ? { sanctioned_inr: row.sanctioned_inr, headroom_inr: row.headroom_inr, utilisation_pct: row.utilisation_pct }
        : null;
      if (!row) {
        row = {
          bank_id: bankObj.id,
          bank_short: bankObj.short_code,
          limit_type: limitType,
          sanctioned_inr: sanctionedInr,
          used_inr: 0,
          headroom_inr: sanctionedInr,
          utilisation_pct: 0,
        };
        limits.push(row);
        snap.bank_limits = limits;
      } else {
        const used = Number(row.used_inr || 0);
        row.sanctioned_inr = sanctionedInr;
        row.headroom_inr = sanctionedInr - used;
        row.utilisation_pct = sanctionedInr > 0 ? Math.round((used / sanctionedInr) * 1000) / 10 : 0;
      }
      if (body.margin_pct !== undefined && body.margin_pct !== null && body.margin_pct !== '') {
        row.margin_pct = Number(body.margin_pct);
      }
      if (body.commission_rate !== undefined && body.commission_rate !== null && body.commission_rate !== '') {
        row.commission_rate = Number(body.commission_rate);
      }
      if (body.valid_to) {
        row.valid_to = String(body.valid_to).slice(0, 10);
      }
      if (body.sanction_ref !== undefined && String(body.sanction_ref).trim() !== '') {
        row.sanction_ref = String(body.sanction_ref).trim();
      }
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'FACILITY_LIMIT_UPDATED', 'facility_limit', `${bankObj.short_code}-${limitType}`, prev, {
        bank_id: bankObj.id,
        bank_short: bankObj.short_code,
        limit_type: limitType,
        sanctioned_inr: sanctionedInr,
        headroom_inr: row.headroom_inr,
        utilisation_pct: row.utilisation_pct,
      });
      const bankLimits = limits.filter((l) => Number(l.bank_id) === Number(bankObj.id));
      const bgSan = Number(bankLimits.find((l) => l.limit_type === 'BG')?.sanctioned_inr || 0);
      const lcSan = Number(bankLimits.find((l) => l.limit_type === 'LC')?.sanctioned_inr || 0);
      const totSan = Number(bankLimits.find((l) => l.limit_type === 'TOTAL')?.sanctioned_inr || 0);
      const warnings: string[] = [];
      if (Number(row.headroom_inr) < 0) warnings.push(`Headroom is negative (${row.headroom_inr} INR).`);
      if (totSan > 0 && bgSan + lcSan > totSan) warnings.push(`Combined BG + LC (${bgSan + lcSan}) exceeds TOTAL (${totSan}).`);
      return { ok: true, persisted: 'snapshot', row, warnings };
    }

    let bankId: bigint;
    if (body.bank_id !== undefined && body.bank_id !== null && String(body.bank_id).trim() !== '') {
      bankId = BigInt(body.bank_id);
    } else if (body.bank_short) {
      const bank = await this.data.prisma.bank.findFirst({ where: { shortCode: String(body.bank_short).toUpperCase() } });
      if (!bank) throw new BadRequestException(`Unknown bank: ${body.bank_short}`);
      bankId = bank.id;
    } else {
      throw new BadRequestException('bank_id or bank_short is required.');
    }

    const row = await this.data.prisma.facilityLimit.create({
      data: {
        bankId,
        limitType,
        sanctionedInr,
        interchangeable: Boolean(body.interchangeable),
        marginPct: body.margin_pct ?? null,
        commissionRate: body.commission_rate ?? null,
        validFrom: body.valid_from ? new Date(body.valid_from) : new Date(),
        validTo: body.valid_to ? new Date(body.valid_to) : null,
        sanctionRef: body.sanction_ref || null,
        updatedBy: user.email,
      },
    });
    const latestSnap = await this.data.prisma.limitSnapshot.findFirst({ orderBy: { asOf: 'desc' } });
    if (latestSnap) {
      const existingSnap = await this.data.prisma.limitSnapshot.findFirst({
        where: { asOf: latestSnap.asOf, bankId, limitType },
      });
      if (existingSnap) {
        const used = Number(existingSnap.usedInr || 0);
        await this.data.prisma.limitSnapshot.update({
          where: { id: existingSnap.id },
          data: {
            sanctionedInr,
            headroomInr: sanctionedInr - used,
            utilisationPct: sanctionedInr > 0 ? Math.round((used / sanctionedInr) * 1000) / 10 : 0,
          },
        });
      }
    }
    await this.data.logEvent(user, 'FACILITY_LIMIT_CREATED', 'facility_limit', row.id.toString(), null, body);
    return serializeJson(row);
  }
}
