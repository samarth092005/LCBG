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

  @Get('facility-limits')
  async listFacilityLimits() {
    const rows = await this.data.prisma.facilityLimit.findMany({ include: { bank: true }, orderBy: [{ bankId: 'asc' }, { limitType: 'asc' }] });
    return serializeJson({ rows });
  }

  @Post('facility-limits')
  async upsertFacilityLimit(@Body() body: any, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    if (normalizeRole(user.role) !== 'APPROVER') {
      throw new ForbiddenException('Only APPROVER can edit facility limits');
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
}
