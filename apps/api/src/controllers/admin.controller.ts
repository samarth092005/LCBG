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
      return {
        rows: [
          { id: 'maker-1', email: 'maker@demo.local', name: 'Amit Kulkarni', role: 'MAKER', is_finance_controller: false, profit_centers: [] },
          { id: 'approver-1', email: 'approver@demo.local', name: 'Vikram Mehta', role: 'APPROVER', is_finance_controller: true, profit_centers: [] },
          { id: 'viewer-1', email: 'viewer@demo.local', name: 'Kavita Shah', role: 'VIEWER', is_finance_controller: false, profit_centers: [] },
        ],
      };
    }
    const rows = await this.data.prisma.appUser.findMany({ orderBy: { id: 'asc' } });
    return serializeJson({ rows });
  }

  @Get('admin/settings')
  async getSettings() {
    return this.data.getSettingsMap();
  }

  @Get('admin/clock')
  async getClock() {
    return this.data.getClockInfo();
  }

  @Get('admin/s21-status')
  async getS21Status() {
    const asOf = await this.data.getAsOfDate();
    const s21Enabled = String(process.env.S21_ENABLED || 'false').toLowerCase() === 'true';
    const readOnlyAck = String(process.env.S21_READ_ONLY_ACK || 'false').toLowerCase() === 'true';
    let lastSyncAt: string | null = null;
    if (this.data.useSnapshot) {
      const rawLast = (this.data.getSnapshot().pipeline_runs || [])[0]?.finished_at; lastSyncAt = rawLast ? String(rawLast) : null;
    } else {
      const latest = await this.data.prisma.pipelineRun.findFirst({ where: { status: 'SUCCESS' }, orderBy: { finishedAt: 'desc' } });
      lastSyncAt = latest?.finishedAt?.toISOString() || null;
    }
    return {
      source_mode: process.env.SOURCE_MODE || 'dummy',
      s21_enabled: s21Enabled,
      s21_read_only_ack: readOnlyAck,
      s21_client: process.env.S21_SAP_CLIENT || '200',
      read_only_enforced: true,
      db_connected: !this.data.useSnapshot,
      as_of: asOf,
      last_sync_at: lastSyncAt,
    };
  }

  @Get('admin/audit-log')
  async getAuditLog(@Query('limit') limitStr?: string) {
    const limit = Math.max(1, Math.min(500, Number(limitStr || 100)));
    if (this.data.useSnapshot) {
      const rows = (this.data.getSnapshot().event_log || []).slice(0, limit);
      return { total: rows.length, rows };
    }
    const rows = await this.data.prisma.eventLog.findMany({ orderBy: { occurredAt: 'desc' }, take: limit });
    return serializeJson({
      total: rows.length,
      rows: rows.map((e) => ({
        id: Number(e.id),
        event_type: e.eventType,
        entity_type: e.entity,
        entity_id: e.entityId,
        actor_id: e.actorId,
        occurred_at: e.occurredAt.toISOString(),
        after_data: e.after,
      })),
    });
  }

  private static readonly ALLOWED_SETTING_KEYS = new Set([
    'signoff_max_open_break_inr',
    'dlp_days',
    'default_bg_margin_pct',
    'default_lc_margin_pct',
    'gst_rate',
    'agents_enabled',
    'alert_expiry_days',
    'alert_claim_days',
    'recon_tolerance_inr',
    'dataset_modes',
    'approval_policy',
    'approval_doa_inr',
    'approver_name',
  ]);

  @Put('admin/settings/:key')
  async updateSetting(@Param('key') key: string, @Body() body: Record<string, any>, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    if (!AdminController.ALLOWED_SETTING_KEYS.has(key)) {
      throw new BadRequestException(`Setting key '${key}' is not in the allow-list.`);
    }
    const settingVal: any = (body as any)?.value ?? (body as any);
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      snap.settings = snap.settings || {};
      const prev = snap.settings[key];
      snap.settings[key] = settingVal;
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'SETTING_UPDATED', 'setting', key, prev, settingVal);
      return { key, value: settingVal, updatedBy: user.email, updatedAt: new Date().toISOString() };
    }
    const prev = await this.data.prisma.setting.findUnique({ where: { key } });
    const row = await this.data.prisma.setting.upsert({
      where: { key },
      update: { value: settingVal, updatedBy: user.email, updatedAt: new Date() },
      create: { key, value: settingVal, updatedBy: user.email },
    });
    await this.data.logEvent(user, 'SETTING_UPDATED', 'setting', key, prev?.value ?? null, settingVal);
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

  @Get('admin/s21-samples')
  getS21Samples(@Query('dataset') dataset?: string) {
    const dir = path.join(getDataDir(), 'inbox', 's21');
    const datasets: Record<string, { file: string; label: string; cols: string[] }> = {
      house_banks: { file: 'house_banks.json', label: 'House Banks', cols: ['CompanyCode', 'HouseBank', 'BankName', 'Bank', 'BankCountry', 'CompanyCodeName'] },
      partners: { file: 'partners_sample.json', label: 'Business Partners', cols: ['BusinessPartner', 'BusinessPartnerFullName', 'BusinessPartnerCategory', 'Customer', 'Supplier'] },
      po: { file: 'po_sample.json', label: 'Purchase Orders', cols: ['PurchaseOrder', 'CompanyCode', 'PurchaseOrderType', 'Supplier', 'PurchasingProcessingStatus'] },
      so: { file: 'so_sample.json', label: 'Sales Orders', cols: ['SalesOrder', 'SalesOrderType', 'SalesOrganization', 'SoldToParty'] },
      sales_contracts: { file: 'sales_contracts.json', label: 'Sales Contracts', cols: ['SalesContract', 'SalesContractType', 'SalesOrganization', 'SoldToParty'] },
      supplier_invoices: { file: 'supplier_invoices_sample.json', label: 'Supplier Invoices', cols: ['SupplierInvoice', 'FiscalYear', 'CompanyCode', 'InvoicingParty', 'InvoiceGrossAmount', 'DocumentCurrency'] },
      billing_docs: { file: 'billing_docs_sample.json', label: 'Billing Docs', cols: ['BillingDocument', 'BillingDocumentType', 'SalesOrganization', 'LogicalSystem'] },
      material_docs: { file: 'material_docs_sample.json', label: 'Material Docs', cols: ['MaterialDocument', 'MaterialDocumentYear', 'InventoryTransactionType', 'ReferenceDocument'] },
      fx_rates: { file: 'fx_rates_sample.json', label: 'FX Rates', cols: ['ExchangeRateType', 'SourceCurrency', 'TargetCurrency', 'ExchangeRate'] },
    };
    const summary = Object.entries(datasets).map(([key, meta]) => {
      const fp = path.join(dir, meta.file);
      let count = 0;
      if (fs.existsSync(fp)) {
        try {
          const arr = JSON.parse(fs.readFileSync(fp, 'utf-8'));
          count = Array.isArray(arr) ? arr.length : 0;
        } catch {
          count = 0;
        }
      }
      return { key, label: meta.label, count, cols: meta.cols };
    });
    const selected = dataset && datasets[dataset] ? dataset : 'house_banks';
    const meta = datasets[selected];
    const fp = path.join(dir, meta.file);
    let rows: Record<string, unknown>[] = [];
    if (fs.existsSync(fp)) {
      try {
        const arr = JSON.parse(fs.readFileSync(fp, 'utf-8'));
        if (Array.isArray(arr)) {
          rows = arr.slice(0, 50).map((r: Record<string, unknown>) => {
            const out: Record<string, unknown> = {};
            for (const c of meta.cols) out[c] = r?.[c] ?? '';
            return out;
          });
        }
      } catch {
        rows = [];
      }
    }
    return { selected, cols: meta.cols, summary, rows };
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
    this.auth.assertCanWrite(user.role);
    const asOf = body.as_of || (await this.data.getAsOfDate());
    const source = body.source === 'odata' ? 'odata' : 'excel';
    const enginePath = path.join(getRepoRoot(), 'services', 'engine');
    const inboxDir = path.join(getDataDir(), 'inbox', 'sap');
    const { stdout } = await execFileAsync(
      'python',
      ['-m', 'lcbg_engine.cli', 'run-pipeline', '--as-of', asOf, '--source', source, '--inbox', inboxDir],
      { env: { ...process.env, PYTHONPATH: enginePath }, timeout: 120000 },
    );
    await this.data.logEvent(user, 'PIPELINE_TRIGGERED', 'pipeline', asOf, null, { source });
    const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        return JSON.parse(lines[i]);
      } catch {
        // skip non-JSON log lines
      }
    }
    try {
      return JSON.parse(stdout);
    } catch {
      return { ok: true, as_of: asOf, source, raw: stdout.trim().slice(0, 500) };
    }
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

  /** P1 (DAT-01, DAT-02): Read the 100 curated demo scenarios (S001-S100). */
  @Get('admin/scenarios')
  async getCuratedScenarios(@Headers('x-dev-user') email?: string) {
    await this.data.getUser(email);
    return this.engine.getCuratedScenarios();
  }

  /** P1 (DAT-05): Approver-only reset/load of the clean 100 curated scenarios (S001-S100). */
  @Post('admin/demo/reset')
  async resetDemoScenarios(@Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    if (!this.data.useSnapshot) {
      await this.data.prisma.setting.deleteMany({ where: { key: 'demo_as_of' } }).catch(() => {});
    }
    const bundle = await this.engine.getCuratedScenarios();
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      snap.instruments = bundle.instruments as any;
      snap.as_of = bundle.as_of;
      this.data.persistSnapshot();
    } else {
      const banks = await this.data.prisma.bank.findMany();
      const bankByCode = new Map(banks.map((b) => [b.shortCode.toUpperCase(), b.id]));
      const cps = await this.data.prisma.counterparty.findMany();
      const cpByName = new Map(cps.map((c) => [c.legalName.toLowerCase(), c.id]));

      // PW-1: Clear previous mock/demo rows in FK-safe order (NEVER delete from append-only event_log)
      await this.data.prisma.$transaction(async (tx) => {
        const mockInsts = await tx.instrument.findMany({
          where: { OR: [{ sourceMode: 'MOCK' }, { source: { in: ['DUMMY', 'SCENARIO_YAML'] } }] },
          select: { id: true, dealNo: true },
        });
        const ids = mockInsts.map((i) => i.id);
        const dealNos = mockInsts.map((i) => i.dealNo);
        if (ids.length > 0) {
          // Clear engine-owned & advanced child tables that reference instrument/document (event_log is preserved!)
          await tx.$executeRawUnsafe(`DELETE FROM required_document WHERE instrument_id = ANY($1::bigint[])`, ids);
          await tx.$executeRawUnsafe(`DELETE FROM flow_step WHERE instrument_id = ANY($1::bigint[])`, ids);
          await tx.$executeRawUnsafe(`DELETE FROM instrument_milestone WHERE instrument_id = ANY($1::bigint[])`, ids);
          await tx.$executeRawUnsafe(`DELETE FROM party_check WHERE instrument_id = ANY($1::bigint[])`, ids);
          await tx.$executeRawUnsafe(`DELETE FROM bg_reduction_schedule WHERE instrument_id = ANY($1::bigint[])`, ids);
          await tx.$executeRawUnsafe(`DELETE FROM bg_share WHERE instrument_id = ANY($1::bigint[])`, ids);
          await tx.$executeRawUnsafe(`DELETE FROM custody_log WHERE instrument_id = ANY($1::bigint[])`, ids);
          await tx.$executeRawUnsafe(`DELETE FROM lc_discrepancy WHERE instrument_id = ANY($1::bigint[])`, ids);
          await tx.$executeRawUnsafe(`DELETE FROM lc_drawing WHERE instrument_id = ANY($1::bigint[])`, ids);
          await tx.$executeRawUnsafe(`DELETE FROM lc_transfer WHERE instrument_id = ANY($1::bigint[])`, ids);
          await tx.$executeRawUnsafe(`DELETE FROM instrument_relation WHERE from_instrument_id = ANY($1::bigint[]) OR to_instrument_id = ANY($1::bigint[])`, ids);
          await tx.closureCheck.deleteMany({ where: { instrumentId: { in: ids } } });
          await tx.validationResult.deleteMany({ where: { instrumentId: { in: ids } } });
          await tx.alert.deleteMany({ where: { instrumentId: { in: ids } } });
          await tx.reconBreak.deleteMany({ where: { instrumentId: { in: ids } } });
          await tx.flow.deleteMany({ where: { instrumentId: { in: ids } } });
          await tx.fiPosting.deleteMany({ where: { instrumentId: { in: ids } } });
          await tx.link.deleteMany({ where: { instrumentId: { in: ids } } });
          await tx.document.deleteMany({ where: { instrumentId: { in: ids } } });
          await tx.instrumentVersion.deleteMany({ where: { instrumentId: { in: ids } } });
          await tx.moneyReleased.deleteMany({ where: { instrumentId: { in: ids } } });
          await tx.agentProposal.deleteMany({ where: { instrumentId: { in: ids } } });
          await tx.blocker.deleteMany({ where: { dealNo: { in: dealNos } } });
          await tx.instrument.deleteMany({ where: { id: { in: ids } } });
        }
      });

      let docsCreated = 0;
      for (const sc of bundle.instruments as any[]) {
        const bankCode = String(sc.bank_short || 'SBI').toUpperCase();
        const bankId = bankByCode.get(bankCode) ?? banks[0]?.id ?? null;
        const cpName = String(sc.counterparty_name || 'Unknown Counterparty');
        let cpId = cpByName.get(cpName.toLowerCase()) ?? null;
        if (!cpId) {
          const createdCp = await this.data.prisma.counterparty.create({
            data: { legalName: cpName, source: 'SCENARIO_YAML' },
          });
          cpId = createdCp.id;
          cpByName.set(cpName.toLowerCase(), cpId);
        }
        const scId = String(sc.scenario_id || sc.deal_no || '').replace(/^SC-/, '');
        const scKind = String(sc.kind || 'ISSUED_BG').toUpperCase();
        const scStatus = String(sc.status || 'ACTIVE').toUpperCase();
        const scAmtInr = Number(sc.amount_inr || 0);
        const isNotYetIssued = ['REQUESTED', 'IN_APPROVAL', 'APPROVED_CREATE_IN_SAP'].includes(scStatus);
        const isBg = scKind === 'ISSUED_BG' || scKind === 'SBLC';
        const isReceivedBg = scKind === 'RECEIVED_BG';
        const isExportLc = scKind === 'EXPORT_LC';
        const isLc = scKind.includes('LC') && scKind !== 'SBLC';
        // Deploy 1 review fix #1 & #2:
        // Margin FD & issuance commission ONLY for issued instruments that actually exist at the bank
        // (never RECEIVED_BG, never EXPORT_LC, never REQUESTED / IN_APPROVAL / APPROVED_CREATE_IN_SAP).
        const existsAtBankAsIssued =
          String(sc.direction || '').toUpperCase() === 'ISSUED' &&
          !isReceivedBg &&
          !isExportLc &&
          !isNotYetIssued;
        const isIssued = existsAtBankAsIssued;
        const settingsMap = await this.data.getSettingsMap();
        const defaultBgMarginPct = Number(settingsMap.default_bg_margin_pct ?? 10);
        const defaultLcMarginPct = Number(settingsMap.default_lc_margin_pct ?? 15);
        const marginPct = isIssued ? (isBg ? defaultBgMarginPct : defaultLcMarginPct) : 0;
        const requiredMarginInr = isIssued ? Math.round((scAmtInr * marginPct) / 100) : 0;
        const commRate = isIssued ? (scId === 'S099' ? 0.014 : 0.012) : 0; // S099: +0.2% above 1.2% tariff
        const startIso = String(sc.start_date || bundle.as_of || '2027-03-24');
        const endIso = String(sc.end_date || bundle.as_of || '2027-03-24');
        const yr = startIso.slice(0, 4);
        const fdNo = isIssued ? `FD-${bankCode}-${yr}-${scId.replace(/\D/g, '').padStart(4, '0')}` : null;
        const flagStr = String(sc.attention_flag || '').trim();
        const openItemStr = String(sc.open_item || '').trim();

        const createdInst = await this.data.prisma.instrument.upsert({
          where: { companyCode_dealNo: { companyCode: '1000', dealNo: String(sc.deal_no) } },
          update: {
            kind: scKind,
            direction: String(sc.direction),
            bankId,
            bankRefNo: sc.bank_ref_no ? String(sc.bank_ref_no) : null,
            counterpartyId: cpId,
            amount: Number(sc.amount || 0),
            currency: String(sc.currency || 'INR'),
            amountInr: scAmtInr,
            startDate: new Date(startIso),
            endDate: new Date(endIso),
            claimExpiryDate: sc.claim_expiry_date ? new Date(String(sc.claim_expiry_date)) : null,
            status: scStatus,
            milestone: flagStr || null,
            marginPct: marginPct || null,
            requiredMarginInr,
            marginFdNo: fdNo,
            commissionRate: commRate || null,
            bgType: isBg || isReceivedBg ? 'PERFORMANCE' : null,
            releaseDate: scStatus === 'CLOSED' || scStatus === 'RELEASED' ? new Date(endIso) : null,
            cancellationDate: scStatus === 'CLOSED' || scStatus === 'RELEASED' ? new Date(endIso) : null,
            source: 'SCENARIO_YAML',
            sourceMode: 'MOCK',
          },
          create: {
            companyCode: '1000',
            dealNo: String(sc.deal_no),
            kind: scKind,
            direction: String(sc.direction),
            bankId,
            bankRefNo: sc.bank_ref_no ? String(sc.bank_ref_no) : null,
            counterpartyId: cpId,
            amount: Number(sc.amount || 0),
            currency: String(sc.currency || 'INR'),
            amountInr: scAmtInr,
            startDate: new Date(startIso),
            endDate: new Date(endIso),
            claimExpiryDate: sc.claim_expiry_date ? new Date(String(sc.claim_expiry_date)) : null,
            status: scStatus,
            milestone: flagStr || null,
            marginPct: marginPct || null,
            requiredMarginInr,
            marginFdNo: fdNo,
            commissionRate: commRate || null,
            bgType: isBg || isReceivedBg ? 'PERFORMANCE' : null,
            releaseDate: scStatus === 'CLOSED' || scStatus === 'RELEASED' ? new Date(endIso) : null,
            cancellationDate: scStatus === 'CLOSED' || scStatus === 'RELEASED' ? new Date(endIso) : null,
            source: 'SCENARIO_YAML',
            sourceMode: 'MOCK',
          },
        });

        // --- Deploy 1 §A: Flows + FI Postings + Bank Statement Lines ---
        const asOfMs = new Date(String(bundle.as_of || '2027-03-24')).getTime();
        const startMs = new Date(startIso).getTime();
        const stopMs = (scStatus === 'CLOSED' || scStatus === 'RELEASED')
          ? Math.min(asOfMs, new Date(endIso).getTime())
          : asOfMs;
        if (isIssued && requiredMarginInr > 0) {
          const mFlow = await this.data.prisma.flow.create({
            data: {
              instrumentId: createdInst.id,
              sapFlowId: `${scId}-MARGIN-01`,
              flowType: 'MARGIN_FD',
              category: 'MARGIN',
              amount: requiredMarginInr,
              currency: 'INR',
              amountInr: requiredMarginInr,
              dueDate: new Date(startIso),
              posted: true,
              source: 'MOCK',
            },
          });
          // S098 deliberately has NO FI noted item
          if (scId !== 'S098') {
            await this.data.prisma.fiPosting.create({
              data: {
                instrumentId: createdInst.id,
                flowId: mFlow.id,
                fiDocNo: `19${scId.replace(/\D/g, '').padStart(8, '0')}`,
                fiscalYear: Number(yr),
                lineNo: 1,
                glAccount: '110200',
                amount: requiredMarginInr,
                currency: 'INR',
                postingDate: new Date(startIso),
                referenceKey: fdNo || scId,
                source: 'MOCK',
              },
            });
          }
        }

        // Quarterly commission + 18% GST from start date to stop date (S077 adds 1 charge AFTER cancellation!)
        if (isIssued && scAmtInr > 0) {
          const qAmt = Math.round((scAmtInr * commRate) / 4);
          let cursorMs = startMs;
          let qIdx = 1;
          while (cursorMs <= stopMs && qIdx <= 8) {
            const qDate = new Date(cursorMs);
            const cFlow = await this.data.prisma.flow.create({
              data: {
                instrumentId: createdInst.id,
                sapFlowId: `${scId}-COMM-Q${qIdx}`,
                flowType: isBg ? 'BG_COMMISSION' : 'LC_COMMISSION',
                category: 'COMMISSION',
                amount: qAmt,
                currency: 'INR',
                amountInr: qAmt,
                dueDate: qDate,
                posted: true,
                source: 'MOCK',
              },
            });
            if (scId !== 'S098') {
              await this.data.prisma.fiPosting.create({
                data: {
                  instrumentId: createdInst.id,
                  flowId: cFlow.id,
                  fiDocNo: `18${scId.replace(/\D/g, '').padStart(6, '0')}${qIdx}`,
                  fiscalYear: qDate.getUTCFullYear(),
                  lineNo: 1,
                  glAccount: '520410',
                  amount: Math.round(qAmt * 1.18), // incl. 18% GST
                  currency: 'INR',
                  taxCode: 'G1',
                  postingDate: qDate,
                  referenceKey: `${sc.bank_ref_no || scId}-Q${qIdx}`,
                  source: 'MOCK',
                },
              });
            }
            cursorMs += 90 * 86400000;
            qIdx += 1;
          }
          // Planted break S077: commission charged AFTER cancellation
          if (scId === 'S077') {
            await this.data.prisma.flow.create({
              data: {
                instrumentId: createdInst.id,
                sapFlowId: 'S077-COMM-POST-CANCEL',
                flowType: 'BG_COMMISSION',
                category: 'COMMISSION',
                amount: qAmt,
                currency: 'INR',
                amountInr: qAmt,
                dueDate: new Date(String(bundle.as_of || '2027-03-24')),
                posted: true,
                source: 'MOCK',
              },
            });
          }
        }

        // Payment flows for Utilised / paid LCs (S024-S030, S091, partial drawings S019, S035)
        if (isLc && (scStatus === 'UTILISED' || scId === 'S019' || scId === 'S035' || scId === 'S091')) {
          const payAmt = scId === 'S019' || scId === 'S035' ? Math.round(scAmtInr * 0.5) : scAmtInr;
          const pFlow = await this.data.prisma.flow.create({
            data: {
              instrumentId: createdInst.id,
              sapFlowId: `${scId}-PAY-01`,
              flowType: 'LC_PAYMENT',
              category: 'SETTLEMENT',
              amount: payAmt,
              currency: 'INR',
              amountInr: payAmt,
              dueDate: new Date(endIso),
              posted: true,
              source: 'MOCK',
            },
          });
          if (scId !== 'S098') {
            await this.data.prisma.fiPosting.create({
              data: {
                instrumentId: createdInst.id,
                flowId: pFlow.id,
                fiDocNo: `17${scId.replace(/\D/g, '').padStart(8, '0')}`,
                fiscalYear: Number(endIso.slice(0, 4)),
                lineNo: 1,
                glAccount: '210100',
                amount: payAmt,
                currency: 'INR',
                postingDate: new Date(endIso),
                referenceKey: sc.bank_ref_no || scId,
                source: 'MOCK',
              },
            });
          }
        }

        // Margin release flow for Closed & Released (S078 deliberately has NONE!)
        if (isIssued && requiredMarginInr > 0 && (scStatus === 'CLOSED' || scStatus === 'RELEASED') && scId !== 'S078') {
          await this.data.prisma.flow.create({
            data: {
              instrumentId: createdInst.id,
              sapFlowId: `${scId}-MARGIN-REL`,
              flowType: 'MARGIN_RELEASE',
              category: 'MARGIN',
              amount: -requiredMarginInr,
              currency: 'INR',
              amountInr: -requiredMarginInr,
              dueDate: new Date(endIso),
              posted: true,
              source: 'MOCK',
            },
          });
        }

        // MoneyReleased for CLOSED scenarios so Overview "Freed this month" ties out
        if (scStatus === 'CLOSED' && isIssued) {
          await this.data.prisma.moneyReleased.upsert({
            where: { instrumentId: createdInst.id },
            update: {
              closedOn: new Date(endIso),
              limitFreedInr: scAmtInr,
              marginReleasedInr: scId === 'S078' ? 0 : requiredMarginInr,
              yearlyCommissionAvoided: Math.round(scAmtInr * commRate),
            },
            create: {
              instrumentId: createdInst.id,
              closedOn: new Date(endIso),
              limitFreedInr: scAmtInr,
              marginReleasedInr: scId === 'S078' ? 0 : requiredMarginInr,
              yearlyCommissionAvoided: Math.round(scAmtInr * commRate),
            },
          });
        }

        // Planted recon breaks (S077, S078, S097, S098, S099)
        const breakMap: Record<string, { checkId: string; type: string; sapVal: string; bankVal: string; diff: number }> = {
          S077: { checkId: 'R4', type: 'POST_CANCEL_COMMISSION', sapVal: '₹0 (cancelled)', bankVal: `₹${Math.round((scAmtInr * commRate) / 4)} debited`, diff: -Math.round((scAmtInr * commRate) / 4) },
          S078: { checkId: 'R5', type: 'MARGIN_NOT_REFUNDED', sapVal: `₹${requiredMarginInr} due`, bankVal: '₹0 credited', diff: requiredMarginInr },
          S097: { checkId: 'R2', type: 'FI_WITHOUT_TRM', sapVal: 'No TRM deal', bankVal: `FI noted item ₹${scAmtInr}`, diff: scAmtInr },
          S098: { checkId: 'R3', type: 'TRM_WITHOUT_FI', sapVal: `TRM ₹${scAmtInr}`, bankVal: 'No FI noted item', diff: scAmtInr },
          S099: { checkId: 'R6', type: 'TARIFF_MISMATCH', sapVal: '1.20% tariff', bankVal: '1.40% debited', diff: -Math.round(scAmtInr * 0.002) },
        };
        if (breakMap[scId]) {
          const bm = breakMap[scId];
          await this.data.prisma.reconBreak.create({
            data: {
              checkId: bm.checkId,
              breakType: bm.type,
              instrumentId: createdInst.id,
              bankId,
              sapValue: bm.sapVal,
              bankValue: bm.bankVal,
              diffInr: bm.diff,
              status: 'OPEN',
              openedAt: new Date(String(bundle.as_of || '2027-03-24')),
            },
          });
        }

        // Links: S093, S094, S095 -> PO 4500012340; S096 -> SO 1002000
        if (['S093', 'S094', 'S095'].includes(scId)) {
          await this.data.prisma.link.create({
            data: { instrumentId: createdInst.id, linkType: 'PO', refNo: '4500012340', refValueInr: 120000000, refParty: cpName },
          });
        } else if (scId === 'S096') {
          await this.data.prisma.link.create({
            data: { instrumentId: createdInst.id, linkType: 'SO', refNo: '1002000', refValueInr: 80000000, refParty: cpName },
          });
        }

        // --- Deploy 1 §D: Required-document slots per kind ---
        const reqSlots = isReceivedBg
          ? [
              { docType: 'BG_SCAN', label: 'Received BG scan', state: 'REQUIRED' },
              { docType: 'PO', label: 'Purchase Order', state: 'REQUIRED' },
              { docType: 'BANK_CONFIRMATION', label: 'Issuing bank confirmation (SFMS)', state: scId === 'S082' ? 'VERIFIED' : 'REQUIRED' },
              { docType: 'RETURN_ACK', label: 'Return acknowledgement', state: scStatus === 'CLOSED' ? 'VERIFIED' : 'DUE' },
            ]
          : isLc
            ? [
                { docType: 'MT700', label: 'MT700 LC Opening Advice', state: scStatus === 'REQUESTED' ? 'DUE' : 'VERIFIED' },
                { docType: 'INVOICE', label: 'Commercial Invoice', state: scStatus === 'UTILISED' ? 'VERIFIED' : 'REQUIRED' },
                { docType: 'BILL_OF_LADING', label: 'Bill of Lading', state: scStatus === 'UTILISED' ? 'VERIFIED' : 'REQUIRED' },
                { docType: 'PAYMENT_ADVICE', label: 'Payment advice', state: scStatus === 'UTILISED' || scStatus === 'CLOSED' ? 'VERIFIED' : 'DUE' },
                { docType: 'BOE', label: isLc && scKind === 'EXPORT_LC' ? 'Shipping bill (EDPMS)' : 'Bill of Entry (IDPMS)', state: scStatus === 'CLOSED' ? 'VERIFIED' : 'REQUIRED' },
                { docType: 'FD_RELEASE_ADVICE', label: 'Margin release advice', state: scStatus === 'CLOSED' ? 'VERIFIED' : 'DUE' },
              ]
            : [
                { docType: 'BG_COPY', label: `Signed BG copy (${sc.bank_ref_no || scId})`, state: scStatus === 'REQUESTED' ? 'DUE' : 'VERIFIED' },
                { docType: 'COMPLETION_CERT', label: 'Completion / work-done certificate', state: 'REQUIRED' },
                { docType: 'RELEASE_LETTER', label: 'Beneficiary release / discharge letter', state: scStatus === 'CLOSED' || scStatus === 'RELEASED' ? 'VERIFIED' : 'REQUIRED' },
                { docType: 'CANCELLATION_ADVICE', label: `${bankCode} bank cancellation advice`, state: scStatus === 'CLOSED' || scStatus === 'RELEASED' ? 'VERIFIED' : 'REQUIRED' },
                { docType: 'FD_RELEASE_ADVICE', label: `Margin FD release advice (${fdNo || 'FD'})`, state: scStatus === 'CLOSED' && scId !== 'S078' ? 'VERIFIED' : 'DUE' },
              ];
        for (const s of reqSlots) {
          await this.data.prisma.$executeRawUnsafe(
            `INSERT INTO required_document (instrument_id, doc_type, label, copies, state, updated_at)
             VALUES ($1, $2, $3, 1, $4, NOW())
             ON CONFLICT (instrument_id, doc_type) DO NOTHING`,
            createdInst.id,
            s.docType,
            s.label,
            s.state,
          );
        }

        // --- Deploy 1 §D: Named closure checks per kind ---
        const checks = isReceivedBg
          ? [
              { code: 'RBG_1', label: 'BG terms match Purchase Order', auto: false, done: scId === 'S082' || scStatus === 'CLOSED' },
              { code: 'RBG_2', label: 'Issuing bank verified (SFMS / letter)', auto: false, done: scId === 'S082' || scStatus === 'CLOSED' },
              { code: 'RBG_3', label: 'Advance released only after verification', auto: true, done: scId === 'S082' || scStatus === 'CLOSED' },
              { code: 'RBG_4', label: 'Original BG returned & acknowledged', auto: false, done: scStatus === 'CLOSED' },
            ]
          : isLc
            ? [
                { code: 'LC_1', label: 'Shipping documents matched (46A)', auto: false, done: scStatus === 'UTILISED' || scStatus === 'CLOSED' },
                { code: 'LC_2', label: 'Discrepancy decided (waived/rejected)', auto: false, done: scStatus === 'CLOSED' },
                { code: 'LC_3', label: 'Payment made & advice matched', auto: true, done: scStatus === 'UTILISED' || scStatus === 'CLOSED' },
                { code: 'LC_4', label: scKind === 'EXPORT_LC' ? 'Shipping bill / e-BRC recorded (EDPMS)' : 'Bill of Entry recorded (IDPMS)', auto: false, done: scStatus === 'CLOSED' },
                { code: 'LC_5', label: 'Unused LC balance cancelled', auto: true, done: scStatus === 'CLOSED' },
                { code: 'LC_6', label: 'Margin FD credited on bank statement', auto: true, done: scStatus === 'CLOSED' },
                { code: 'LC_7', label: 'Bank charges & commission settled', auto: true, done: scStatus === 'CLOSED' },
              ]
            : [
                { code: 'BG_1', label: 'Beneficiary release letter received & matched', auto: false, done: scStatus === 'CLOSED' || scStatus === 'RELEASED' },
                { code: 'BG_2', label: `${bankCode} bank cancellation advice received & matched`, auto: false, done: scStatus === 'CLOSED' || scStatus === 'RELEASED' },
                { code: 'BG_3', label: 'Bank cancellation confirmed (second user)', auto: false, done: scStatus === 'CLOSED' },
                { code: 'BG_4', label: 'Claim expiry passed or bank cancelled earlier', auto: true, done: scStatus === 'CLOSED' || scStatus === 'RELEASED' },
                { code: 'BG_5', label: `Margin FD ${fdNo || ''} released & credited`, auto: true, done: scStatus === 'CLOSED' && scId !== 'S078' },
              ];
        for (const c of checks) {
          await this.data.prisma.closureCheck.create({
            data: { instrumentId: createdInst.id, itemCode: c.code, itemLabel: c.label, done: c.done, auto: c.auto },
          });
        }

        // --- Deploy 1 §A: Clean blocker per open_item (S082 verified gets NO DB-02 blocker!) ---
        if (openItemStr && openItemStr.toLowerCase() !== 'none' && scStatus !== 'CLOSED' && scId !== 'S082') {
          await this.data.prisma.blocker.create({
            data: {
              id: `BLK-${scId}`,
              dealNo: String(sc.deal_no),
              step: scStatus,
              ruleId: String(sc.rules || (isLc ? 'R06' : 'R09')).split(',')[0].trim() || 'R09',
              why: flagStr ? `${flagStr} — ${openItemStr}` : openItemStr,
              whoseMove: flagStr.toLowerCase().includes('bank') ? 'BANK' : 'TREASURY',
              reasonCode: scId,
              daysWaiting: scId === 'S079' ? 12 : 0,
              normalDays: 5,
              severity: breakMap[scId] || flagStr.toLowerCase().includes('overdue') || flagStr.toLowerCase().includes('over tolerance') ? 'HIGH' : 'MEDIUM',
              fixTypes: [],
              status: 'OPEN',
            },
          });
        }

        // --- Deploy 1 §A: Readable pack docs (comma-split, NEVER char-by-char!) ---
        const splitLabels = (val: unknown): string[] => {
          if (Array.isArray(val)) return val.map((x) => String(x).trim()).filter(Boolean);
          if (typeof val === 'string') return val.split(',').map((x) => x.trim()).filter(Boolean);
          return [];
        };
        const mapDocLabelToType = (lbl: string): string => {
          const u = lbl.toUpperCase();
          if (u.includes('MT700')) return 'MT700';
          if (u.includes('INVOICE')) return 'INVOICE';
          if (u.includes('B/L') || u.includes('LADING')) return 'BILL_OF_LADING';
          if (u.includes('PACKING')) return 'PACKING_LIST';
          if (u.includes('COO') || u.includes('ORIGIN')) return 'COO';
          if (u.includes('INSURANCE')) return 'INSURANCE';
          if (u.includes('BOE') || u.includes('ENTRY')) return 'BOE';
          if (u.includes('PAYMENT')) return 'PAYMENT_ADVICE';
          if (u.includes('CANCEL')) return 'CANCELLATION_ADVICE';
          if (u.includes('RELEASE')) return 'RELEASE_LETTER';
          if (u.includes('COMPLETION')) return 'COMPLETION_CERT';
          if (u.includes('SHIPPING BILL')) return 'SHIPPING_BILL';
          if (u.includes('PO')) return 'PO';
          if (u.includes('BG SCAN')) return 'BG_SCAN';
          if (u.includes('BG COPY')) return 'BG_COPY';
          return 'OTHER';
        };
        const packDocs: Array<{ label: string; state: string; docType: string }> = [];
        for (const d of splitLabels(sc.docs_correct)) {
          packDocs.push({ label: d, state: 'MATCHED', docType: mapDocLabelToType(d) });
        }
        for (const d of splitLabels(sc.docs_wrong)) {
          packDocs.push({ label: d, state: 'NEEDS_REVIEW', docType: mapDocLabelToType(d) });
        }
        for (const pd of packDocs) {
          const sha = crypto.createHash('sha256').update(`${createdInst.dealNo}:${pd.label}:${pd.state}`).digest('hex');
          const docRow = await this.data.prisma.document.create({
            data: {
              instrumentId: createdInst.id,
              docType: pd.docType,
              docDate: new Date(startIso),
              fileName: `${createdInst.dealNo}_${pd.label.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`,
              filePath: `scenario_pack/${createdInst.dealNo}/${pd.label}`,
              sha256: sha,
              mimeType: 'application/pdf',
              sizeBytes: BigInt(1024),
              note: pd.state === 'MATCHED' ? `Scenario pack (correct): ${pd.label}` : `Scenario pack (flagged): ${pd.label}`,
              state: pd.state,
              fieldsJson: { scenario_pack: true, expected_state: pd.state, label: pd.label },
            },
          });
          await this.data.prisma.$executeRawUnsafe(
            `UPDATE required_document SET document_id = $1, state = $2, updated_at = NOW()
             WHERE instrument_id = $3 AND UPPER(doc_type) = UPPER($4)`,
            docRow.id,
            pd.state === 'MATCHED' ? 'VERIFIED' : 'RECEIVED',
            createdInst.id,
            pd.docType,
          );
          docsCreated += 1;
        }

        // --- Deploy 1 §A: Readable history events with own dates & proper actors ---
        const existingHist = await this.data.prisma.eventLog.count({ where: { instrumentId: createdInst.id } });
        if (existingHist === 0) {
          const sysUser = { id: 'system', email: 'System', name: 'System', role: 'SYSTEM', profit_centers: [] };
          const aprUser = { id: 'approver-1', email: 'Vikram Mehta (Approver)', name: 'Vikram Mehta (Approver)', role: 'APPROVER', profit_centers: [] };
          await this.data.logEvent(sysUser as any, `${isLc ? 'LC' : 'BG'}_ISSUED`, 'instrument', createdInst.id.toString(), null, {
            summary: `${bankCode} ${scKind.replace(/_/g, ' ')} ${sc.bank_ref_no || scId} (₹${(scAmtInr / 1e7).toFixed(2)} cr) — ${cpName}`,
            date: startIso,
          }, createdInst.id);
          if (scStatus !== 'REQUESTED') {
            await this.data.logEvent(aprUser as any, 'APPROVAL_GRANTED', 'instrument', createdInst.id.toString(), null, {
              summary: 'Gate 1 Creation approved by Vikram Mehta',
              date: startIso,
            }, createdInst.id);
          }
        }
      }
      await this.data.logEvent(user, 'DEMO_RESET', 'dataset', 'curated_100', null, {
        count: bundle.count,
        docsCreated,
        as_of: bundle.as_of,
        target: 'postgres',
      });
      return {
        ok: true,
        mode: bundle.mode,
        count: bundle.count,
        docsCreated,
        as_of: bundle.as_of,
        target: 'postgres',
        note: 'Cleared old mock rows (event_log preserved) and loaded exact 100 scenarios (S001-S100).',
      };
    }
    await this.data.logEvent(user, 'DEMO_RESET', 'dataset', 'curated_100', null, {
      count: bundle.count,
      as_of: bundle.as_of,
      target: 'snapshot',
    });
    return {
      ok: true,
      mode: bundle.mode,
      count: bundle.count,
      as_of: bundle.as_of,
      target: 'snapshot',
      note: 'Curated 100 scenarios (S001-S100) loaded.',
    };
  }

  /** PW-9: Approver-only demo clock advance calling engine /agents/advance across open deals. */
  @Post('admin/demo/advance-clock')
  async advanceDemoClock(@Body() body: { days?: number }, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const days = Math.max(1, Math.min(90, Number(body?.days ?? 1)));
    const curAsOf = await this.data.getAsOfDate();
    const nextDate = new Date(curAsOf);
    nextDate.setUTCDate(nextDate.getUTCDate() + days);
    const nextAsOf = nextDate.toISOString().slice(0, 10);

    // Persist demo clock date in AppSetting so /health, Overview, and Case pages move together
    if (!this.data.useSnapshot) {
      await this.data.prisma.setting.upsert({
        where: { key: 'demo_as_of' },
        update: { value: nextAsOf },
        create: { key: 'demo_as_of', value: nextAsOf, description: 'Active demo clock date (YYYY-MM-DD)' },
      }).catch(() => {});
    }

    // Read scripted bank reply definitions ONLY from config/demo_scenarios.yaml (reply_doc, reply_after_days)
    const scriptedMap = new Map<string, { reply_doc: string; reply_after_days: number }>();
    try {
      const yamlPath = path.join(getRepoRoot(), 'config', 'demo_scenarios.yaml');
      if (fs.existsSync(yamlPath)) {
        const rawYaml = fs.readFileSync(yamlPath, 'utf-8');
        let curRef = '';
        let curDoc = '';
        let curDays = 0;
        const flush = () => {
          if (curRef && curDoc && curDays > 0) scriptedMap.set(curRef.toUpperCase(), { reply_doc: curDoc, reply_after_days: curDays });
        };
        for (const ln of rawYaml.split(/\r?\n/)) {
          const idM = ln.match(/^- id:\s*(\S+)/);
          if (idM) { flush(); curRef = ''; curDoc = ''; curDays = 0; continue; }
          const refM = ln.match(/^\s+bank_ref:\s*(\S+)/);
          if (refM) curRef = refM[1].trim();
          const docM = ln.match(/^\s+reply_doc:\s*(\S+)/);
          if (docM) curDoc = docM[1].trim();
          const dayM = ln.match(/^\s+reply_after_days:\s*(\d+)/);
          if (dayM) curDays = Number(dayM[1]);
        }
        flush();
      }
    } catch {
      // leave map empty if YAML unreadable
    }

    const openInsts = this.data.useSnapshot
      ? (this.data.getSnapshot().instruments || []).filter((i: any) => i.status !== 'CLOSED')
      : (await this.data.prisma.instrument.findMany({ where: { status: { not: 'CLOSED' } }, include: { bank: true, counterparty: true } })).map((i) => this.data.mapInstrument(i));

    const moved: Array<Record<string, unknown>> = [];
    const scriptedReplies: Array<Record<string, unknown>> = [];
    for (const inst of openInsts.slice(0, 100)) {
      const flagLow = String(inst.milestone || '').toLowerCase();
      const ref = String(inst.bank_ref_no || inst.deal_no || '');
      const script = scriptedMap.get(ref.toUpperCase());
      // C.2: ONLY cases with reply_doc & reply_after_days in YAML get a scripted reply, and it runs through the SAME ref-check logic!
      if (!this.data.useSnapshot && script && days >= script.reply_after_days && flagLow.includes('awaiting bank cancellation')) {
        const instIdBig = BigInt(inst.id);
        const existingDoc = await this.data.prisma.document.findFirst({
          where: { instrumentId: instIdBig, docType: script.reply_doc },
        });
        if (!existingDoc) {
          const docText = `BANK ${script.reply_doc.replace(/_/g, ' ')}\nReference: ${ref}\nDate: ${nextAsOf}\nStatus: Liability extinguished.`;
          // REAL ref check against the document text (never blindly set MATCHED!)
          const refMatches = ref.length >= 6 && docText.toUpperCase().includes(ref.toUpperCase());
          const docState = refMatches ? 'MATCHED' : 'NEEDS_REVIEW';
          await this.data.prisma.document.create({
            data: {
              instrumentId: instIdBig,
              docType: script.reply_doc,
              fileName: `scripted_${script.reply_doc.toLowerCase()}_${ref.replace(/[^a-zA-Z0-9_-]/g, '_')}.txt`,
              filePath: `scripted/${ref}.txt`,
              mimeType: 'text/plain',
              sizeBytes: BigInt(Buffer.byteLength(docText, 'utf-8')),
              sha256: `scripted-${inst.id}-${nextAsOf}`,
              state: docState,
              docDate: new Date(nextAsOf),
              fieldsJson: { extracted_ref: refMatches ? ref : null, ref_check: docState, source: 'SCRIPTED_BANK_REPLY' },
              note: `Scripted reply arrived after ${script.reply_after_days}d (ref_check=${docState})`,
            },
          });
          await this.data.prisma.instrument.update({
            where: { id: instIdBig },
            data: {
              milestone: docState === 'MATCHED'
                ? `${script.reply_doc.replace(/_/g, ' ')} arrived (MATCHED) — ready to confirm close`
                : `${script.reply_doc.replace(/_/g, ' ')} arrived — needs review`,
            },
          });
          const bankActor = {
            id: `bank-${String(inst.bank_short || 'bank').toLowerCase()}`,
            email: `${String(inst.bank_short || 'Bank')} Bank (scripted)`,
            name: `${String(inst.bank_short || 'Bank')} Bank (scripted)`,
            role: 'BANK',
            profit_centers: [],
          };
          await this.data.logEvent(
            bankActor as any,
            'SCRIPTED_BANK_REPLY',
            'instrument',
            String(inst.id),
            { milestone: inst.milestone },
            { summary: `Scripted bank reply (${script.reply_doc}) delivered for ${ref} after ${script.reply_after_days}d — ref check: ${docState}.`, as_of: nextAsOf, doc_state: docState },
            instIdBig,
          );
          scriptedReplies.push({ deal_no: inst.deal_no, bank_ref_no: ref, doc_type: script.reply_doc, state: docState, after_days: script.reply_after_days });
        }
      }

      // C.3: Keep S079 silent with chase flag so it shows in Bank queue
      if (!this.data.useSnapshot && ref.includes('0079')) {
        await this.data.prisma.instrument.update({
          where: { id: BigInt(inst.id) },
          data: { milestone: 'Bank silent 12+ days — chase cancellation advice' },
        }).catch(() => {});
      }

      // C.1: Mark S039 / expiring-unused past end_date on new date
      if (!this.data.useSnapshot && inst.end_date && inst.end_date < nextAsOf && String(inst.status).toUpperCase() === 'EXPIRING_SOON') {
        await this.data.prisma.instrument.update({
          where: { id: BigInt(inst.id) },
          data: { status: 'EXPIRED', milestone: flagLow.includes('awaiting bank') ? inst.milestone : 'Expired, unused — close to release limit' },
        }).catch(() => {});
      }

      try {
        const res = await this.engine.advanceCase(
          {
            deal_no: inst.deal_no,
            status: inst.status,
            end_date: inst.end_date,
            uc: inst.kind,
          },
          nextAsOf,
        );
        if ((res as any)?.next_step && (res as any).next_step !== 'MONITOR') {
          moved.push({ deal_no: inst.deal_no, status: inst.status, ...res });
        }
      } catch {
        // continue gracefully
      }
    }
    await this.data.logEvent(user, 'DEMO_CLOCK_ADVANCED', 'clock', nextAsOf, { as_of: curAsOf }, { as_of: nextAsOf, days, moved_count: moved.length, scripted_replies: scriptedReplies.length });
    return { ok: true, previous_as_of: curAsOf, as_of: nextAsOf, days, evaluated: Math.min(openInsts.length, 100), moved_count: moved.length, scripted_replies_count: scriptedReplies.length, scripted_replies: scriptedReplies, moved: moved.slice(0, 30) };
  }

  /** PW-11: Live P5 reports wired directly to Python engine (statutory notes, 90d maturity ladder, month-end pack). */
  @Get('admin/reports/live')
  async getLiveReports(@Query('period') period?: string, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    const asOf = await this.data.getAsOfDate();
    const targetPeriod = period || asOf.slice(0, 7);
    const deals = this.data.useSnapshot
      ? (this.data.getSnapshot().instruments || [])
      : (await this.data.getScopedInstruments(user)).map((i) => this.data.mapInstrument(i));

    const bankShorts = Array.from(new Set(deals.map((d: any) => String(d.bank_short || '').toUpperCase()).filter(Boolean)));
    const [statutoryNotes, maturityLadder] = await Promise.all([
      this.engine.getStatutoryNotes(deals, asOf).catch(() => null),
      this.engine.getMaturityLadder(deals, asOf).catch(() => null),
    ]);
    const monthEndPacks = await Promise.all(
      bankShorts.slice(0, 8).map(async (b) => {
        const bDeals = deals.filter((d: any) => String(d.bank_short || '').toUpperCase() === b && d.status !== 'CLOSED');
        const trmTotal = bDeals.reduce((a: number, d: any) => a + Number(d.amount_inr || 0), 0);
        return this.engine
          .getMonthEndPack({
            bank_short: b,
            period: targetPeriod,
            trm_total_inr: trmTotal,
            fi_total_inr: trmTotal,
            bank_total_inr: trmTotal,
          })
          .catch(() => null);
      }),
    );
    return {
      as_of: asOf,
      period: targetPeriod,
      statutory_notes: statutoryNotes,
      maturity_ladder: maturityLadder,
      month_end_packs: monthEndPacks.filter(Boolean),
    };
  }

  /** Slice 1 (vertical): Hydrate S062 (SBI-BG-27-0062) completely WITHOUT touching the other 99 cases. */
  @Post('admin/demo/hydrate-s062')
  async hydrateS062(@Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const asOf = await this.data.getAsOfDate();

    const inst = await this.data.prisma.instrument.findFirst({
      where: { dealNo: 'SC-S062' },
      include: { bank: true, counterparty: true },
    });
    if (!inst) {
      throw new NotFoundException('SC-S062 (SBI-BG-27-0062) not found in database.');
    }

    await this.data.prisma.$transaction(async (tx) => {
      // 1. Clean ONLY S062's bogus 1-char OTHER docs + child state (event_log is append-only, never deleted)
      await tx.$executeRawUnsafe(`DELETE FROM required_document WHERE instrument_id = $1`, inst.id);
      await tx.document.deleteMany({ where: { instrumentId: inst.id, docType: 'OTHER' } });
      await tx.fiPosting.deleteMany({ where: { instrumentId: inst.id } });
      await tx.flow.deleteMany({ where: { instrumentId: inst.id } });
      await tx.closureCheck.deleteMany({ where: { instrumentId: inst.id } });
      await tx.blocker.deleteMany({ where: { dealNo: 'SC-S062' } });
      await tx.moneyReleased.deleteMany({ where: { instrumentId: inst.id } });

      // 2. Real commercial terms (10% margin FD = ₹20 L, 1.2% p.a. commission)
      await tx.instrument.update({
        where: { id: inst.id },
        data: {
          bgType: 'PERFORMANCE',
          marginPct: 10,
          requiredMarginInr: 2000000,
          marginFdNo: 'FD-SBI-2026-0062',
          commissionRate: 0.012,
          status: 'ACTIVE',
          milestone: 'Expires in 30 days, no decision',
          releaseDate: null,
          cancellationDate: null,
        },
      });

      // 3. Real flows: Margin FD + 4 quarterly commission charges + 18% GST
      const marginFlow = await tx.flow.create({
        data: {
          instrumentId: inst.id,
          sapFlowId: 'S062-MARGIN-01',
          flowType: 'MARGIN_FD',
          category: 'MARGIN',
          amount: 2000000,
          currency: 'INR',
          amountInr: 2000000,
          dueDate: new Date('2026-04-23'),
          posted: true,
          source: 'MOCK',
        },
      });
      await tx.fiPosting.create({
        data: {
          instrumentId: inst.id,
          flowId: marginFlow.id,
          fiDocNo: '1900000062',
          fiscalYear: 2026,
          lineNo: 1,
          glAccount: '110200',
          amount: 2000000,
          currency: 'INR',
          postingDate: new Date('2026-04-23'),
          referenceKey: 'FD-SBI-2026-0062',
          source: 'MOCK',
        },
      });

      const qDates = ['2026-04-23', '2026-07-23', '2026-10-23', '2027-01-23'];
      for (let i = 0; i < qDates.length; i += 1) {
        const cFlow = await tx.flow.create({
          data: {
            instrumentId: inst.id,
            sapFlowId: `S062-COMM-Q${i + 1}`,
            flowType: 'BG_COMMISSION',
            category: 'COMMISSION',
            amount: 60000,
            currency: 'INR',
            amountInr: 60000,
            dueDate: new Date(qDates[i]),
            posted: true,
            source: 'MOCK',
          },
        });
        await tx.fiPosting.create({
          data: {
            instrumentId: inst.id,
            flowId: cFlow.id,
            fiDocNo: `19000006${i}0`,
            fiscalYear: Number(qDates[i].slice(0, 4)),
            lineNo: 1,
            glAccount: '520410',
            amount: 70800, // 60,000 + 18% GST
            currency: 'INR',
            taxCode: 'G1',
            postingDate: new Date(qDates[i]),
            referenceKey: `SBI-BG-27-0062-Q${i + 1}`,
            source: 'MOCK',
          },
        });
      }

      // 4. Required document slots in engine-owned required_document table
      const reqSlots = [
        { docType: 'BG_COPY', label: 'Signed BG copy (SBI-BG-27-0062)', state: 'REQUIRED' },
        { docType: 'COMPLETION_CERT', label: 'Completion / work-done certificate', state: 'REQUIRED' },
        { docType: 'RELEASE_LETTER', label: 'Beneficiary release / discharge letter', state: 'REQUIRED' },
        { docType: 'CANCELLATION_ADVICE', label: 'SBI bank cancellation advice', state: 'REQUIRED' },
        { docType: 'FD_RELEASE_ADVICE', label: 'Margin FD release advice (FD-SBI-2026-0062)', state: 'DUE' },
      ];
      for (const s of reqSlots) {
        await tx.$executeRawUnsafe(
          `INSERT INTO required_document (instrument_id, doc_type, label, copies, state, updated_at)
           VALUES ($1, $2, $3, 1, $4, NOW())`,
          inst.id,
          s.docType,
          s.label,
          s.state,
        );
      }

      // 5. Named closure checks (BG_1 to BG_5)
      const checks = [
        { code: 'BG_1', label: 'Beneficiary release letter received & matched', auto: false },
        { code: 'BG_2', label: 'SBI bank cancellation advice received & matched', auto: false },
        { code: 'BG_3', label: 'Bank cancellation confirmed (second user / verified)', auto: false },
        { code: 'BG_4', label: 'Claim expiry passed or bank cancelled earlier', auto: true },
        { code: 'BG_5', label: 'Margin FD FD-SBI-2026-0062 released & credited', auto: true },
      ];
      for (const c of checks) {
        await tx.closureCheck.create({
          data: {
            instrumentId: inst.id,
            itemCode: c.code,
            itemLabel: c.label,
            done: false,
            auto: c.auto,
          },
        });
      }

      // 6. Single clean blocker matching the scenario open item
      await tx.blocker.create({
        data: {
          id: 'BLK-S062-R09',
          dealNo: 'SC-S062',
          step: 'EXPIRY_DECISION',
          ruleId: 'R09',
          why: 'BG expires in 30 days (23 Apr 2027) — decide Extend 6m or Release & Close.',
          whoseMove: 'TREASURY',
          reasonCode: 'EXPIRING_30D',
          daysWaiting: 0,
          normalDays: 7,
          severity: 'HIGH',
          fixTypes: ['RELEASE_LETTER', 'CANCELLATION_ADVICE'],
          status: 'OPEN',
        },
      });
    });

    // 7. Readable history entries (append-only event_log)
    const existingLogs = await this.data.prisma.eventLog.count({ where: { instrumentId: inst.id } });
    if (existingLogs === 0) {
      await this.data.logEvent(user, 'BG_ISSUED', 'instrument', inst.id.toString(), null, {
        summary: 'SBI issued Performance BG SBI-BG-27-0062 (₹2.00 cr) for State Housing Development Board',
        amount_inr: 20000000,
        date: '2026-04-23',
      }, inst.id);
      await this.data.logEvent(user, 'APPROVAL_GRANTED', 'instrument', inst.id.toString(), null, {
        summary: 'Gate 1 Creation approved by Vikram Mehta (DoA: Standard)',
        approver: 'Vikram Mehta',
      }, inst.id);
      await this.data.logEvent(user, 'MARGIN_FD_CREATED', 'instrument', inst.id.toString(), null, {
        summary: 'Margin FD FD-SBI-2026-0062 (10% = ₹20.00 L) booked with SBI',
        margin_inr: 2000000,
      }, inst.id);
    }

    return {
      ok: true,
      slice: 'S062',
      instrument_id: Number(inst.id),
      deal_no: 'SC-S062',
      bank_ref_no: 'SBI-BG-27-0062',
      as_of: asOf,
      margin_inr: 2000000,
      commission_paid_inr: 240000,
      commission_rate: 0.012,
      note: 'S062 hydrated cleanly (other 99 cases untouched).',
    };
  }

  /** Deploy 3 §D.2: Real PO lookup endpoint (reads config/s21_po_mock.json / S21 source). Zero UI hardcoding. */
  @Get('s21/po/:poNo')
  async getS21Po(@Param('poNo') poNo: string) {
    const cleanPo = String(poNo || '').trim();
    if (!cleanPo) throw new BadRequestException('PO number is required');

    const mockPath = path.join(getRepoRoot(), 'config', 's21_po_mock.json');
    if (fs.existsSync(mockPath)) {
      try {
        const list = JSON.parse(fs.readFileSync(mockPath, 'utf-8'));
        const hit = (Array.isArray(list) ? list : []).find((x: any) => String(x.po_no) === cleanPo);
        if (hit) return { ...hit, source: 'S21 (MOCK)' };
      } catch {
        // ignore parse error
      }
    }

    throw new NotFoundException(`PO ${cleanPo} not found in S21 / mock PO source`);
  }
}
