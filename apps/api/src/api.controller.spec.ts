import {
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  NotImplementedException,
  UnauthorizedException,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { AiService } from './ai.service';
import { AuthService } from './auth.service';
import { InstrumentsController } from './controllers/instruments.controller';
import { ReconController } from './controllers/recon.controller';
import { DataService, serializeJson } from './data.service';
import { OidcGuard } from './oidc.guard';
import { REPORTS_CATALOG, ReportsService, toCsv } from './reports.service';

describe('LCBG API Unit Tests (Issue #29)', () => {
  test('REPORTS_CATALOG includes all RP-01..RP-21', () => {
    expect(REPORTS_CATALOG).toHaveLength(21);
    expect(REPORTS_CATALOG[0].id).toBe('RP-01');
    expect(REPORTS_CATALOG[20].id).toBe('RP-21');
  });

  test('toCsv escapes commas and quotes properly', () => {
    const csv = toCsv(['a', 'b'], [{ a: 'hello, "world"', b: 42 }]);
    expect(csv).toBe('a,b\n"hello, ""world""",42');
  });

  test('serializeJson converts BigInt cleanly', () => {
    const out = serializeJson({ id: BigInt(123456), nested: { n: BigInt(9) } });
    expect(out).toEqual({ id: '123456', nested: { n: '9' } });
  });

  test('getPostings blocks non-finance roles (RBAC)', async () => {
    const mockData = {
      getUser: jest.fn().mockResolvedValue({ email: 'viewer@demo.local', role: 'VIEWER', profit_centers: [] }),
      prisma: { fiPosting: { findMany: jest.fn() } },
    } as unknown as DataService;
    const ctrl = new InstrumentsController(mockData, {} as ReportsService, new AiService(), new AuthService());
    await expect(ctrl.getPostings('1', 'viewer@demo.local')).rejects.toThrow(ForbiddenException);
  });

  test('createSignoff returns 409 when blocking open break exceeds threshold', async () => {
    const mockData = {
      getUser: jest.fn().mockResolvedValue({ id: '1', email: 'finance@demo.local', role: 'FINANCE', profit_centers: [] }),
      getSettingsMap: jest.fn().mockResolvedValue({ signoff_max_open_break_inr: 100000 }),
      prisma: {
        reconBreak: { findMany: jest.fn().mockResolvedValue([{ id: BigInt(1), diffInr: 250000 }]) },
      },
    } as unknown as DataService;
    const ctrl = new ReconController(mockData, {} as ReportsService, new AiService(), new AuthService());
    await expect(ctrl.createSignoff({ period: '2027-03' }, 'finance@demo.local')).rejects.toThrow(ConflictException);
  });

  test('export.csv route is declared before instruments/:id (no shadowing)', () => {
    const src = fs.readFileSync(path.join(__dirname, 'controllers', 'instruments.controller.ts'), 'utf-8');
    const exportIdx = src.indexOf("@Get('instruments/export.csv')");
    const detailIdx = src.indexOf("@Get('instruments/:id')");
    expect(exportIdx).toBeGreaterThan(-1);
    expect(detailIdx).toBeGreaterThan(-1);
    expect(exportIdx).toBeLessThan(detailIdx);
  });

  test('getInstrument enforces BUSINESS profit_center RBAC in snapshot mode', async () => {
    const mockData = {
      useSnapshot: true,
      getUser: jest.fn().mockResolvedValue({
        email: 'projects@demo.local',
        role: 'BUSINESS',
        profit_centers: ['PC-A'],
      }),
      getSnapshot: jest.fn().mockReturnValue({
        instruments: [{ id: 1, deal_no: 'D-1', profit_center: 'PC-B' }],
        alerts: [],
        recon_breaks: [],
        event_log: [],
      }),
    } as unknown as DataService;
    const ctrl = new InstrumentsController(mockData, {} as ReportsService, new AiService(), new AuthService());
    await expect(ctrl.getInstrument('D-1', 'projects@demo.local')).rejects.toThrow(ForbiddenException);
  });

  test('OidcGuard fails closed when OIDC_ENABLED=true', () => {
    const prev = process.env.OIDC_ENABLED;
    process.env.OIDC_ENABLED = 'true';
    try {
      const guard = new OidcGuard();
      const makeCtx = (url: string, auth?: string) =>
        ({
          switchToHttp: () => ({
            getRequest: () => ({ url, headers: auth ? { authorization: auth } : {} }),
          }),
        }) as unknown as ExecutionContext;

      expect(guard.canActivate(makeCtx('/api/v1/health'))).toBe(true);
      expect(() => guard.canActivate(makeCtx('/api/v1/instruments'))).toThrow(UnauthorizedException);
      expect(() =>
        guard.canActivate(makeCtx('/api/v1/instruments', 'Bearer dummy-token-that-is-long-enough')),
      ).toThrow(NotImplementedException);
    } finally {
      if (prev === undefined) delete process.env.OIDC_ENABLED;
      else process.env.OIDC_ENABLED = prev;
    }
  });

  test('ReportsService returns consistent columns for RP-13, RP-14, RP-19 in snapshot mode', async () => {
    const mockData = {
      useSnapshot: true,
      getSnapshot: jest.fn().mockReturnValue({
        instruments: [{ deal_no: 'D-1', drawings: [{ presentation_no: 1, amount_inr: 1000 }] }],
        recon_breaks: [{ check_id: 'R1', bank: 'HDFC', status: 'OPEN' }],
        signoffs: [{ period: '2027-03', open_breaks: 0 }],
      }),
    } as unknown as DataService;
    const reports = new ReportsService(mockData);
    const rp13 = await reports.generate('RP-13');
    const rp14 = await reports.generate('RP-14');
    const rp19 = await reports.generate('RP-19');
    expect(rp13.columns).toContain('bank_short');
    expect(rp13.rows[0].bank_short).toBe('HDFC');
    expect(rp14.columns).toEqual(['period', 'open_breaks', 'tm_total_inr', 'fi_total_inr', 'bank_total_inr', 'signed_at']);
    expect(rp19.columns).toEqual(['deal_no', 'presentation_no', 'amount_inr', 'paid_date', 'boe_no', 'boe_date', 'realised_date']);
    expect(rp19.rows).toHaveLength(1);
  });
});
