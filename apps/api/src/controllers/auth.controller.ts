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
import { Public } from '../common/auth.guard';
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

@ApiTags('Auth')
@Controller()
export class AuthController {
  constructor(
    private readonly data: DataService,
    private readonly reports: ReportsService,
    private readonly ai: AiService,
    private readonly auth: AuthService,
  ) {}

  @Public()
  @Get('health')
  getHealth() {
    return {
      status: 'ok',
      dbConnected: this.data.prisma.isConnected,
      demoSnapshot: this.data.useSnapshot,
    };
  }

  @Public()
  @Post('auth/login')
  login(@Body() body: { email?: string; password?: string }) {
    return this.auth.login(body?.email || '', body?.password || '');
  }

  @Get('auth/me')
  me(@Headers('authorization') authHeader?: string) {
    const verified = this.auth.verifyToken(authHeader);
    if (!verified) {
      throw new ForbiddenException('Missing or invalid bearer token.');
    }
    return { user: verified };
  }
}
