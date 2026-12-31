import { Injectable, NotFoundException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { DataService, serializeJson } from './data.service';

export interface ReportResult {
  id: string;
  name: string;
  columns: string[];
  rows: Record<string, unknown>[];
  generatedAt?: string;
}

export interface ReportCatalogItem {
  id: string;
  name: string;
  audience: string;
  category: 'Core' | 'Compliance' | 'Risk & Cost' | 'Audit';
  essential: boolean;
}

export interface ReportInstrumentRow {
  deal_no?: string;
  bank_ref_no?: string | null;
  bank_short?: string | null;
  counterparty_name?: string | null;
  bg_type?: string | null;
  kind?: string;
  direction?: string;
  currency?: string;
  amount?: number;
  amount_inr?: number;
  required_margin_inr?: number;
  commission_rate?: number | null;
  commission_wasted_to_date?: number;
  end_date?: string | null;
  claim_expiry_date?: string | null;
  maturity_date?: string | null;
  days_to_end?: number | null;
  days_overdue?: number | null;
  status?: string;
  versions?: Record<string, unknown>[];
  flows?: Record<string, unknown>[];
  validations?: Record<string, unknown>[];
  drawings?: Record<string, unknown>[];
}

export const REPORTS_CATALOG: ReportCatalogItem[] = [
  { id: 'RP-01', name: 'BG Register (Issued)', audience: 'Treasury, CFO', category: 'Core', essential: true },
  { id: 'RP-02', name: 'Received BG Register', audience: 'Purchase, Projects, Treasury', category: 'Compliance', essential: true },
  { id: 'RP-03', name: 'LC Register (Import / Inland)', audience: 'Treasury, Purchase', category: 'Core', essential: true },
  { id: 'RP-04', name: 'Export LC Register', audience: 'Sales, Treasury', category: 'Compliance', essential: true },
  { id: 'RP-05', name: 'Contingent Liability Statement', audience: 'Finance, Auditors', category: 'Core', essential: true },
  { id: 'RP-06', name: 'Limit Utilisation', audience: 'Treasury Head, CFO', category: 'Core', essential: true },
  { id: 'RP-07', name: 'Cost of Trade Finance', audience: 'CFO, Finance', category: 'Risk & Cost', essential: true },
  { id: 'RP-08', name: 'Maturity Ladder', audience: 'Treasury, Cash Management', category: 'Risk & Cost', essential: false },
  { id: 'RP-09', name: 'Expiry Ladder', audience: 'Treasury', category: 'Risk & Cost', essential: true },
  { id: 'RP-10', name: 'Overdue for Closure', audience: 'Treasury Head', category: 'Core', essential: true },
  { id: 'RP-11', name: 'Money Released', audience: 'CFO', category: 'Core', essential: true },
  { id: 'RP-12', name: 'Extension & Amendment Log', audience: 'Treasury, Audit', category: 'Audit', essential: false },
  { id: 'RP-13', name: 'Reconciliation Break Log', audience: 'Finance, Audit', category: 'Core', essential: true },
  { id: 'RP-14', name: 'Period Tie-Out (Sign-Off)', audience: 'Finance Controller, Auditors', category: 'Core', essential: true },
  { id: 'RP-15', name: 'Commission Audit', audience: 'Treasury Head', category: 'Risk & Cost', essential: true },
  { id: 'RP-16', name: 'Invocation & Claims', audience: 'CFO, Legal', category: 'Core', essential: true },
  { id: 'RP-17', name: 'BG Concentration by Beneficiary', audience: 'CFO', category: 'Risk & Cost', essential: true },
  { id: 'RP-18', name: 'Data Quality Exceptions', audience: 'Treasury, Admin', category: 'Compliance', essential: true },
  { id: 'RP-19', name: 'BOE / Realisation Follow-Up', audience: 'Treasury, Compliance', category: 'Compliance', essential: true },
  { id: 'RP-20', name: 'Audit Trail Export', audience: 'Auditors', category: 'Audit', essential: true },
  { id: 'RP-21', name: 'Pipeline & Sync Log', audience: 'Admin (also in Admin tab)', category: 'Audit', essential: false },
];

const HEADER_LABELS: Record<string, string> = {
  deal_no: 'Deal No',
  bank_ref_no: 'Bank Ref No',
  bank_short: 'Bank',
  counterparty_name: 'Counterparty',
  bg_type: 'BG Type',
  kind: 'Instrument Type',
  currency: 'Currency',
  amount: 'Amount',
  amount_inr: 'Amount (INR)',
  required_margin_inr: 'Margin (INR)',
  commission_rate: 'Comm. Rate (%)',
  commission_wasted_to_date: 'Wasted Comm. (INR)',
  end_date: 'Expiry Date',
  claim_expiry_date: 'Claim Expiry',
  maturity_date: 'Maturity Date',
  days_to_end: 'Days to Expiry',
  days_overdue: 'Days Overdue',
  status: 'Status',
  limit_type: 'Limit Bucket',
  sanctioned_inr: 'Sanctioned (INR)',
  used_inr: 'Used (INR)',
  headroom_inr: 'Headroom (INR)',
  utilisation_pct: 'Utilisation (%)',
  closed_on: 'Closed On',
  limit_freed_inr: 'Limit Freed (INR)',
  margin_released_inr: 'Margin Released (INR)',
  yearly_commission_avoided_inr: 'Annual Comm. Saved (INR)',
  version_no: 'Ver.',
  change_type: 'Change',
  field: 'Field',
  old_value: 'Previous Value',
  new_value: 'New Value',
  effective_date: 'Effective Date',
  check_id: 'Check',
  break_type: 'Break Type',
  sap_value: 'SAP Value',
  bank_value: 'Bank Value',
  diff_inr: 'Diff (INR)',
  period: 'Period',
  open_breaks: 'Open Breaks',
  tm_total_inr: 'TRM Total (INR)',
  fi_total_inr: 'FI Total (INR)',
  bank_total_inr: 'Bank Total (INR)',
  signed_at: 'Signed At',
  sap_flow_id: 'Flow ID',
  category: 'Category',
  due_date: 'Due Date',
  posted: 'Posted',
  count: 'Count',
  exposure_inr: 'Exposure (INR)',
  rule_id: 'Rule',
  severity: 'Severity',
  message: 'Message',
  presentation_no: 'Presentation #',
  paid_date: 'Paid Date',
  boe_no: 'BOE No',
  boe_date: 'BOE Date',
  realised_date: 'Realised Date',
  occurred_at: 'Timestamp',
  actor_type: 'Actor Type',
  actor_id: 'User / Actor',
  entity: 'Entity',
  entity_id: 'Entity ID',
  event_type: 'Event',
  id: 'ID',
  as_of: 'As Of',
  source_mode: 'Source',
  started_at: 'Started At',
  finished_at: 'Finished At',
  error: 'Error',
};

export function humanHeader(col: string): string {
  return HEADER_LABELS[col] || col.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function isMoneyCol(col: string): boolean {
  return col.endsWith('_inr') || col === 'amount';
}

function isPctCol(col: string): boolean {
  return col.endsWith('_pct') || col === 'commission_rate';
}

function formatCellForPdf(col: string, val: unknown): string {
  if (val == null || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (typeof val === 'number' || (typeof val === 'string' && /^-?\d+(\.\d+)?$/.test(val) && (isMoneyCol(col) || isPctCol(col)))) {
    const n = Number(val);
    if (isMoneyCol(col)) {
      return n.toLocaleString('en-IN', { maximumFractionDigits: 0 });
    }
    if (isPctCol(col)) {
      return `${n.toFixed(2)}%`;
    }
  }
  const s = String(val);
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return s.slice(0, 16).replace('T', ' ');
  return s.replace(/_/g, ' ');
}

export function toCsv(columns: string[], rows: Record<string, unknown>[]): string {
  const esc = (val: unknown) => {
    const s = val == null ? '' : String(val);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map(esc).join(','), ...rows.map((r) => columns.map((c) => esc(r[c])).join(','))].join('\n');
}

export async function toXlsxBuffer(report: ReportResult): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TradeDesk';
  wb.created = new Date();
  const ws = wb.addWorksheet(report.id, {
    views: [{ state: 'frozen', ySplit: 4 }],
  });

  const colCount = Math.max(1, report.columns.length);
  const generated = report.generatedAt || new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

  // Title banner
  ws.mergeCells(1, 1, 1, colCount);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = `TradeDesk — ${report.id}: ${report.name}`;
  titleCell.font = { bold: true, size: 13, color: { argb: 'FF111827' } };
  titleCell.alignment = { vertical: 'middle' };
  ws.getRow(1).height = 24;

  // Subtitle / metadata
  ws.mergeCells(2, 1, 2, colCount);
  const metaCell = ws.getCell(2, 1);
  metaCell.value = `Generated: ${generated}   |   Rows: ${report.rows.length}   |   Read-only SAP TRM Control Tower`;
  metaCell.font = { size: 9, color: { argb: 'FF5B6474' } };
  ws.getRow(2).height = 18;

  // Blank spacer
  ws.getRow(3).height = 6;

  // Styled header row (row 4)
  const headerRow = ws.getRow(4);
  headerRow.values = report.columns.map(humanHeader);
  headerRow.height = 22;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: false };
    cell.border = {
      bottom: { style: 'thin', color: { argb: 'FF0F172A' } },
    };
  });

  // Data rows
  report.rows.forEach((r, idx) => {
    const row = ws.addRow(
      report.columns.map((c) => {
        const val = r[c];
        if (val == null || val === '') return '';
        if (typeof val === 'string' && /^-?\d+(\.\d+)?$/.test(val) && (isMoneyCol(c) || isPctCol(c))) {
          return Number(val);
        }
        return val;
      }),
    );
    const isAlt = idx % 2 === 1;
    row.eachCell((cell, colIdx) => {
      const col = report.columns[colIdx - 1];
      cell.font = { size: 9.5, color: { argb: 'FF1F2937' } };
      if (isAlt) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
      cell.border = { bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } } };
      if (isMoneyCol(col) && typeof cell.value === 'number') {
        cell.numFmt = '#,##0.00';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else if (isPctCol(col) && typeof cell.value === 'number') {
        cell.numFmt = '0.00';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        cell.alignment = { vertical: 'middle' };
      }
    });
  });

  // Auto-filter on header row
  ws.autoFilter = {
    from: { row: 4, column: 1 },
    to: { row: Math.max(4, 4 + report.rows.length), column: colCount },
  };

  // Auto-size columns cleanly (capped)
  report.columns.forEach((col, i) => {
    let maxLen = humanHeader(col).length + 2;
    const sample = report.rows.slice(0, 100);
    for (const r of sample) {
      const len = String(r[col] ?? '').length;
      if (len > maxLen) maxLen = len;
    }
    ws.getColumn(i + 1).width = Math.min(42, Math.max(11, maxLen + 2));
  });

  const ab = await wb.xlsx.writeBuffer();
  return Buffer.from(ab as ArrayBuffer);
}

