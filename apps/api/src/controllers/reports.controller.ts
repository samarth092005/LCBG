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

@ApiTags('Reports')
@Controller()
export class ReportsController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
    private readonly ai: AiService,
    private readonly auth: AuthService,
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
    @Res({ passthrough: true }) res: Response,
  ) {
    const report = await this.reports.generate(id);
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${report.id.toLowerCase()}.csv"`);
      return toCsv(report.columns, report.rows);
    }
    if (format === 'xlsx') {
      const buf = await toXlsxBuffer(report);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${report.id.toLowerCase()}.xlsx"`);
      res.end(buf);
      return;
    }
    if (format === 'pdf') {
      const buf = await toPdfBuffer(report);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${report.id.toLowerCase()}.pdf"`);
      res.end(buf);
      return;
    }
    return report;
  }
}
