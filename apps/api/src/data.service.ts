import { Injectable, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { normalizeRole, type AppRole } from './auth.service';
import type { InstrumentDto, SnapshotInstrument, SnapshotPayload, SnapshotUser } from './common/types';
import { PrismaService } from './prisma.service';

export interface DevUser {
  id?: string;
  email: string;
  name: string;
  role: AppRole;
  is_finance_controller: boolean;
  profit_centers: string[];
}

interface PrismaInstrumentLike {
  id: bigint | number;
  companyCode: string | null;
  dealNo: string;
  kind: string;
  bgType: string | null;
  bgStructure: string | null;
  direction: string;
  bankId: bigint | number | null;
  bank?: { shortCode?: string | null; name?: string | null; swiftBic?: string | null } | null;
  bankRefNo: string | null;
  counterpartyId: bigint | number | null;
  counterparty?: { legalName?: string | null } | null;
  amount: unknown;
  currency: string;
  amountInr: unknown;
  tolerancePct: unknown;
  startDate: Date | null;
  endDate: Date | null;
  claimExpiryDate: Date | null;
  latestShipmentDate: Date | null;
  maturityDate: Date | null;
  releaseDate: Date | null;
  cancellationDate: Date | null;
  contractEndDate: Date | null;
  profitCenter: string | null;
  costCenter: string | null;
  business: string | null;
  marginPct: unknown;
  commissionRate: unknown;
  marginFdNo: string | null;
  requiredMarginInr: unknown;
  firstDemand: boolean;
  autoRenewal: boolean;
  eBg: boolean;
  neslEbgId: string | null;
  status: string;
  milestone: string | null;
  versionNo: number;
  daysToEnd: number | null;
  daysToClaimExpiry: number | null;
  daysOverdue: number | null;
  commissionWastedToDate: unknown;
  closureItemsDone: number;
  closureItemsTotal: number;
  dataIssue: boolean;
  sourceMissing: boolean;
  links?: { refNo: string }[];
  documents?: { docType: string }[];
}

export function serializeJson<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
  );
}

@Injectable()
export class DataService {
  private cachedSnapshot: SnapshotPayload | null = null;
  private snapshotPath: string | null = null;

  constructor(readonly prisma: PrismaService) {}

  getSnapshot(): SnapshotPayload {
    if (this.cachedSnapshot) return this.cachedSnapshot;
    const candidates = [
      path.resolve(process.cwd(), '../../data/inbox/sap/engine_snapshot.json'),
      path.resolve(process.cwd(), 'data/inbox/sap/engine_snapshot.json'),
      '/data/inbox/sap/engine_snapshot.json',
    ];
    const found = candidates.find((p) => fs.existsSync(p));
    if (!found) return {};
    this.snapshotPath = found;
    this.cachedSnapshot = JSON.parse(fs.readFileSync(found, 'utf-8')) as SnapshotPayload;
    return this.cachedSnapshot;
  }

  persistSnapshot(): void {
    if (this.snapshotPath && this.cachedSnapshot) {
      try {
        fs.writeFileSync(this.snapshotPath, JSON.stringify(this.cachedSnapshot, null, 2), 'utf-8');
      } catch {
        // Ignore read-only volume write errors
      }
    }
  }

  get useSnapshot(): boolean {
    if (process.env.FORCE_DEMO_SNAPSHOT === 'true') {
      const snap = this.getSnapshot();
      return Object.keys(snap).length > 0;
    }
    if (this.prisma.isConnected) return false;
    const snap = this.getSnapshot();
    return Object.keys(snap).length > 0;
  }

