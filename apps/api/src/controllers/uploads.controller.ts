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

@ApiTags('Uploads')
@Controller()
export class UploadsController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
    private readonly ai: AiService,
    private readonly auth: AuthService,
  ) {}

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

  @Post('documents/extract-and-check')
  async extractAndCheckDoc(
    @Body() body: { filename: string; text: string; instrument_id?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const filename = (body?.filename || 'document.txt').trim();
    const text = body?.text || '';
    const sha256 = crypto.createHash('sha256').update(text, 'utf-8').digest('hex');
    let lcTerms: Record<string, unknown> | null = null;
    let snapInst: any = null;
    if (body?.instrument_id && this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      snapInst = (snap.instruments || []).find((i: any) => String(i.id) === String(body.instrument_id) || i.deal_no === body.instrument_id);
      if (snapInst) {
        lcTerms = {
          lc_ref_no: snapInst.bank_ref_no || snapInst.deal_no || '',
          lc_amount: Number(snapInst.amount_inr || 0),
          tolerance_pct: Number(snapInst.tolerance_pct || 0),
        };
      }
    }
    try {
      const parsed = await runPythonJson<Record<string, unknown>>(
        'import json, sys; from lcbg_engine.docs.lc_pipeline import extract_and_check_document; p=json.loads(sys.stdin.read()); print(json.dumps(extract_and_check_document(p["filename"], p["text"], lc_terms=p.get("lc_terms"))))',
        { filename, text, lc_terms: lcTerms },
      );
      const result = { ok: true, sha256, checked_at: new Date().toISOString(), checked_by: user.email, ...parsed };
      if (snapInst) {
        snapInst.last_doc_check = result;
        this.data.persistSnapshot();
      }
      return result;
    } catch (e: unknown) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Document extraction failed');
    }
  }
}
