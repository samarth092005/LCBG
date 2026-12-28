import { Injectable } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from './prisma.service';

export interface DevUser {
  id?: string;
  email: string;
  name: string;
  role: 'CFO' | 'TREASURY_HEAD' | 'TREASURY' | 'FINANCE' | 'BUSINESS' | 'VIEWER' | 'ADMIN';
  is_finance_controller: boolean;
  profit_centers: string[];
}

export function serializeJson<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
  );
}

@Injectable()
export class DataService {
  private cachedSnapshot: any = null;
  private snapshotPath: string | null = null;

  constructor(readonly prisma: PrismaService) {}

  getSnapshot(): any | null {
    if (this.cachedSnapshot) return this.cachedSnapshot;
    const candidates = [
      path.resolve(process.cwd(), '../../data/inbox/sap/engine_snapshot.json'),
      path.resolve(process.cwd(), 'data/inbox/sap/engine_snapshot.json'),
      '/data/inbox/sap/engine_snapshot.json',
    ];
    const found = candidates.find((p) => fs.existsSync(p));
    if (!found) return null;
    this.snapshotPath = found;
    this.cachedSnapshot = JSON.parse(fs.readFileSync(found, 'utf-8'));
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
    return !this.prisma.isConnected && Boolean(this.getSnapshot());
  }

  async getUser(emailHeader?: string): Promise<DevUser> {
    const email = emailHeader?.trim();
    if (this.useSnapshot) {
      const users: any[] = this.getSnapshot().users || [];
      const u = users.find((x) => x.email === email) || users.find((x) => x.role === 'CFO');
      if (u) {
        return {
          id: String(u.id),
          email: u.email,
          name: u.name,
          role: u.role,
          is_finance_controller: Boolean(u.is_finance_controller),
          profit_centers: u.profit_centers || [],
        };
      }
    }
    if (this.prisma.isConnected) {
      if (email) {
        const found = await this.prisma.appUser.findUnique({ where: { email } });
        if (found) {
          return {
            id: found.id.toString(),
            email: found.email,
            name: found.name,
            role: found.role as DevUser['role'],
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
          role: cfo.role as DevUser['role'],
          is_finance_controller: cfo.isFinanceController,
          profit_centers: cfo.profitCenters || [],
        };
      }
    }
    return {
      email: 'cfo@demo.local',
      name: 'Rajesh Mehta',
      role: 'CFO',
      is_finance_controller: false,
      profit_centers: [],
    };
  }

  async getAsOfDate(): Promise<string> {
    if (process.env.AS_OF_DATE) {
      return process.env.AS_OF_DATE;
    }
    if (this.useSnapshot) {
      return this.getSnapshot().as_of || new Date().toISOString().slice(0, 10);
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

  async getSettingsMap(): Promise<Record<string, any>> {
    if (this.useSnapshot) {
      return { ...(this.getSnapshot().settings || {}) };
    }
    const rows = await this.prisma.setting.findMany();
    const map: Record<string, any> = {};
    for (const r of rows) {
      map[r.key] = r.value;
    }
    return map;
  }

  async getScopedInstruments(user: DevUser, business?: string) {
    if (this.useSnapshot) {
      let rows: any[] = this.getSnapshot().instruments || [];
      if (user.role === 'BUSINESS' && user.profit_centers.length > 0) {
        rows = rows.filter((i) => user.profit_centers.includes(i.profit_center));
      }
      if (business && business !== 'All') {
        rows = rows.filter((i) => i.business === business);
      }
      return rows;
    }
    const where: any = {};
    if (user.role === 'BUSINESS' && user.profit_centers.length > 0) {
      where.profitCenter = { in: user.profit_centers };
    }
    if (business && business !== 'All') {
      where.business = business;
    }
    return this.prisma.instrument.findMany({
      where,
      include: { bank: true, counterparty: true, links: true, documents: true },
      orderBy: [{ endDate: 'asc' }, { id: 'asc' }],
    });
  }

  /** Pure row mapper — NEVER re-derives status, milestones, or limits (engine is sole source of truth). */
  mapInstrument(i: any) {
    if (this.useSnapshot && !i.bankId && 'bank_short' in i) {
      return i;
    }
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
      version_no: i.versionNo,
      days_to_end: i.daysToEnd,
      days_to_claim_expiry: i.daysToClaimExpiry,
      days_overdue: i.daysOverdue,
      commission_wasted_to_date: Number(i.commissionWastedToDate ?? 0),
      closure_items_done: i.closureItemsDone,
      closure_items_total: i.closureItemsTotal,
      data_issue: i.dataIssue,
      source_missing: i.sourceMissing,
      links: (i.links || []).map((l: any) => l.refNo),
      docs: (i.documents || []).map((d: any) => d.docType),
    };
  }

  async logEvent(
    actor: DevUser,
    eventType: string,
    entity: string,
    entityId: string,
    before: any,
    after: any,
    instrumentId?: bigint | null,
  ) {
    if (this.useSnapshot) {
      const ev = {
        id: (this.getSnapshot().event_log?.length || 0) + 1,
        occurred_at: new Date().toISOString(),
        actor_type: 'USER',
        actor_id: actor.email,
        entity,
        entity_id: entityId,
        event_type: eventType,
        before,
        after,
      };
      this.getSnapshot().event_log = [ev, ...(this.getSnapshot().event_log || [])];
      this.persistSnapshot();
      return ev;
    }
    return this.prisma.eventLog.create({
      data: {
        actorType: 'USER',
        actorId: actor.email,
        instrumentId: instrumentId ?? null,
        entity,
        entityId,
        eventType,
        before: before ? serializeJson(before) : undefined,
        after: after ? serializeJson(after) : undefined,
      },
    });
  }
}