  async getUser(emailHeader?: string): Promise<DevUser> {
    const email = emailHeader?.trim();
    if (this.useSnapshot) {
      const users: SnapshotUser[] = this.getSnapshot().users || [];
      const u = email ? users.find((x) => x.email === email) : undefined;
      if (u) {
        return {
          id: String(u.id ?? ''),
          email: u.email,
          name: u.name,
          role: normalizeRole(u.role),
          is_finance_controller: Boolean(u.is_finance_controller),
          profit_centers: u.profit_centers || [],
        };
      }
      const lower = (email || '').toLowerCase();
      if (lower === 'maker@demo.local') {
        return { id: 'maker-1', email: 'maker@demo.local', name: 'Amit Kulkarni', role: 'MAKER', is_finance_controller: false, profit_centers: [] };
      }
      if (lower === 'approver@demo.local') {
        return { id: 'approver-1', email: 'approver@demo.local', name: 'Vikram Mehta', role: 'APPROVER', is_finance_controller: true, profit_centers: [] };
      }
      if (lower === 'viewer@demo.local') {
        return { id: 'viewer-1', email: 'viewer@demo.local', name: 'Kavita Shah', role: 'VIEWER', is_finance_controller: false, profit_centers: [] };
      }
    }
    if (this.prisma.isConnected) {
      // Demo logins are not rows in app_user. Map them first, so actions are never
      // attributed to another user (the old fallback picked the first CFO row).
      const demo: Record<string, DevUser> = {
        'maker@demo.local': { id: 'treasury-1', email: 'maker@demo.local', name: 'Amit Kulkarni', role: normalizeRole('TREASURY'), is_finance_controller: false, profit_centers: [] },
        'approver@demo.local': { id: 'approver-1', email: 'approver@demo.local', name: 'Vikram Mehta', role: normalizeRole('APPROVER'), is_finance_controller: true, profit_centers: [] },
      };
      const demoUser = email ? demo[email.toLowerCase()] : undefined;
      if (demoUser) return demoUser;
      if (email) {
        const found = await this.prisma.appUser.findUnique({ where: { email } });
        if (found) {
          return {
            id: found.id.toString(),
            email: found.email,
            name: found.name,
            role: normalizeRole(found.role),
            is_finance_controller: found.isFinanceController,
            profit_centers: found.profitCenters || [],
          };
        }
      }
      const cfo = await this.prisma.appUser.findFirst({ where: { role: 'CFO', active: true } });
      if (cfo) {
        return {
          id: cfo.id.toString(),
          email: cfo.email,
          name: cfo.name,
          role: normalizeRole(cfo.role),
          is_finance_controller: cfo.isFinanceController,
          profit_centers: cfo.profitCenters || [],
        };
      }
    }
    throw new UnauthorizedException('Authentication required — no default CFO fallback.');
  }

  async getAsOfDate(): Promise<string> {
    if (process.env.AS_OF_DATE) {
      return process.env.AS_OF_DATE;
    }
    if (this.useSnapshot) {
      return this.getSnapshot().as_of || new Date().toISOString().slice(0, 10);
    }
    const demoClock = await this.prisma.setting.findUnique({ where: { key: 'demo_as_of' } }).catch(() => null);
    if (demoClock?.value && typeof demoClock.value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(demoClock.value)) {
      return demoClock.value;
    }
    const latestRun = await this.prisma.pipelineRun.findFirst({
      where: { status: 'SUCCESS' },
      orderBy: { finishedAt: 'desc' },
    });
    if (latestRun?.asOf) {
      return latestRun.asOf.toISOString().slice(0, 10);
    }
    return new Date().toISOString().slice(0, 10);
  }

  /** FND-06: Single clock service shared by /health, dashboard, register, and case pages. */
  async getClockInfo(): Promise<{ as_of: string; mode: 'DEMO' | 'LIVE'; label: string }> {
    const sourceMode = String(process.env.SOURCE_MODE || 'dummy').toLowerCase();
    const isLive = sourceMode === 's21' && String(process.env.S21_ENABLED || 'false').toLowerCase() === 'true';
    const asOf = isLive ? new Date().toISOString().slice(0, 10) : await this.getAsOfDate();
    return {
      as_of: asOf,
      mode: isLive ? 'LIVE' : 'DEMO',
      label: isLive ? `Live date ${asOf}` : `Demo date ${asOf}`,
    };
  }

  async getSettingsMap(): Promise<Record<string, unknown>> {
    if (this.useSnapshot) {
      return { ...(this.getSnapshot().settings || {}) };
    }
    const rows = await this.prisma.setting.findMany();
    const map: Record<string, unknown> = {};
    for (const r of rows) {
      map[r.key] = r.value;
    }
    return map;
  }

  async getScopedInstruments(user: DevUser, business?: string): Promise<SnapshotInstrument[]> {
    if (this.useSnapshot) {
      let rows: SnapshotInstrument[] = this.getSnapshot().instruments || [];
      if (user.role === 'MAKER' && user.profit_centers.length > 0) {
        rows = rows.filter((i) => Boolean(i.profit_center && user.profit_centers.includes(i.profit_center)));
      }
      if (business && business !== 'All') {
        rows = rows.filter((i) => i.business === business);
      }
      return rows;
    }
    const where: { profitCenter?: { in: string[] }; business?: string } = {};
    if (user.role === 'MAKER' && user.profit_centers.length > 0) {
      where.profitCenter = { in: user.profit_centers };
    }
    if (business && business !== 'All') {
      where.business = business;
    }
    return (await this.prisma.instrument.findMany({
      where,
      include: { bank: true, counterparty: true, links: true, documents: true },
      orderBy: [{ endDate: 'asc' }, { id: 'asc' }],
    })) as unknown as SnapshotInstrument[];
  }