export async function toPdfBuffer(report: ReportResult): Promise<Buffer> {
  // Lazy-require avoids ESM fontkit parse errors in Jest unit tests
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const PDFDocument = require('pdfkit');
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 30, size: 'A4', layout: 'landscape', bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const startX = doc.page.margins.left;
    const bottomY = doc.page.height - doc.page.margins.bottom - 20;
    const cols = report.columns;
    const colWidths = computePdfColWidths(cols, pageWidth);
    const headerHeight = 20;
    const generated = report.generatedAt || new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

    const drawBanner = () => {
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(13).text(`${report.id} — ${report.name}`, startX, 26);
      doc
        .fillColor('#64748B')
        .font('Helvetica')
        .fontSize(8)
        .text(`Generated: ${generated}  |  Total rows: ${report.rows.length}  |  TradeDesk (Read-Only SAP TRM)`, startX, 43);
      doc.moveTo(startX, 56).lineTo(startX + pageWidth, 56).strokeColor('#CBD5E1').lineWidth(0.75).stroke();
      return 64;
    };

    const drawTableHeader = (y: number) => {
      doc.rect(startX, y, pageWidth, headerHeight).fill('#1E293B');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7);
      let x = startX;
      cols.forEach((col, idx) => {
        const align = isMoneyCol(col) || isPctCol(col) ? 'right' : 'left';
        doc.text(humanHeader(col), x + 4, y + 6, {
          width: colWidths[idx] - 8,
          height: headerHeight - 4,
          align,
          ellipsis: true,
        });
        x += colWidths[idx];
      });
      return y + headerHeight;
    };

    let y = drawBanner();
    y = drawTableHeader(y);

    if (report.rows.length === 0) {
      doc.fillColor('#64748B').font('Helvetica').fontSize(9).text('No records found for this report.', startX + 4, y + 12);
    } else {
      const maxRows = Math.min(report.rows.length, 500);
      for (let rIdx = 0; rIdx < maxRows; rIdx++) {
        const row = report.rows[rIdx];
        doc.font('Helvetica').fontSize(6.8);
        let rowHeight = 16;
        cols.forEach((col, cIdx) => {
          const txt = formatCellForPdf(col, row[col]);
          const h = doc.heightOfString(txt, { width: colWidths[cIdx] - 8 });
          if (h + 7 > rowHeight) rowHeight = Math.min(44, h + 7);
        });

        if (y + rowHeight > bottomY) {
          doc.addPage();
          y = drawTableHeader(drawBanner());
        }

        if (rIdx % 2 === 1) {
          doc.rect(startX, y, pageWidth, rowHeight).fill('#F8FAFC');
        }
        doc.fillColor('#1F2937').font('Helvetica').fontSize(6.8);
        let x = startX;
        cols.forEach((col, cIdx) => {
          const txt = formatCellForPdf(col, row[col]);
          const align = isMoneyCol(col) || isPctCol(col) ? 'right' : 'left';
          doc.text(txt, x + 4, y + 4, {
            width: colWidths[cIdx] - 8,
            height: rowHeight - 4,
            align,
            ellipsis: true,
          });
          x += colWidths[cIdx];
        });
        doc.moveTo(startX, y + rowHeight).lineTo(startX + pageWidth, y + rowHeight).strokeColor('#E2E8F0').lineWidth(0.4).stroke();
        y += rowHeight;
      }

      if (report.rows.length > maxRows) {
        if (y + 20 > bottomY) {
          doc.addPage();
          y = drawBanner();
        }
        doc
          .fillColor('#64748B')
          .font('Helvetica-Oblique')
          .fontSize(7.5)
          .text(`Showing first ${maxRows} of ${report.rows.length} rows. Export XLSX or CSV for the complete dataset.`, startX, y + 6);
      }
    }

    // Add page footers
    const range = doc.bufferedPageRange();
    for (let p = 0; p < range.count; p++) {
      doc.switchToPage(range.start + p);
      doc
        .fillColor('#94A3B8')
        .font('Helvetica')
        .fontSize(7)
        .text(`Page ${p + 1} of ${range.count}`, startX, doc.page.height - 22, { width: pageWidth, align: 'right' });
      doc
        .fillColor('#94A3B8')
        .font('Helvetica')
        .fontSize(7)
        .text('TradeDesk · Confidential Audit Extract', startX, doc.page.height - 22, { width: pageWidth / 2, align: 'left' });
    }

    doc.end();
  });
}

