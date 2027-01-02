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
import { extractAndVerifyAdvice } from '../common/doc-extractor.util';
import type { Response } from 'express';
import { AiService, isDealSimulated } from '../ai.service';
import { AuthService } from '../auth.service';
import { syncAutoClosureChecks } from '../common/blockers.util';
import { RagService } from '../rag.service';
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

@ApiTags('Uploads')
@Controller()
export class UploadsController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
    private readonly ai: AiService,
    private readonly auth: AuthService,
    private readonly rag: RagService,
    private readonly engine: EngineClientService,
  ) {}

  @Post('documents/ocr-extract')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES } }))
  async ocrExtractDocument(
    @UploadedFile() file: any,
    @Body('deal_no') dealNo?: string,
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    const { ext, sha256 } = assertFileValid(file, DOC_ALLOWED_EXT);
    let dealIsSimulated = false;
    if (dealNo) {
      if (this.data.useSnapshot) {
        const snap = this.data.getSnapshot();
        const inst = (snap.instruments || []).find((i: any) => i.deal_no === dealNo || i.bank_ref_no === dealNo || String(i.id) === dealNo);
        dealIsSimulated = isDealSimulated(inst);
      } else {
        const inst = await this.data.prisma.instrument.findFirst({ where: { OR: [{ dealNo }, { bankRefNo: dealNo }] } });
        dealIsSimulated = isDealSimulated(inst);
      }
    }
    const aiGate = this.ai.assertAiAllowedForDeal(dealIsSimulated, 'ocr_extract', user.email);
    if (!aiGate.allowed) {
      await this.data.logEvent(user, 'AI_DATA_BLOCKED', 'document', file.originalname, null, { reason: aiGate.reason, sha256, dealNo: dealNo || null });
      return { ok: false, blocked_by_guard: true, reason: aiGate.reason, sha256 };
    }
    const mimeByExt: Record<string, string> = {
      '.pdf': 'application/pdf',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
    };
    const mimeType = mimeByExt[ext] || file.mimetype || 'application/octet-stream';

    interface OcrExtractionResult {
      doc_type?: string;
      extracted_text?: string;
      fields?: Record<string, { value: string | number | null; confidence: 'HIGH' | 'MEDIUM' | 'LOW' }>;
      warnings?: string[];
    }

    const systemPrompt =
      'You are a trade-finance OCR extractor for Indian SAP TRM LC/BG documents. Return ONLY valid JSON with keys: ' +
      'doc_type (LC_ISSUE_ADVICE|MT700|LC_SCAN|BG_SCAN|ISSUE_ADVICE|COMMERCIAL_INVOICE|INVOICE|PACKING_LIST|BILL_OF_LADING|AIRWAY_BILL|CERT_ORIGIN|DOC_ARRIVAL_ADVICE|ACCEPTANCE_ADVICE|PAYMENT_ADVICE|BILL_OF_ENTRY|FD_RELEASE_ADVICE|CANCELLATION_ADVICE|RELEASE_LETTER|BANK_VERIFICATION|OTHER), ' +
      'extracted_text (concise plain text summary of key clauses), ' +
      'fields (object with keys bank_ref_no, party_name, currency, amount, tolerance_pct, issue_date, expiry_date, claim_expiry_date, latest_shipment_date, maturity_date, boe_no, boe_date, utr_no — each {value, confidence: HIGH|MEDIUM|LOW}), ' +
      'warnings (string[]). Never guess unreadable values; mark them null with LOW confidence.';

    const { data: ocr, raw } = await this.ai.generateJson<OcrExtractionResult>(
      'ocr_extract',
      systemPrompt,
      `Extract structured trade-finance fields from attached file "${file.originalname}"${dealNo ? ` (expected deal: ${dealNo})` : ''}.`,
      user.email,
      [{ mimeType, base64Data: file.buffer.toString('base64') }],
    );

    const fields = ocr?.fields || {};
    const inferredType = String(ocr?.doc_type || '').toUpperCase();
    const needsExpiry = ['LC_ISSUE_ADVICE', 'MT700', 'LC_SCAN', 'BG_SCAN', 'ISSUE_ADVICE'].includes(inferredType);
    const criticalKeys = needsExpiry ? ['bank_ref_no', 'currency', 'amount', 'expiry_date'] : ['bank_ref_no'];
    const lowConfidence = criticalKeys.filter((k) => fields[k] && fields[k].confidence === 'LOW');
    const reviewStatus = !ocr || lowConfidence.length > 0 ? 'NEEDS_HUMAN_REVIEW' : 'AUTO_EXTRACTED';

    // Index extracted text into RAG for cited follow-up Q&A
    if (ocr?.extracted_text) {
      await this.rag.indexDocument({
        source: `ocr/${file.originalname}`,
        text: ocr.extracted_text,
        docType: 'DEAL_DOC',
        dealNo: dealNo || (fields.bank_ref_no?.value ? String(fields.bank_ref_no.value) : undefined),
        computeEmbeddings: true,
        isSimulated: dealIsSimulated,
        userEmail: user.email,
      });
    }

    await this.data.logEvent(user, 'DOCUMENT_OCR_EXTRACTED', 'document', sha256.slice(0, 12), null, {
      filename: file.originalname,
      doc_type: ocr?.doc_type || 'OTHER',
      review_status: reviewStatus,
      low_confidence_fields: lowConfidence,
    });

    return {
      ok: true,
      filename: file.originalname,
      sha256,
      review_status: reviewStatus,
      low_confidence_fields: lowConfidence,
      doc_type: ocr?.doc_type || 'OTHER',
      fields,
      warnings: ocr?.warnings || [],
      extracted_text_preview: (ocr?.extracted_text || '').slice(0, 500),
      provider: raw.provider,
    };
  }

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
    this.auth.assertCanWrite(user.role);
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
    if (!bank) {
      throw new BadRequestException(`Unknown or missing bank '${bankShort || ''}'. Select HDFC, SBI, ICICI, AXIS, or KOTAK.`);
    }

    // Parse CSV / XLSX bank statement lines directly in Node (no python spawn, no ephemeral disk dependency)
    const parsedRows: Array<Record<string, unknown>> = [];
    const ext = path.extname(safeName).toLowerCase();
    try {
      if (ext === '.csv') {
        const text = file.buffer.toString('utf-8');
        const lines = text.split(/\r?\n/).filter((l: string) => l.trim().length > 0);
        if (lines.length >= 2) {
          const headers = lines[0].split(',').map((h: string) => h.trim().replace(/^"|"$/g, '').toLowerCase());
          for (let i = 1; i < lines.length; i += 1) {
            const cols = lines[i].split(',').map((c: string) => c.trim().replace(/^"|"$/g, ''));
            const obj: Record<string, unknown> = {};
            headers.forEach((h: string, idx: number) => { obj[h] = cols[idx] ?? ''; });
            parsedRows.push(obj);
          }
        }
      } else {
        const ExcelJS = await import('exceljs');
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(file.buffer);
        const ws = wb.worksheets[0];
        if (ws) {
          const headers: string[] = [];
          ws.getRow(1).eachCell((cell, colNumber) => {
            headers[colNumber] = String(cell.value ?? '').trim().toLowerCase();
          });
          ws.eachRow((row, rowNumber) => {
            if (rowNumber === 1) return;
            const obj: Record<string, unknown> = {};
            let hasAny = false;
            row.eachCell((cell, colNumber) => {
              const key = headers[colNumber];
              if (!key) return;
              const v = cell.value && typeof cell.value === 'object' && 'result' in cell.value
                ? (cell.value as { result: unknown }).result
                : cell.value;
              if (v !== null && v !== undefined && String(v).trim() !== '') hasAny = true;
              obj[key] = v ?? '';
            });
            if (hasAny) parsedRows.push(obj);
          });
        }
      }
    } catch {
      // Keep parsedRows empty if workbook unreadable; report honestly below
    }

    const record = await this.data.prisma.bankStatement.create({
      data: {
        bankId: bank.id,
        statementDate: stmtDate ? new Date(stmtDate) : new Date(),
        fileName: safeName,
        sha256,
        uploadedBy: user.id && /^\d+$/.test(String(user.id)) ? BigInt(user.id) : null,
        status: parsedRows.length > 0 ? 'PARSED' : 'NEEDS_REVIEW',
      },
    });

    const pick = (r: Record<string, unknown>, keys: string[]): string => {
      for (const k of keys) {
        const hit = Object.entries(r).find(([hk]) => hk.replace(/[^a-z0-9]/g, '') === k);
        if (hit && hit[1] !== null && hit[1] !== undefined && String(hit[1]).trim() !== '') {
          return String(hit[1]).trim();
        }
      }
      return '';
    };

    let matchedLines = 0;
    let checksTicked = 0;
    let breaksOpened = 0;
    const allInsts = await this.data.prisma.instrument.findMany({
      where: { bankId: bank.id },
      select: { id: true, bankRefNo: true, dealNo: true, requiredMarginInr: true, releaseDate: true, cancellationDate: true, amountInr: true },
    });
    const byRef = new Map<string, typeof allInsts[number]>();
    for (const i of allInsts) {
      if (i.bankRefNo) byRef.set(i.bankRefNo.toUpperCase(), i);
      if (i.dealNo) byRef.set(i.dealNo.toUpperCase(), i);
    }

    for (const r of parsedRows) {
      let ref = pick(r, ['bankrefno', 'bgrefno', 'lcrefno', 'refno', 'reference', 'instrumentno', 'guaranteeno', 'lcno']);
      const narration = pick(r, ['narration', 'description', 'particulars', 'remarks', 'details']);
      const lineType = pick(r, ['type', 'category', 'flowtype', 'txn_type', 'txntype']).toLowerCase();
      const lineDateStr = pick(r, ['date', 'txndate', 'valuedate', 'postingdate']);
      const lineDate = lineDateStr ? new Date(lineDateStr) : null;
      if (!ref && narration) {
        for (const knownRef of byRef.keys()) {
          if (knownRef.length >= 6 && narration.toUpperCase().includes(knownRef)) {
            ref = knownRef;
            break;
          }
        }
      }
      const amtRaw = pick(r, ['amount', 'value', 'nominalamount', 'bgamount', 'lcamount', 'outstanding', 'credit']).replace(/[^0-9.-]/g, '');
      const amt = amtRaw && Number.isFinite(Number(amtRaw)) ? Number(amtRaw) : null;
      const party = pick(r, ['beneficiary', 'counterparty', 'counterpartyname', 'partyname', 'name']);
      const statusTxt = pick(r, ['status', 'state']);
      const instHit = ref ? byRef.get(ref.toUpperCase()) ?? null : null;
      const matchedId = instHit ? instHit.id : null;
      let lineOutcome = 'UNMATCHED';

      if (instHit && matchedId) {
        matchedLines += 1;
        const combined = `${narration} ${lineType} ${statusTxt}`.toLowerCase();
        const isMarginRefund = combined.includes('margin') || combined.includes('fd release') || combined.includes('fd refund') || combined.includes('refund');
        const isCommLine = combined.includes('commission') || combined.includes('comm');
        const isCancelZero = combined.includes('cancel') || combined.includes('commission stopped') || combined.includes('no further comm');
        const expectedMargin = Number(instHit.requiredMarginInr || 0);
        const closeDate = instHit.cancellationDate || instHit.releaseDate || null;

        if (isMarginRefund) {
          // Strict amount match (tolerance ±₹1) against expected margin FD amount!
          const marginDiff = amt !== null ? Math.abs(amt - expectedMargin) : expectedMargin;
          if (amt !== null && expectedMargin > 0 && marginDiff <= 1) {
            lineOutcome = 'MATCHED';
            const checks = await this.data.prisma.closureCheck.findMany({ where: { instrumentId: matchedId } });
            for (const ch of checks) {
              if (`${ch.itemCode} ${ch.itemLabel}`.toLowerCase().includes('margin') && !ch.done) {
                await this.data.prisma.closureCheck.update({
                  where: { id: ch.id },
                  data: { done: true, doneBy: user.id && /^\d+$/.test(String(user.id)) ? BigInt(user.id) : null, doneAt: new Date() },
                });
                checksTicked += 1;
              }
            }
            // Release margin FD into money_released ONLY when the bank statement credit matches ±₹1!
            const asOfStr = await this.data.getAsOfDate();
            await this.data.prisma.moneyReleased.upsert({
              where: { instrumentId: matchedId },
              update: { marginReleasedInr: expectedMargin },
              create: {
                instrumentId: matchedId,
                closedOn: new Date(asOfStr),
                limitFreedInr: 0,
                marginReleasedInr: expectedMargin,
                yearlyCommissionAvoided: 0,
              },
            });
            await this.data.logEvent(user, 'STATEMENT_MATCHED', 'instrument', matchedId.toString(), null, {
              summary: `Statement matched ${ref} margin refund ₹${amt.toLocaleString('en-IN')} (diff ₹${marginDiff.toFixed(0)} ≤ ₹1) — Margin refunded ✓`,
              fileName: safeName,
              amount: amt,
              expected_margin: expectedMargin,
            }, matchedId);
          } else {
            lineOutcome = 'BREAK';
            breaksOpened += 1;
            await this.data.prisma.reconBreak.create({
              data: {
                checkId: 'R5',
                breakType: 'MARGIN_MISMATCH',
                bankId: bank.id,
                instrumentId: matchedId,
                field: 'margin_refund_inr',
                sapValue: String(expectedMargin),
                bankValue: amt !== null ? String(amt) : 'MISSING',
                diffInr: amt !== null ? amt - expectedMargin : -expectedMargin,
                status: 'OPEN',
                note: `Statement margin refund for ${ref} differs from expected FD ₹${expectedMargin.toLocaleString('en-IN')} (line: ₹${amt ?? 'N/A'})`,
              },
            });
          }
        } else if (isCommLine && amt !== null && amt > 1 && closeDate && lineDate && lineDate.getTime() > closeDate.getTime()) {
          // Commission charged AFTER close date -> open R4 break on case!
          lineOutcome = 'BREAK';
          breaksOpened += 1;
          await this.data.prisma.reconBreak.create({
            data: {
              checkId: 'R4',
              breakType: 'POST_CANCEL_COMMISSION',
              bankId: bank.id,
              instrumentId: matchedId,
              field: 'post_cancel_commission_inr',
              sapValue: '0',
              bankValue: String(amt),
              diffInr: amt,
              status: 'OPEN',
              note: `Commission ₹${amt.toLocaleString('en-IN')} charged after close date ${closeDate.toISOString().slice(0, 10)} on ${ref}`,
            },
          });
        } else if (isCancelZero && (amt === null || amt === 0)) {
          lineOutcome = 'MATCHED';
          const checks = await this.data.prisma.closureCheck.findMany({ where: { instrumentId: matchedId } });
          for (const ch of checks) {
            if (`${ch.itemCode} ${ch.itemLabel}`.toLowerCase().includes('commission') && !ch.done) {
              await this.data.prisma.closureCheck.update({
                where: { id: ch.id },
                data: { done: true, doneBy: user.id && /^\d+$/.test(String(user.id)) ? BigInt(user.id) : null, doneAt: new Date() },
              });
              checksTicked += 1;
            }
          }
          await this.data.logEvent(user, 'STATEMENT_MATCHED', 'instrument', matchedId.toString(), null, {
            summary: `Statement confirmed commission stopped on ${ref} (no debit after close) — Commission stopped ✓`,
            fileName: safeName,
          }, matchedId);
        } else {
          lineOutcome = 'MATCHED';
        }
      }

      await this.data.prisma.bankStatementLine.create({
        data: {
          statementId: record.id,
          bankRefNo: ref || null,
          counterpartyName: party || null,
          amount: amt,
          currency: pick(r, ['currency', 'curr', 'ccy']) || 'INR',
          status: lineOutcome,
          matchedInstrumentId: matchedId,
          matchMethod: matchedId ? 'REF_AMOUNT_DATE' : null,
        },
      });
    }

    await this.data.logEvent(user, 'STATEMENT_UPLOADED', 'bank_statement', record.id.toString(), null, {
      fileName: safeName,
      sha256,
      parsedLines: parsedRows.length,
      matchedLines,
      checksTicked,
      breaksOpened,
    });
    return serializeJson({
      id: Number(record.id),
      fileName: safeName,
      sha256,
      status: record.status,
      parsedLines: parsedRows.length,
      matchedLines,
      checksTicked,
      breaksOpened,
      unmatchedLines: Math.max(0, parsedRows.length - matchedLines),
    });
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
    this.auth.assertCanWrite(user.role);
    const { sha256 } = assertFileValid(file, DOC_ALLOWED_EXT);
    if (!instrumentId) throw new BadRequestException('instrument_id is required');

    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const snapInst = (snap.instruments || []).find((i: any) => String(i.id) === String(instrumentId) || i.deal_no === instrumentId);
      if (!snapInst) throw new NotFoundException('Instrument not found');
      snapInst.docs = snapInst.docs || [];
      // C1: CANCELLATION_ADVICE must NEVER count as verified on raw upload.
      // Only a confirmed CANCELLATION bank event (by a second user) adds it to docs.
      if (String(docType).toUpperCase() !== 'CANCELLATION_ADVICE' && !snapInst.docs.includes(docType)) {
        snapInst.docs.push(docType);
      }
      const safeName = `${snapInst.deal_no}_${docType}_${path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      const docId = `doc-${Date.now()}-${sha256.slice(0, 6)}`;
      // C4 & D3: Run deterministic content check first; if UNREADABLE (scan/image/compressed PDF)
      // automatically fall back to Gemini Vision OCR + deterministic cross-check + RAG auto-index.
      const upperDocType = String(docType || 'OTHER').toUpperCase();
      const needsContentCheck = [
        'CANCELLATION_ADVICE',
        'BANK_CONFIRMATION',
        'BANK_VERIFICATION',
        'RELEASE_LETTER',
        'FD_RELEASE_ADVICE',
        'COMMERCIAL_INVOICE',
        'INVOICE',
        'PACKING_LIST',
        'BILL_OF_LADING',
        'AIRWAY_BILL',
        'CERT_ORIGIN',
        'CERT_OF_ORIGIN',
        'DOC_ARRIVAL_ADVICE',
        'ACCEPTANCE_ADVICE',
        'PAYMENT_ADVICE',
        'BILL_OF_ENTRY',
        'LC_ISSUE_ADVICE',
        'MT700',
        'LC_SCAN',
        'BG_SCAN',
        'ISSUE_ADVICE',
      ].includes(upperDocType);
      let extraction = needsContentCheck
        ? extractAndVerifyAdvice(file.buffer, file.originalname, upperDocType, snapInst)
        : null;
      let ocrMeta: { provider?: string; fields?: Record<string, any>; low_confidence_fields?: string[] } | null = null;

      // Trigger Gemini Vision OCR when text layer is unreadable OR when critical reference/date checks failed.
      const shouldRunOcr =
        needsContentCheck &&
        (!extraction ||
          extraction.status === 'UNREADABLE' ||
          extraction.status === 'MISMATCH' ||
          !extraction.extracted?.ref_match);
      if (shouldRunOcr) {
        const simFlag = isDealSimulated(snapInst);
        const aiGate = this.ai.assertAiAllowedForDeal(simFlag, 'ocr_extract', user.email);
        if (aiGate.allowed) {
          try {
            const ocrRes = await this.ocrExtractDocument(file, snapInst.bank_ref_no || snapInst.deal_no || String(snapInst.id), email);
            if (ocrRes && (ocrRes as any).ok && String((ocrRes as any).provider || '').toLowerCase() !== 'stub') {
              const fields: Record<string, any> = (ocrRes as any).fields || {};
              const issues: string[] = [...((ocrRes as any).warnings || [])];
              const validationChecks: Array<{ field: string; expected: string; extracted: string; status: 'PASS' | 'FAIL' | 'WARN'; rule: string; reason: string }> = [];
              const expectedBankRef = String(snapInst.bank_ref_no || '').trim().toUpperCase();
              const expectedDealNo = String(snapInst.deal_no || '').trim().toUpperCase();
              const ocrRef = String(fields.bank_ref_no?.value || '').trim().toUpperCase();
              const ocrTextUp = String((ocrRes as any).extracted_text_preview || '').toUpperCase();
              const norm = (s: string) => s.replace(/[^A-Z0-9]/g, '');
              // Strict ref match: if OCR extracted an explicit bank_ref_no, it MUST match expected ref (never bypass via body text summary).
              const refMatched = ocrRef
                ? Boolean(
                    (expectedBankRef && (norm(ocrRef).includes(norm(expectedBankRef)) || norm(expectedBankRef).includes(norm(ocrRef)))) ||
                    (expectedDealNo && (norm(ocrRef).includes(norm(expectedDealNo)) || norm(expectedDealNo).includes(norm(ocrRef)))),
                  )
                : Boolean(
                    (expectedBankRef && norm(ocrTextUp).includes(norm(expectedBankRef))) ||
                    (expectedDealNo && norm(ocrTextUp).includes(norm(expectedDealNo))),
                  );
              validationChecks.push({
                field: 'reference',
                expected: expectedBankRef && expectedDealNo ? `${expectedBankRef} or ${expectedDealNo}` : expectedBankRef || expectedDealNo || 'N/A',
                extracted: ocrRef || 'Not detected',
                status: refMatched ? 'PASS' : 'FAIL',
                rule: 'OCR Cross-Check',
                reason: refMatched ? 'Reference matched via OCR.' : `OCR bank reference mismatch: got "${ocrRef || 'MISSING'}".`,
              });
              if (!refMatched && (expectedBankRef || expectedDealNo)) {
                issues.push(`OCR bank reference mismatch: got "${ocrRef || 'MISSING'}", expected "${expectedBankRef || expectedDealNo}".`);
              }
              const expectedAmt = Number(snapInst.amount_inr || snapInst.amount || 0);
              const ocrAmt = Number(fields.amount?.value || 0);
              if (expectedAmt > 0 && ocrAmt > 0) {
                const diffPct = Math.abs(ocrAmt - expectedAmt) / expectedAmt;
                const amtOk = diffPct <= 0.1;
                validationChecks.push({
                  field: 'amount',
                  expected: `INR ${Math.round(expectedAmt).toLocaleString('en-IN')}`,
                  extracted: `INR ${Math.round(ocrAmt).toLocaleString('en-IN')}`,
                  status: amtOk ? 'PASS' : 'WARN',
                  rule: 'Amount Tolerance (±10%)',
                  reason: amtOk ? 'OCR amount within tolerance.' : `OCR amount differs by ${(diffPct * 100).toFixed(1)}% from instrument.`,
                });
                if (!amtOk) {
                  issues.push(`OCR amount differs significantly from instrument (${ocrAmt} vs ${expectedAmt}).`);
                }
              }
              const hasCancelWord = upperDocType !== 'CANCELLATION_ADVICE' || /\b(CANCEL|CANCELLED|CANCELED|DISCHARGE|DISCHARGED|RELEASED)\b/i.test(ocrTextUp);
              if (upperDocType === 'CANCELLATION_ADVICE') {
                validationChecks.push({
                  field: 'cancellation_wording',
                  expected: 'cancelled / discharged / released',
                  extracted: hasCancelWord ? 'Found' : 'Not found',
                  status: hasCancelWord ? 'PASS' : 'FAIL',
                  rule: 'URDG 758 / R11',
                  reason: hasCancelWord ? 'Cancellation wording confirmed via OCR.' : 'Cancellation wording not found via OCR.',
                });
                if (!hasCancelWord) issues.push('Cancellation advice wording not found via OCR.');
              }
              const lowConf: string[] = (ocrRes as any).low_confidence_fields || [];
              if (lowConf.length > 0) {
                issues.push(`Low-confidence OCR fields need manual review: ${lowConf.join(', ')}.`);
              }
              extraction = {
                status: issues.length === 0 ? 'MATCHED' : !refMatched ? 'MISMATCH' : 'NEEDS_REVIEW',
                extracted: {
                  ref_match: refMatched,
                  has_date: Boolean(fields.issue_date?.value || fields.expiry_date?.value || fields.boe_date?.value || fields.maturity_date?.value),
                  has_cancel_wording: hasCancelWord,
                  has_amount_hint: ocrAmt > 0,
                  matched_ref: refMatched ? (ocrRef || expectedBankRef || expectedDealNo) : null,
                  detected_dates: [fields.issue_date?.value, fields.expiry_date?.value, fields.boe_date?.value, fields.maturity_date?.value].filter(Boolean).map(String),
                },
                issues,
                validation_checks: validationChecks,
              };
              ocrMeta = {
                provider: (ocrRes as any).provider,
                fields,
                low_confidence_fields: lowConf,
              };
            }
          } catch {
            // Keep deterministic extraction safely when OCR call fails — never fabricate a match
          }
        }
      }

      snapInst.uploaded_documents = Array.isArray(snapInst.uploaded_documents) ? snapInst.uploaded_documents : [];
      snapInst.uploaded_documents.push({
        id: docId,
        doc_type: docType,
        file_name: safeName,
        sha256,
        doc_date: docDate || (await this.data.getAsOfDate()),
        uploaded_by: user.email,
        uploaded_at: new Date().toISOString(),
        note: note || null,
        extraction_status: extraction?.status || null,
        extraction_issues: extraction?.issues || [],
        validation_checks: extraction?.validation_checks || [],
        ocr_provider: ocrMeta?.provider || null,
        ocr_fields: ocrMeta?.fields || null,
      });
      syncAutoClosureChecks(snapInst, await this.data.getAsOfDate());
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'DOCUMENT_UPLOADED', 'document', docId, null, {
        instrumentId,
        docType,
        fileName: safeName,
        sha256,
        extraction_status: extraction?.status || null,
        ocr_provider: ocrMeta?.provider || null,
      });
      return {
        ok: true,
        id: docId,
        instrumentId,
        docType,
        fileName: safeName,
        sha256,
        docs: snapInst.docs,
        extraction_status: extraction?.status || null,
        extraction_issues: extraction?.issues || [],
        validation_checks: extraction?.validation_checks || [],
        ocr_provider: ocrMeta?.provider || null,
      };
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

    // PW-3: Classify uploaded document text through Python engine (never fabricate OCR match)
    const rawText = file.mimetype?.startsWith('image/')
      ? ''
      : file.buffer.toString('latin1').replace(/[^\x20-\x7E\n\r]/g, ' ').slice(0, 6000);
    let docClassification: Record<string, unknown> | null = null;
    try {
      docClassification = await this.engine.classifyDocument(rawText || safeName, docType);
    } catch {
      docClassification = null;
    }
    const isImageNoOcr = Boolean(file.mimetype?.startsWith('image/')) && !rawText.trim();
    const expectedRef = (inst.bankRefNo || inst.dealNo || '').toUpperCase();
    const upperText = rawText.toUpperCase();
    const refPresent = Boolean(expectedRef && (upperText.includes(expectedRef) || upperText.includes(inst.dealNo.toUpperCase())));
    const docState = isImageNoOcr
      ? 'OCR_UNAVAILABLE'
      : (docClassification as any)?.mismatch
        ? 'NEEDS_REVIEW'
        : refPresent || !['RELEASE_LETTER', 'CANCELLATION_ADVICE'].includes(docType.toUpperCase())
          ? 'MATCHED'
          : 'NEEDS_REVIEW';
    const fieldsJson: Record<string, unknown> = {
      classification: docClassification,
      doc_type_mismatch: Boolean((docClassification as any)?.mismatch),
      ref_matched: refPresent,
      expected_ref: expectedRef || null,
      ocr_status: isImageNoOcr ? 'OCR_UNAVAILABLE' : 'EXTRACTED',
      warning: isImageNoOcr
        ? 'Image could not be read (OCR not configured) — check manually or upload a text PDF.'
        : (docClassification as any)?.mismatch
          ? `DOC_TYPE_MISMATCH: expected ${docType}, detected ${(docClassification as any)?.detected_type || 'UNKNOWN'}`
          : null,
    };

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
        uploadedBy: user.id && /^\d+$/.test(String(user.id)) ? BigInt(user.id) : null,
        note: note || null,
        state: docState,
        fieldsJson: fieldsJson as any,
      },
    });

    // Slice 1: Link uploaded doc to its required_document slot & auto-tick matching closure check when MATCHED
    await this.data.prisma.$executeRawUnsafe(
      `UPDATE required_document
         SET document_id = $1, state = $2, updated_at = NOW()
       WHERE instrument_id = $3 AND UPPER(doc_type) = UPPER($4)`,
      record.id,
      docState === 'MATCHED' ? 'VERIFIED' : 'RECEIVED',
      inst.id,
      docType,
    );
    if (docState === 'MATCHED') {
      const upperType = docType.toUpperCase();
      const autoCodes: string[] = [];
      if (upperType === 'RELEASE_LETTER') autoCodes.push('BG_1');
      if (upperType === 'CANCELLATION_ADVICE') autoCodes.push('BG_2', 'BG_3', 'BG_4');
      if (upperType === 'FD_RELEASE_ADVICE') autoCodes.push('BG_5');
      if (autoCodes.length > 0) {
        await this.data.prisma.closureCheck.updateMany({
          where: { instrumentId: inst.id, itemCode: { in: autoCodes } },
          data: {
            done: true,
            doneBy: user.id && /^\d+$/.test(String(user.id)) ? BigInt(user.id) : null,
            doneAt: new Date(),
            evidenceDocumentId: record.id,
          },
        });
      }
    }

    await this.data.logEvent(
      user,
      'DOCUMENT_UPLOADED',
      'document',
      record.id.toString(),
      null,
      {
        summary: `Uploaded ${docType.replace(/_/g, ' ')} (${safeName}) — ${docState}`,
        instrumentId,
        docType,
        fileName: safeName,
        sha256,
        state: docState,
        doc_type_mismatch: fieldsJson.doc_type_mismatch,
      },
      inst.id,
    );
    return serializeJson({
      id: Number(record.id),
      instrumentId,
      docType,
      fileName: safeName,
      sha256,
      state: docState,
      extraction_status: docState,
      classification: docClassification,
      fields_json: fieldsJson,
    });
  }

  @Post('uploads/sap-export')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES } }))
  async uploadSapExport(@UploadedFile() file: any, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role); // one-user model: Treasury runs this; approvals follow the approval policy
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
    this.auth.assertCanWrite(user.role);
    if (body.uploader_email && body.uploader_email.toLowerCase() === user.email.toLowerCase()) {
      throw new ForbiddenException('Maker-checker violation: uploader cannot verify their own document (Spec §5.3).');
    }
    const nowIso = new Date().toISOString();
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      let found: any = null;
      let parentInst: any = null;
      for (const inst of snap.instruments || []) {
        const match = (inst.uploaded_documents || []).find((d: any) => String(d.id) === String(id));
        if (match) {
          found = match;
          parentInst = inst;
          break;
        }
      }
      if (!found) {
        throw new NotFoundException(`Document ${id} not found`);
      }
      if (found.uploaded_by && String(found.uploaded_by).toLowerCase() === user.email.toLowerCase()) {
        throw new ForbiddenException('Maker-checker violation: uploader cannot verify their own document (Spec §5.3).');
      }
      found.verification_state = 'VERIFIED';
      found.extraction_status = 'VERIFIED';
      found.verified_by = user.email;
      found.verified_at = nowIso;
      if (body.note) found.note = body.note;
      if (parentInst && found.doc_type && Array.isArray(parentInst.docs)) {
        const dtype = String(found.doc_type).toUpperCase();
        if (!parentInst.docs.includes(dtype)) parentInst.docs.push(dtype);
      }
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'DOCUMENT_VERIFIED', 'document', id, null, { note: body.note || '', state: 'VERIFIED' });
      return { ok: true, id, state: 'VERIFIED', verified_by: user.email, verified_at: nowIso };
    }
    const dbDoc = await this.data.prisma.document.findUnique({ where: { id: BigInt(id) } });
    if (!dbDoc) throw new NotFoundException(`Document ${id} not found`);
    const updatedNote = [dbDoc.note, `[VERIFIED by ${user.email} at ${nowIso}${body.note ? `: ${body.note}` : ''}]`]
      .filter(Boolean)
      .join(' | ');
    await this.data.prisma.document.update({
      where: { id: dbDoc.id },
      data: { note: updatedNote },
    });
    await this.data.logEvent(user, 'DOCUMENT_VERIFIED', 'document', id, null, { note: body.note || '', state: 'VERIFIED' }, dbDoc.instrumentId);
    return { ok: true, id, state: 'VERIFIED', verified_by: user.email, verified_at: nowIso };
  }

  @Post('documents/:id/reject')
  async rejectDocument(
    @Param('id') id: string,
    @Body() body: { reason?: string },
    @Headers('x-dev-user') email?: string,
  ) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    if (!body.reason || body.reason.trim().length < 5) {
      throw new ConflictException('Rejection reason (>= 5 characters) is required.');
    }
    const nowIso = new Date().toISOString();
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      let found: any = null;
      for (const inst of snap.instruments || []) {
        const match = (inst.uploaded_documents || []).find((d: any) => String(d.id) === String(id));
        if (match) {
          found = match;
          break;
        }
      }
      if (!found) {
        throw new NotFoundException(`Document ${id} not found`);
      }
      found.verification_state = 'REJECTED';
      found.extraction_status = 'REJECTED';
      found.rejected_by = user.email;
      found.rejected_at = nowIso;
      found.rejection_reason = body.reason;
      this.data.persistSnapshot();
      await this.data.logEvent(user, 'DOCUMENT_REJECTED', 'document', id, null, { reason: body.reason, state: 'REJECTED' });
      return { ok: true, id, state: 'REJECTED', reason: body.reason, rejected_by: user.email };
    }
    const dbDoc = await this.data.prisma.document.findUnique({ where: { id: BigInt(id) } });
    if (!dbDoc) throw new NotFoundException(`Document ${id} not found`);
    const updatedNote = [dbDoc.note, `[REJECTED by ${user.email} at ${nowIso}: ${body.reason}]`]
      .filter(Boolean)
      .join(' | ');
    await this.data.prisma.document.update({
      where: { id: dbDoc.id },
      data: { note: updatedNote },
    });
    await this.data.logEvent(user, 'DOCUMENT_REJECTED', 'document', id, null, { reason: body.reason, state: 'REJECTED' }, dbDoc.instrumentId);
    return { ok: true, id, state: 'REJECTED', reason: body.reason, rejected_by: user.email };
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
    let isSimulatedDeal = false;
    let lcTerms: Record<string, unknown> | null = null;
    let snapInst: any = null;
    if (body?.instrument_id) {
      if (this.data.useSnapshot) {
        const snap = this.data.getSnapshot();
        snapInst = (snap.instruments || []).find((i: any) => String(i.id) === String(body.instrument_id) || i.deal_no === body.instrument_id);
        isSimulatedDeal = isDealSimulated(snapInst);
        if (snapInst) {
          lcTerms = {
            lc_ref_no: snapInst.bank_ref_no || snapInst.deal_no || '',
            lc_amount: Number(snapInst.amount_inr || 0),
            tolerance_pct: Number(snapInst.tolerance_pct || 0),
          };
        }
      } else {
        const dbInst = await this.data.prisma.instrument.findFirst({
          where: /^\d+$/.test(String(body.instrument_id))
            ? { OR: [{ id: BigInt(body.instrument_id) }, { dealNo: body.instrument_id }] }
            : { dealNo: body.instrument_id },
        });
        isSimulatedDeal = isDealSimulated(dbInst);
      }
    }
    const aiGate = this.ai.assertAiAllowedForDeal(isSimulatedDeal, 'extract_and_check_doc', user.email);
    if (!aiGate.allowed) {
      await this.data.logEvent(user, 'AI_DATA_BLOCKED', 'document', filename, null, { reason: aiGate.reason, sha256 });
      return { ok: false, blocked_by_guard: true, reason: aiGate.reason, sha256 };
    }
    try {
      const parsed = await runPythonJson<Record<string, unknown>>(
        'import json, sys; from lcbg_engine.docs.lc_pipeline import extract_and_check_document; p=json.loads(sys.stdin.read()); print(json.dumps(extract_and_check_document(p["filename"], p["text"], lc_terms=p.get("lc_terms"))))',
        { filename, text, lc_terms: lcTerms },
      );
      const result = { ok: true, sha256, checked_at: new Date().toISOString(), checked_by: user.email, ...parsed };
      if (snapInst) {
        snapInst.last_doc_check = result;
        syncAutoClosureChecks(snapInst, await this.data.getAsOfDate());
      this.data.persistSnapshot();
      }
      return result;
    } catch (e: unknown) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Document extraction failed');
    }
  }
}
