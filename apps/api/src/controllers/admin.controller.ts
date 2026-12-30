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
import { PortalVsSapReconDto, RulesEvaluateDto, UpdateSettingDto } from '../dto/write-endpoints.dto';
import { EngineClientService } from '../engine-client.service';
import { renderDraftLetter } from '../mail/templates';
import { REPORTS_CATALOG, ReportsService, toCsv, toPdfBuffer, toXlsxBuffer } from '../reports.service';

const execFileAsync = promisify(execFile);

@ApiTags('Admin')
@Controller()
export class AdminController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
    private readonly ai: AiService,
    private readonly auth: AuthService,
    private readonly engine: EngineClientService,
  ) {}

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

  private static readonly ALLOWED_SETTING_KEYS = new Set([
    'signoff_max_open_break_inr',
    'dlp_days',
    'default_bg_margin_pct',
    'agents_enabled',
    'alert_expiry_days',
    'alert_claim_days',
    'recon_tolerance_inr',
  ]);

  @Put('admin/settings/:key')
  async updateSetting(@Param('key') key: string, @Body() body: UpdateSettingDto, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    this.auth.assertApprover(user.role, 'updating system settings');
    if (!AdminController.ALLOWED_SETTING_KEYS.has(key)) {
      throw new BadRequestException(`Setting key '${key}' is not in the allow-list.`);
    }
    const prev = await this.data.prisma.setting.findUnique({ where: { key } });
    const row = await this.data.prisma.setting.upsert({
      where: { key },
      update: { value: body.value, updatedBy: user.email, updatedAt: new Date() },
      create: { key, value: body.value, updatedBy: user.email },
    });
    await this.data.logEvent(user, 'SETTING_UPDATED', 'setting', key, prev?.value, body.value);
    return row;
  }

  /** AR-2 / AR-3: Canonical rule evaluation delegated to Python engine HTTP service. */
  @Post('admin/rules/evaluate')
  async evaluateRules(@Body() body: RulesEvaluateDto) {
    return this.engine.evaluateRules(body.kind, body.inputs);
  }

  /** N-09 / AR-3: Portal-vs-SAP closure drift check delegated to Python engine HTTP service. */
  @Post('admin/recon/portal-vs-sap')
  async checkPortalVsSap(@Body() body: PortalVsSapReconDto) {
    return this.engine.reconcilePortalVsSap(body.instruments);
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
    this.auth.assertApprover(user.role, 'running the data pipeline');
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

  @Post('simulator/generate')
  async runSimulator(@Body() body: { as_of_day?: number }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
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
}