function computePdfColWidths(cols: string[], totalWidth: number): number[] {
  const weights = cols.map((c) => {
    if (c === 'counterparty_name' || c === 'message' || c === 'error') return 1.8;
    if (c === 'deal_no' || c === 'bank_ref_no' || c === 'actor_id' || c === 'occurred_at') return 1.3;
    if (c === 'bank_short' || c === 'currency' || c === 'version_no' || c === 'count' || c === 'posted') return 0.7;
    if (c === 'severity' || c === 'rule_id' || c === 'check_id') return 0.8;
    return 1.0;
  });
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  return weights.map((w) => (w / sum) * totalWidth);
}

@Injectable()
export class ReportsService {
  constructor(private readonly data: DataService) {}

  private async loadInstruments(): Promise<ReportInstrumentRow[]> {
    if (this.data.useSnapshot) {
      return (this.data.getSnapshot().instruments || []) as ReportInstrumentRow[];
    }
    const rows = await this.data.prisma.instrument.findMany({ include: { bank: true, counterparty: true } });
    return rows.map((i) => this.data.mapInstrument(i) as ReportInstrumentRow);
  }

  private async loadBankLimits(): Promise<Record<string, unknown>[]> {
    if (this.data.useSnapshot) {
      return (this.data.getSnapshot().bank_limits || []) as Record<string, unknown>[];
    }
    const latest = await this.data.prisma.limitSnapshot.findFirst({ orderBy: { asOf: 'desc' } });
    const snaps = latest
      ? await this.data.prisma.limitSnapshot.findMany({ where: { asOf: latest.asOf }, include: { bank: true } })
      : [];
    return snaps.map((s) => ({
      bank_short: s.bank?.shortCode,
      limit_type: s.limitType,
      sanctioned_inr: Number(s.sanctionedInr || 0),
      used_inr: Number(s.usedInr || 0),
      headroom_inr: Number(s.headroomInr || 0),
      utilisation_pct: Number(s.utilisationPct || 0),
    }));
  }

