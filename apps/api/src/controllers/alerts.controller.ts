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
import { AlertDecisionDto } from '../dto/write-endpoints.dto';
import { renderDraftLetter } from '../mail/templates';
import { REPORTS_CATALOG, ReportsService, toCsv, toPdfBuffer, toXlsxBuffer } from '../reports.service';

const execFileAsync = promisify(execFile);

@ApiTags('Alerts')
@Controller()
export class AlertsController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
    private readonly ai: AiService,
    private readonly auth: AuthService,
  ) {}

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
  async decideAlert(@Param('id') id: string, @Body() body: AlertDecisionDto, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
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
}