  /** Pure row mapper — NEVER re-derives status, milestones, or limits (engine is sole source of truth). */
  mapInstrument(raw: SnapshotInstrument | PrismaInstrumentLike): InstrumentDto {
    if (this.useSnapshot && !('bankId' in raw) && 'bank_short' in raw) {
      return raw as unknown as InstrumentDto;
    }
    const i = raw as PrismaInstrumentLike;
    return {
      id: Number(i.id),
      company_code: i.companyCode,
      deal_no: i.dealNo,
      kind: i.kind,
      bg_type: i.bgType,
      bg_structure: i.bgStructure,
      direction: i.direction,
      bank_id: i.bankId ? Number(i.bankId) : null,
      bank_short: i.bank?.shortCode || null,
      bank_name: i.bank?.name || null,
      bank_swift: i.bank?.swiftBic || null,
      bank_ref_no: i.bankRefNo,
      counterparty_id: i.counterpartyId ? Number(i.counterpartyId) : null,
      counterparty_name: i.counterparty?.legalName || null,
      amount: Number(i.amount),
      currency: i.currency,
      amount_inr: Number(i.amountInr ?? i.amount),
      tolerance_pct: Number(i.tolerancePct ?? 0),
      start_date: i.startDate ? i.startDate.toISOString().slice(0, 10) : null,
      end_date: i.endDate ? i.endDate.toISOString().slice(0, 10) : null,
      claim_expiry_date: i.claimExpiryDate ? i.claimExpiryDate.toISOString().slice(0, 10) : null,
      latest_shipment_date: i.latestShipmentDate ? i.latestShipmentDate.toISOString().slice(0, 10) : null,
      maturity_date: i.maturityDate ? i.maturityDate.toISOString().slice(0, 10) : null,
      release_date: i.releaseDate ? i.releaseDate.toISOString().slice(0, 10) : null,
      cancellation_date: i.cancellationDate ? i.cancellationDate.toISOString().slice(0, 10) : null,
      contract_end_date: i.contractEndDate ? i.contractEndDate.toISOString().slice(0, 10) : null,
      profit_center: i.profitCenter,
      cost_center: i.costCenter,
      business: i.business,
      margin_pct: i.marginPct != null ? Number(i.marginPct) : null,
      commission_rate: i.commissionRate != null ? Number(i.commissionRate) : null,
      margin_fd_no: i.marginFdNo,
      required_margin_inr: Number(i.requiredMarginInr ?? 0),
      first_demand: i.firstDemand,
      auto_renewal: i.autoRenewal,
      e_bg: i.eBg,
      nesl_ebg_id: i.neslEbgId,
      status: i.status,
      milestone: i.milestone,
      attention_flag: i.milestone || null,
      version_no: i.versionNo,
      days_to_end: i.daysToEnd,
      days_to_claim_expiry: i.daysToClaimExpiry,
      days_overdue: i.daysOverdue,
      commission_wasted_to_date: Number(i.commissionWastedToDate ?? 0),
      closure_items_done: i.closureItemsDone,
      closure_items_total: i.closureItemsTotal,
      data_issue: i.dataIssue,
      source_missing: i.sourceMissing,
      source_mode: ((i as unknown as { sourceMode?: string | null }).sourceMode) || (String(process.env.SOURCE_MODE || 'dummy').toLowerCase() === 's21' ? 'S21' : 'MOCK'),
      links: (i.links || []).map((l) => l.refNo),
      docs: (i.documents || []).map((d) => d.docType),
    };
  }

  async logEvent(
    actor: DevUser,
    eventType: string,
    entity: string,
    entityId: string,
    before: unknown,
    after: unknown,
    instrumentId?: bigint | null,
  ) {
    const inputHash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ eventType, entity, entityId, before: serializeJson(before), after: serializeJson(after) }))
      .digest('hex');
    if (this.useSnapshot) {
      const snap = this.getSnapshot();
      const ev = {
        id: (snap.event_log?.length || 0) + 1,
        occurred_at: new Date().toISOString(),
        actor_type: 'USER',
        actor_id: actor.email,
        actor_role: actor.role,
        input_hash: inputHash,
        entity,
        entity_id: entityId,
        event_type: eventType,
        before,
        after,
      };
      snap.event_log = [ev, ...(snap.event_log || [])];
      this.persistSnapshot();
      return ev;
    }
    const demoAsOf = await this.getAsOfDate();
    const realNow = new Date();
    const occurredAt = demoAsOf && /^\d{4}-\d{2}-\d{2}$/.test(demoAsOf)
      ? new Date(`${demoAsOf}T${realNow.toISOString().slice(11, 23)}Z`)
      : realNow;
    return this.prisma.eventLog.create({
      data: {
        occurredAt,
        actorType: String(actor.role) === 'BANK' ? 'SYSTEM' : 'USER',
        actorId: actor.email,
        actorRole: actor.role,
        inputHash,
        instrumentId: instrumentId ?? null,
        entity,
        entityId,
        eventType,
        before: before ? (serializeJson(before) as object) : undefined,
        after: after ? (serializeJson(after) as object) : undefined,
      },
    });
  }
}