  private async loadMoneyReleased(): Promise<Record<string, unknown>[]> {
    if (this.data.useSnapshot) {
      return (this.data.getSnapshot().money_released || []) as Record<string, unknown>[];
    }
    const mr = await this.data.prisma.moneyReleased.findMany({ include: { bank: true, instrument: true } });
    return mr.map((m) => ({
      deal_no: m.instrument?.dealNo,
      bank_short: m.bank?.shortCode,
      closed_on: m.closedOn.toISOString().slice(0, 10),
      limit_freed_inr: Number(m.limitFreedInr || 0),
      margin_released_inr: Number(m.marginReleasedInr || 0),
      yearly_commission_avoided_inr: Number(m.yearlyCommissionAvoided || 0),
    }));
  }

  private async loadReconBreaks(): Promise<Record<string, unknown>[]> {
    if (this.data.useSnapshot) {
      return ((this.data.getSnapshot().recon_breaks || []) as Record<string, unknown>[]).map((b) => ({
        ...b,
        bank_short: b.bank_short ?? b.bank ?? 'FI',
      }));
    }
    const brks = await this.data.prisma.reconBreak.findMany({
      include: { bank: true, instrument: true },
      orderBy: { openedAt: 'desc' },
    });
    return brks.map((b) => ({
      check_id: b.checkId,
      break_type: b.breakType,
      bank_short: b.bank?.shortCode || 'FI',
      deal_no: b.instrument?.dealNo,
      field: b.field,
      sap_value: b.sapValue,
      bank_value: b.bankValue,
      diff_inr: Number(b.diffInr || 0),
      status: b.status,
    }));
  }

