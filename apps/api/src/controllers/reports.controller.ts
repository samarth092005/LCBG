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

  @Get('reports/:id')
  async getReport(
    @Param('id') id: string,
    @Query('format') format = 'json',
    @Headers('x-dev-user') email: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const user = await this.data.getUser(email);
    const report = await this.reports.generate(id);
    const fmt = (format || 'json').toLowerCase();

    if (fmt === 'csv' || fmt === 'xlsx' || fmt === 'pdf') {
      await this.data.logEvent(user, 'REPORT_EXPORTED', 'report', report.id, null, {
        format: fmt,
        rows: report.rows.length,
        name: report.name,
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
