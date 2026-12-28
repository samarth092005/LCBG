import { ConflictException, ForbiddenException } from '@nestjs/common';
import { AiService } from './ai.service';
import { ApiController } from './api.controller';
import { DataService, serializeJson } from './data.service';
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
    const ctrl = new ApiController(mockData, {} as ReportsService, new AiService());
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
    const ctrl = new ApiController(mockData, {} as ReportsService, new AiService());
    await expect(ctrl.createSignoff({ period: '2027-03' }, 'finance@demo.local')).rejects.toThrow(ConflictException);
  });
});