  private async loadSignoffs(): Promise<Record<string, unknown>[]> {
    if (this.data.useSnapshot) {
      return ((this.data.getSnapshot().signoffs || []) as Record<string, unknown>[]).map((s) => ({
        period: s.period,
        open_breaks: s.open_breaks ?? 0,
        tm_total_inr: Number(s.tm_total_inr ?? 0),
        fi_total_inr: Number(s.fi_total_inr ?? 0),
        bank_total_inr: Number(s.bank_total_inr ?? 0),
        signed_at: s.signed_at ?? '',
      }));
    }
    const so = await this.data.prisma.periodSignoff.findMany({ orderBy: { signedAt: 'desc' } });
    return so.map((s) => ({
      period: s.period,
      open_breaks: s.openBreaks,
      tm_total_inr: Number(s.tmTotalInr || 0),
      fi_total_inr: Number(s.fiTotalInr || 0),
      bank_total_inr: Number(s.bankTotalInr || 0),
      signed_at: s.signedAt.toISOString(),
    }));
  }

  private async loadDrawings(): Promise<Record<string, unknown>[]> {
    if (this.data.useSnapshot) {
      const insts = (this.data.getSnapshot().instruments || []) as ReportInstrumentRow[];
      return insts.flatMap((i) =>
        (i.drawings || []).map((d) => ({
          deal_no: i.deal_no,
          presentation_no: d.presentation_no ?? null,
          amount_inr: Number(d.amount_inr ?? 0),
          paid_date: d.paid_date ?? null,
          boe_no: d.boe_no ?? null,
          boe_date: d.boe_date ?? null,
          realised_date: d.realised_date ?? null,
        })),
      );
    }
    const dr = await this.data.prisma.lcDrawing.findMany({ include: { instrument: true } });
    return dr.map((d) => ({
      deal_no: d.instrument?.dealNo,
      presentation_no: d.presentationNo,
      amount_inr: Number(d.amountInr || 0),
      paid_date: d.paidDate?.toISOString().slice(0, 10) ?? null,
      boe_no: d.boeNo,
      boe_date: d.boeDate?.toISOString().slice(0, 10) ?? null,
      realised_date: d.realisedDate?.toISOString().slice(0, 10) ?? null,
    }));
  }

