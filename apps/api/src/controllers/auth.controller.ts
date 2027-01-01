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
import { LoginDto } from '../dto/write-endpoints.dto';
import { EngineClientService } from '../engine-client.service';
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
    private readonly engine: EngineClientService,
  ) {}

  @Public()
  @Get('health')
  async getHealth() {
    const clock = await this.data.getClockInfo();
    return {
      status: 'ok',
      commitSha: process.env.COMMIT_SHA || process.env.GIT_COMMIT || 'dev',
      dbConnected: this.data.prisma.isConnected,
      demoSnapshot: this.data.useSnapshot,
      asOf: clock.as_of,
      clockMode: clock.mode,
    };
  }

  @Public()
  @Get('ready')
  async getReady() {
    const engineHealth = await this.engine.checkHealth();
    return {
      status: engineHealth.ok ? 'ready' : 'degraded',
      dbConnected: this.data.prisma.isConnected,
      demoSnapshot: this.data.useSnapshot,
      engine: engineHealth,
    };
  }

  @Public()
  @Post('auth/login')
  login(@Body() body: LoginDto) {
    return this.auth.login(body.email, body.password);
  }

  @Public()
  @Post('auth/demo-login')
  demoLogin(@Body() body: { email?: string }) {
    if (process.env.DEMO_AUTO_LOGIN !== 'true') {
      throw new ForbiddenException('Demo auto-login is disabled.');
    }
    const allowed = new Set(['maker@demo.local', 'approver@demo.local', 'viewer@demo.local']);
    const email = String(body?.email || '').trim().toLowerCase();
    if (!allowed.has(email)) {
      throw new ForbiddenException('Only demo persona accounts are allowed for auto-login.');
    }
    const demoPw = (process.env.DEMO_USER_PASSWORD || '').trim();
    if (!demoPw) {
      throw new ForbiddenException('DEMO_USER_PASSWORD is not configured on the server.');
    }
    return this.auth.login(email, demoPw);
  }

  @Post('auth/logout')
  logout(@Headers('authorization') authHeader?: string) {
    this.auth.revokeToken(authHeader);
    return { ok: true };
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
