import { Controller, Get, Headers, Param, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { DataService } from '../data.service';
import { REPORTS_CATALOG, ReportsService, toCsv, toPdfBuffer, toXlsxBuffer } from '../reports.service';

@ApiTags('Reports')
@Controller()
export class ReportsController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
  ) {}

  @Get('reports')
  async listReports() {
    const asOf = await this.data.getAsOfDate();
    return { asOf, catalog: REPORTS_CATALOG };
  }

  @Get('reports/audit-pack')
  async getAuditPack(
    @Query('format') format = 'pdf',
    @Query('period') period: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const asOf = await this.data.getAsOfDate();
    const labelPeriod = period || asOf.slice(0, 7);
    let insts: any[] = [];
    let breaks: any[] = [];
    let signoffs: any[] = [];
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      insts = snap.instruments || [];
      breaks = snap.recon_breaks || [];
      signoffs = snap.signoffs || [];
    } else {
      const [dbInsts, dbBreaks, dbSignoffs] = await Promise.all([
        this.data.prisma.instrument.findMany(),
        this.data.prisma.reconBreak.findMany(),
        this.data.prisma.periodSignoff.findMany({ orderBy: { signedAt: 'desc' } }),
      ]);
      insts = dbInsts.map((i) => ({
        status: i.status,
        direction: i.direction,
        amount_inr: i.amountInr ? Number(i.amountInr) : 0,
        required_margin_inr: i.requiredMarginInr ? Number(i.requiredMarginInr) : 0,
      }));
      breaks = dbBreaks.map((b) => ({
        status: b.status,
        diff_inr: b.diffInr ? Number(b.diffInr) : 0,
      }));
      signoffs = dbSignoffs.map((s) => ({ period: s.period }));
    }
    const openIssued = insts.filter((i) => i.status !== 'CLOSED' && String(i.direction || '').toUpperCase() !== 'RECEIVED');
    const overdue = openIssued.filter((i) => i.status === 'OVERDUE_FOR_CLOSURE' || i.status === 'READY_TO_CLOSE');
    const totalExposure = openIssued.reduce((s, i) => s + Number(i.amount_inr || 0), 0);
    const totalMargin = openIssued.reduce((s, i) => s + Number(i.required_margin_inr || 0), 0);

    const report = {
      id: 'AUDIT-PACK',
      name: `Month-End Audit Pack (${labelPeriod})`,
      audience: 'Statutory Audit / CFO / Finance',
      asOf,
      columns: ['Section', 'Metric', 'Count', 'Amount_INR', 'Notes'],
      rows: [
        { Section: 'Ind AS 37', Metric: 'Open Issued LC/BG Contingent Liability', Count: openIssued.length, Amount_INR: totalExposure, Notes: `As of ${asOf}` },
        { Section: 'Ind AS 7', Metric: 'Margin FD Held (Restricted)', Count: openIssued.length, Amount_INR: totalMargin, Notes: 'Against live issued LC/BG' },
        { Section: 'UC1 Closure', Metric: 'Overdue / Ready-to-Close', Count: overdue.length, Amount_INR: overdue.reduce((s, i) => s + Number(i.amount_inr || 0), 0), Notes: 'Pending cancellation advice' },
        { Section: 'Reconciliation', Metric: 'Open / In-Progress Recon Breaks', Count: breaks.filter((b) => b.status === 'OPEN' || b.status === 'IN_PROGRESS').length, Amount_INR: breaks.reduce((s, b) => s + Math.abs(Number(b.diff_inr || 0)), 0), Notes: 'TRM vs FI vs Bank' },
        { Section: 'Period Close', Metric: 'Sign-offs Recorded', Count: signoffs.length, Amount_INR: 0, Notes: signoffs[0]?.period ? `Latest: ${signoffs[0].period}` : 'None yet' },
      ],
    };

    const fmt = (format || 'pdf').toLowerCase();
    if (fmt === 'json') return report;
    if (fmt === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="audit-pack-${labelPeriod}.csv"`);
      return toCsv(report.columns, report.rows);
    }
    if (fmt === 'xlsx') {
      const buf = await toXlsxBuffer(report as any);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="audit-pack-${labelPeriod}.xlsx"`);
      res.end(buf);
      return;
    }
    const buf = await toPdfBuffer(report as any);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="audit-pack-${labelPeriod}.pdf"`);
    res.end(buf);
  }

  @Get('reports/:id')
  async getReport(
    @Param('id') id: string,
    @Query('format') format = 'json',
    @Query('bank') bank: string | undefined,
    @Query('status') status: string | undefined,
    @Headers('x-dev-user') email: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const user = await this.data.getUser(email);
    const rawReport = await this.reports.generate(id);
    const bankF = (bank || '').trim().toUpperCase();
    const statusF = (status || '').trim().toUpperCase();
    const cols = rawReport.columns || [];
    const hasBankCol = cols.some((c) => ['bank', 'bank_short', 'Bank'].includes(c));
    const hasStatusCol = cols.some((c) => ['status', 'Status'].includes(c));
    const filteredRows = (rawReport.rows || []).filter((r: any) => {
      if (bankF && hasBankCol) {
        const rb = String(r.bank ?? r.bank_short ?? r.Bank ?? '').toUpperCase();
        if (!rb.includes(bankF)) return false;
      }
      if (statusF && hasStatusCol) {
        const rs = String(r.status ?? r.Status ?? '').toUpperCase();
        if (rs !== statusF) return false;
      }
      return true;
    });
    const skippedFilters: string[] = [];
    if (bankF && !hasBankCol) skippedFilters.push(`bank=${bankF}`);
    if (statusF && !hasStatusCol) skippedFilters.push(`status=${statusF}`);
    const report = {
      ...rawReport,
      rows: filteredRows,
      ...(skippedFilters.length > 0 ? { filter_note: `Report has no matching column for: ${skippedFilters.join(', ')}` } : {}),
    };
    const fmt = (format || 'json').toLowerCase();

    if (fmt === 'csv' || fmt === 'xlsx' || fmt === 'pdf') {
      await this.data.logEvent(user, 'REPORT_EXPORTED', 'report', report.id, null, {
        format: fmt,
        rows: report.rows.length,
        name: report.name,
        bank: bankF || null,
        status: statusF || null,
      });
    }

    if (fmt === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${report.id.toLowerCase()}.csv"`);
      return toCsv(report.columns, report.rows);
    }
    if (fmt === 'xlsx') {
      const buf = await toXlsxBuffer(report);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${report.id.toLowerCase()}.xlsx"`);
      res.end(buf);
      return;
    }
    if (fmt === 'pdf') {
      const buf = await toPdfBuffer(report);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${report.id.toLowerCase()}.pdf"`);
      res.end(buf);
      return;
    }
    return report;
  }
}