  async generate(reportId: string): Promise<ReportResult> {
    const id = reportId.toUpperCase();
    const meta = REPORTS_CATALOG.find((r) => r.id === id);
    if (!meta) throw new NotFoundException(`Unknown report ID: ${reportId}`);

    const allInst = await this.loadInstruments();

    switch (id) {
      case 'RP-01':
        return this.pack(
          meta,
          ['deal_no', 'bank_ref_no', 'bank_short', 'counterparty_name', 'bg_type', 'amount_inr', 'end_date', 'claim_expiry_date', 'status'],
          allInst.filter((i) => i.kind === 'ISSUED_BG' || i.kind === 'SBLC'),
        );
      case 'RP-02':
        return this.pack(
          meta,
          ['deal_no', 'bank_ref_no', 'bank_short', 'counterparty_name', 'bg_type', 'amount_inr', 'end_date', 'status'],
          allInst.filter((i) => i.kind === 'RECEIVED_BG'),
        );
      case 'RP-03':
        return this.pack(
          meta,
          ['deal_no', 'bank_ref_no', 'bank_short', 'counterparty_name', 'kind', 'currency', 'amount', 'amount_inr', 'end_date', 'status'],
          allInst.filter((i) => i.kind === 'IMPORT_LC' || i.kind === 'INLAND_LC'),
        );
      case 'RP-04':
        return this.pack(
          meta,
          ['deal_no', 'bank_ref_no', 'bank_short', 'counterparty_name', 'currency', 'amount', 'amount_inr', 'end_date', 'status'],
          allInst.filter((i) => i.kind === 'EXPORT_LC'),
        );
      case 'RP-05': {
        // UI-04: Schedule III split — Ind AS 37 (contingent BGs), Ind AS 109 (financial guarantees), LC commitments + Ind AS 7 restricted FD + CARO 2020
        const rp05Rows = allInst
          .filter((i) => i.direction === 'ISSUED' && i.status !== 'CLOSED')
          .map((i) => {
            const k = String(i.kind || '').toUpperCase();
            const bgType = String(i.bg_type || '').toUpperCase();
            const indAsClass = k.includes('LC') && k !== 'SBLC'
              ? 'LC_COMMITMENT'
              : bgType.includes('FINAN')
                ? 'IND_AS_109_FINANCIAL_GUARANTEE'
                : 'IND_AS_37_CONTINGENT_LIABILITY';
            return {
              ...i,
              ind_as_classification: indAsClass,
              ind_as_7_restricted_fd_inr: Number(i.required_margin_inr || 0),
              caro_2020_flag: bgType.includes('FINAN') ? 'REVIEW_FOR_CARO_2020' : 'OPERATING_GUARANTEE',
            };
          });
        return this.pack(
          meta,
          ['deal_no', 'kind', 'ind_as_classification', 'bank_short', 'counterparty_name', 'amount_inr', 'ind_as_7_restricted_fd_inr', 'caro_2020_flag', 'status'],
          rp05Rows,
        );
      }
      case 'RP-06':
        return this.pack(
          meta,
          ['bank_short', 'limit_type', 'sanctioned_inr', 'used_inr', 'headroom_inr', 'utilisation_pct'],
          await this.loadBankLimits(),
        );
      case 'RP-07':
        return this.pack(
          meta,
          ['deal_no', 'bank_short', 'kind', 'amount_inr', 'commission_rate', 'required_margin_inr', 'commission_wasted_to_date'],
          allInst.filter((i) => i.direction === 'ISSUED'),
        );
      case 'RP-08':
        return this.pack(
          meta,
          ['deal_no', 'bank_short', 'counterparty_name', 'amount_inr', 'maturity_date', 'status'],
          allInst.filter((i) => i.maturity_date).sort((a, b) => (a.maturity_date || '').localeCompare(b.maturity_date || '')),
        );
      case 'RP-09':
        return this.pack(
          meta,
          ['deal_no', 'bank_short', 'kind', 'amount_inr', 'end_date', 'days_to_end', 'status'],
          allInst.filter((i) => i.status !== 'CLOSED').sort((a, b) => (a.end_date || '').localeCompare(b.end_date || '')),
        );
      case 'RP-10':
        return this.pack(
          meta,
          ['deal_no', 'bank_ref_no', 'bank_short', 'counterparty_name', 'amount_inr', 'claim_expiry_date', 'days_overdue', 'commission_wasted_to_date'],
          allInst.filter((i) => i.status === 'OVERDUE_FOR_CLOSURE'),
        );
      case 'RP-11':
        return this.pack(
          meta,
          ['deal_no', 'bank_short', 'closed_on', 'limit_freed_inr', 'margin_released_inr', 'yearly_commission_avoided_inr'],
          await this.loadMoneyReleased(),
        );
      case 'RP-12': {
        const rows = this.data.useSnapshot
          ? allInst.flatMap((i) => (i.versions || []).map((v) => ({ deal_no: i.deal_no, ...v })))
          : (await this.data.prisma.instrumentVersion.findMany({ include: { instrument: true }, orderBy: { loadedAt: 'desc' }, take: 500 })).map((v) => ({
              deal_no: v.instrument?.dealNo,
              version_no: v.versionNo,
              change_type: v.changeType,
              field: v.field,
              old_value: v.oldValue,
              new_value: v.newValue,
              effective_date: v.effectiveDate?.toISOString().slice(0, 10),
            }));
        return this.pack(meta, ['deal_no', 'version_no', 'change_type', 'field', 'old_value', 'new_value', 'effective_date'], rows);
      }
      case 'RP-13':
        return this.pack(
          meta,
          ['check_id', 'break_type', 'bank_short', 'deal_no', 'field', 'sap_value', 'bank_value', 'diff_inr', 'status'],
          await this.loadReconBreaks(),
        );
      case 'RP-14':
        return this.pack(
          meta,
          ['period', 'open_breaks', 'tm_total_inr', 'fi_total_inr', 'bank_total_inr', 'signed_at'],
          await this.loadSignoffs(),
        );
      case 'RP-15': {
        const rows = this.data.useSnapshot
          ? allInst.flatMap((i) =>
              (i.flows || [])
                .filter((f) => f.category === 'COMMISSION' || f.category === 'GST')
                .map((f) => ({ deal_no: i.deal_no, bank_short: i.bank_short, ...f })),
            )
          : (await this.data.prisma.flow.findMany({ where: { category: { in: ['COMMISSION', 'GST'] } }, include: { instrument: { include: { bank: true } } }, take: 1000 })).map((c) => ({
              deal_no: c.instrument?.dealNo,
              bank_short: c.instrument?.bank?.shortCode || '',
              sap_flow_id: c.sapFlowId,
              category: c.category,
              amount: Number(c.amount),
              currency: c.currency,
              due_date: c.dueDate?.toISOString().slice(0, 10),
              posted: c.posted,
            }));
        return this.pack(meta, ['deal_no', 'bank_short', 'sap_flow_id', 'category', 'amount', 'currency', 'due_date', 'posted'], rows);
      }
      case 'RP-16':
        return this.pack(
          meta,
          ['deal_no', 'bank_ref_no', 'bank_short', 'counterparty_name', 'amount_inr', 'status'],
          allInst.filter((i) => i.status === 'INVOKED'),
        );
      case 'RP-17': {
        const agg: Record<string, { counterparty_name: string; count: number; exposure_inr: number }> = {};
        for (const i of allInst) {
          if (i.status === 'CLOSED' || i.direction !== 'ISSUED' || !String(i.kind || '').includes('BG')) continue;
          const k = i.counterparty_name || 'Unknown';
          agg[k] = agg[k] || { counterparty_name: k, count: 0, exposure_inr: 0 };
          agg[k].count += 1;
          agg[k].exposure_inr += Number(i.amount_inr || 0);
        }
        return this.pack(
          meta,
          ['counterparty_name', 'count', 'exposure_inr'],
          Object.values(agg).sort((a, b) => b.exposure_inr - a.exposure_inr),
        );
      }
      case 'RP-18': {
        const rows = this.data.useSnapshot
          ? allInst.flatMap((i) => (i.validations || []).map((v) => ({ deal_no: i.deal_no, ...v })))
          : (await this.data.prisma.validationResult.findMany({ include: { instrument: true }, orderBy: { createdAt: 'desc' }, take: 1000 })).map((v) => ({
              deal_no: v.instrument?.dealNo,
              rule_id: v.ruleId,
              severity: v.severity,
              message: v.message,
            }));
        return this.pack(meta, ['deal_no', 'rule_id', 'severity', 'message'], rows);
      }
      case 'RP-19':
        return this.pack(
          meta,
          ['deal_no', 'presentation_no', 'amount_inr', 'paid_date', 'boe_no', 'boe_date', 'realised_date'],
          await this.loadDrawings(),
        );
      case 'RP-20': {
        const rows = this.data.useSnapshot
          ? ((this.data.getSnapshot().event_log || []) as Record<string, unknown>[])
          : (await this.data.prisma.eventLog.findMany({ orderBy: { occurredAt: 'desc' }, take: 1000 })).map((e) => ({
              occurred_at: e.occurredAt.toISOString(),
              actor_type: e.actorType,
              actor_id: e.actorId,
              entity: e.entity,
              entity_id: e.entityId,
              event_type: e.eventType,
            }));
        return this.pack(meta, ['occurred_at', 'actor_type', 'actor_id', 'entity', 'entity_id', 'event_type'], rows);
      }
      case 'RP-21': {
        const rows = this.data.useSnapshot
          ? ((this.data.getSnapshot().pipeline_runs || []) as Record<string, unknown>[])
          : (await this.data.prisma.pipelineRun.findMany({ orderBy: { startedAt: 'desc' }, take: 100 })).map((r) => ({
              id: Number(r.id),
              as_of: r.asOf.toISOString().slice(0, 10),
              source_mode: r.sourceMode,
              status: r.status,
              started_at: r.startedAt.toISOString(),
              finished_at: r.finishedAt?.toISOString() || '',
              error: r.error || '',
            }));
        return this.pack(meta, ['id', 'as_of', 'source_mode', 'status', 'started_at', 'finished_at', 'error'], rows);
      }
      default:
        throw new NotFoundException(`Report not implemented: ${id}`);
    }
  }

  private pack(meta: { id: string; name: string }, columns: string[], rows: unknown[]): ReportResult {
    return serializeJson({
      id: meta.id,
      name: meta.name,
      columns,
      rows: rows as Record<string, unknown>[],
      generatedAt: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
    });
  }
}
