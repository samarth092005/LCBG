import { Injectable, NotFoundException } from '@nestjs/common';
import { DataService, serializeJson } from './data.service';

export interface ReportResult {
  id: string;
  name: string;
  columns: string[];
  rows: Record<string, any>[];
}

export const REPORTS_CATALOG = [
  { id: 'RP-01', name: 'BG register (issued)', audience: 'Treasury, CFO' },
  { id: 'RP-02', name: 'Received BG register', audience: 'Purchase, projects, treasury' },
  { id: 'RP-03', name: 'LC register', audience: 'Treasury, purchase' },
  { id: 'RP-04', name: 'Export LC register', audience: 'Sales, treasury' },
  { id: 'RP-05', name: 'Contingent liability statement', audience: 'Finance, auditors' },
  { id: 'RP-06', name: 'Limit utilisation', audience: 'Treasury head, CFO' },
  { id: 'RP-07', name: 'Cost of trade finance', audience: 'CFO, finance' },
  { id: 'RP-08', name: 'Maturity ladder', audience: 'Treasury, cash management' },
  { id: 'RP-09', name: 'Expiry ladder', audience: 'Treasury' },
  { id: 'RP-10', name: 'Overdue for closure', audience: 'Treasury head' },
  { id: 'RP-11', name: 'Money released', audience: 'CFO' },
  { id: 'RP-12', name: 'Extension and amendment log', audience: 'Treasury, audit' },
  { id: 'RP-13', name: 'Reconciliation break log', audience: 'Finance, audit' },
  { id: 'RP-14', name: 'Period tie-out (sign-off)', audience: 'Finance controller, auditors' },
  { id: 'RP-15', name: 'Commission audit', audience: 'Treasury head' },
  { id: 'RP-16', name: 'Invocation and claims', audience: 'CFO, legal' },
  { id: 'RP-17', name: 'BG by beneficiary / concentration', audience: 'CFO' },
  { id: 'RP-18', name: 'Data quality', audience: 'Treasury, admin' },
  { id: 'RP-19', name: 'Bill of Entry / realisation follow-up', audience: 'Treasury, compliance' },
  { id: 'RP-20', name: 'Audit pack (summary)', audience: 'Auditors' },
  { id: 'RP-21', name: 'Pipeline and sync log', audience: 'Admin' },
];

export function toCsv(columns: string[], rows: Record<string, any>[]): string {
  const esc = (val: any) => {
    const s = val == null ? '' : String(val);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map(esc).join(','), ...rows.map((r) => columns.map((c) => esc(r[c])).join(','))].join('\n');
}

@Injectable()
export class ReportsService {
  constructor(private readonly data: DataService) {}

  async generate(reportId: string): Promise<ReportResult> {
    const id = reportId.toUpperCase();
    const meta = REPORTS_CATALOG.find((r) => r.id === id);
    if (!meta) throw new NotFoundException(`Unknown report ID: ${reportId}`);

    const prisma = this.data.prisma;
    const allInst = (await prisma.instrument.findMany({ include: { bank: true, counterparty: true } })).map((i) =>
      this.data.mapInstrument(i),
    );

    switch (id) {
      case 'RP-01':
        return this.pack(meta, ['deal_no', 'bank_ref_no', 'bank_short', 'counterparty_name', 'bg_type', 'amount_inr', 'end_date', 'claim_expiry_date', 'status'], allInst.filter((i) => i.kind === 'ISSUED_BG' || i.kind === 'SBLC'));
      case 'RP-02':
        return this.pack(meta, ['deal_no', 'bank_ref_no', 'bank_short', 'counterparty_name', 'bg_type', 'amount_inr', 'end_date', 'status'], allInst.filter((i) => i.kind === 'RECEIVED_BG'));
      case 'RP-03':
        return this.pack(meta, ['deal_no', 'bank_ref_no', 'bank_short', 'counterparty_name', 'kind', 'currency', 'amount', 'amount_inr', 'end_date', 'status'], allInst.filter((i) => i.kind === 'IMPORT_LC' || i.kind === 'INLAND_LC'));
      case 'RP-04':
        return this.pack(meta, ['deal_no', 'bank_ref_no', 'bank_short', 'counterparty_name', 'currency', 'amount', 'amount_inr', 'end_date', 'status'], allInst.filter((i) => i.kind === 'EXPORT_LC'));
      case 'RP-05':
        return this.pack(meta, ['deal_no', 'kind', 'bank_short', 'counterparty_name', 'amount_inr', 'required_margin_inr', 'status'], allInst.filter((i) => i.direction === 'ISSUED' && i.status !== 'CLOSED' && i.status !== 'DATA_ISSUE'));
      case 'RP-06': {
        const latest = await prisma.limitSnapshot.findFirst({ orderBy: { asOf: 'desc' } });
        const snaps = latest ? await prisma.limitSnapshot.findMany({ where: { asOf: latest.asOf }, include: { bank: true } }) : [];
        return this.pack(
          meta,
          ['bank_short', 'limit_type', 'sanctioned_inr', 'used_inr', 'headroom_inr', 'utilisation_pct'],
          snaps.map((s) => ({
            bank_short: s.bank?.shortCode,
            limit_type: s.limitType,
            sanctioned_inr: Number(s.sanctionedInr || 0),
            used_inr: Number(s.usedInr || 0),
            headroom_inr: Number(s.headroomInr || 0),
            utilisation_pct: Number(s.utilisationPct || 0),
          })),
        );
      }
      case 'RP-07':
        return this.pack(meta, ['deal_no', 'bank_short', 'kind', 'amount_inr', 'commission_rate', 'required_margin_inr', 'commission_wasted_to_date'], allInst.filter((i) => i.direction === 'ISSUED'));
      case 'RP-08':
        return this.pack(meta, ['deal_no', 'bank_short', 'counterparty_name', 'amount_inr', 'maturity_date', 'status'], allInst.filter((i) => i.maturity_date).sort((a, b) => (a.maturity_date || '').localeCompare(b.maturity_date || '')));
      case 'RP-09':
        return this.pack(meta, ['deal_no', 'bank_short', 'kind', 'amount_inr', 'end_date', 'days_to_end', 'status'], allInst.filter((i) => i.status !== 'CLOSED').sort((a, b) => (a.end_date || '').localeCompare(b.end_date || '')));
      case 'RP-10':
        return this.pack(meta, ['deal_no', 'bank_ref_no', 'bank_short', 'counterparty_name', 'amount_inr', 'claim_expiry_date', 'days_overdue', 'commission_wasted_to_date'], allInst.filter((i) => i.status === 'OVERDUE_FOR_CLOSURE'));
      case 'RP-11': {
        const mr = await prisma.moneyReleased.findMany({ include: { bank: true, instrument: true } });
        return this.pack(
          meta,
          ['deal_no', 'bank_short', 'closed_on', 'limit_freed_inr', 'margin_released_inr', 'yearly_commission_avoided_inr'],
          mr.map((m) => ({
            deal_no: m.instrument?.dealNo,
            bank_short: m.bank?.shortCode,
            closed_on: m.closedOn.toISOString().slice(0, 10),
            limit_freed_inr: Number(m.limitFreedInr || 0),
            margin_released_inr: Number(m.marginReleasedInr || 0),
            yearly_commission_avoided_inr: Number(m.yearlyCommissionAvoidedInr || 0),
          })),
        );
      }
      case 'RP-12': {
        const vers = await prisma.instrumentVersion.findMany({ include: { instrument: true }, orderBy: { loadedAt: 'desc' }, take: 200 });
        return this.pack(meta, ['deal_no', 'version_no', 'change_type', 'field', 'old_value', 'new_value', 'effective_date'], vers.map((v) => ({ deal_no: v.instrument?.dealNo, version_no: v.versionNo, change_type: v.changeType, field: v.field, old_value: v.oldValue, new_value: v.newValue, effective_date: v.effectiveDate?.toISOString().slice(0, 10) })));
      }
      case 'RP-13': {
        const brks = await prisma.reconBreak.findMany({ include: { bank: true, instrument: true }, orderBy: { openedAt: 'desc' } });
        return this.pack(meta, ['check_id', 'break_type', 'bank_short', 'deal_no', 'field', 'sap_value', 'bank_value', 'diff_inr', 'status'], brks.map((b) => ({ check_id: b.checkId, break_type: b.breakType, bank_short: b.bank?.shortCode || 'FI', deal_no: b.instrument?.dealNo, field: b.field, sap_value: b.sapValue, bank_value: b.bankValue, diff_inr: Number(b.diffInr || 0), status: b.status })));
      }
      case 'RP-14': {
        const so = await prisma.periodSignoff.findMany({ orderBy: { signedAt: 'desc' } });
        return this.pack(meta, ['period', 'open_breaks', 'tm_total_inr', 'fi_total_inr', 'bank_total_inr', 'signed_at'], so.map((s) => ({ period: s.period, open_breaks: s.openBreaks, tm_total_inr: Number(s.tmTotalInr || 0), fi_total_inr: Number(s.fiTotalInr || 0), bank_total_inr: Number(s.bankTotalInr || 0), signed_at: s.signedAt.toISOString() })));
      }
      case 'RP-15': {
        const comm = await prisma.flow.findMany({ where: { category: { in: ['COMMISSION', 'GST'] } }, include: { instrument: true }, take: 500 });
        return this.pack(meta, ['deal_no', 'sap_flow_id', 'category', 'amount', 'currency', 'due_date', 'posted'], comm.map((c) => ({ deal_no: c.instrument?.dealNo, sap_flow_id: c.sapFlowId, category: c.category, amount: Number(c.amount), currency: c.currency, due_date: c.dueDate?.toISOString().slice(0, 10), posted: c.posted })));
      }
      case 'RP-16':
        return this.pack(meta, ['deal_no', 'bank_ref_no', 'bank_short', 'counterparty_name', 'amount_inr', 'status'], allInst.filter((i) => i.status === 'INVOKED'));
      case 'RP-17': {
        const agg: Record<string, { counterparty_name: string; count: number; exposure_inr: number }> = {};
        for (const i of allInst) {
          if (i.status === 'CLOSED' || !i.kind.includes('BG')) continue;
          const k = i.counterparty_name || 'Unknown';
          agg[k] = agg[k] || { counterparty_name: k, count: 0, exposure_inr: 0 };
          agg[k].count += 1;
          agg[k].exposure_inr += Number(i.amount_inr || 0);
        }
        return this.pack(meta, ['counterparty_name', 'count', 'exposure_inr'], Object.values(agg).sort((a, b) => b.exposure_inr - a.exposure_inr));
      }
      case 'RP-18': {
        const vals = await prisma.validationResult.findMany({ include: { instrument: true }, orderBy: { createdAt: 'desc' }, take: 500 });
        return this.pack(meta, ['deal_no', 'rule_id', 'severity', 'message'], vals.map((v) => ({ deal_no: v.instrument?.dealNo, rule_id: v.ruleId, severity: v.severity, message: v.message })));
      }
      case 'RP-19': {
        const dr = await prisma.lcDrawing.findMany({ include: { instrument: true } });
        return this.pack(meta, ['deal_no', 'presentation_no', 'amount_inr', 'paid_date', 'boe_no', 'boe_date', 'realised_date'], dr.map((d) => ({ deal_no: d.instrument?.dealNo, presentation_no: d.presentationNo, amount_inr: Number(d.amountInr || 0), paid_date: d.paidDate?.toISOString().slice(0, 10), boe_no: d.boeNo, boe_date: d.boeDate?.toISOString().slice(0, 10), realised_date: d.realisedDate?.toISOString().slice(0, 10) })));
      }
      case 'RP-20': {
        const ev = await prisma.eventLog.findMany({ orderBy: { occurredAt: 'desc' }, take: 200 });
        return this.pack(meta, ['occurred_at', 'actor_type', 'actor_id', 'entity', 'entity_id', 'event_type'], ev.map((e) => ({ occurred_at: e.occurredAt.toISOString(), actor_type: e.actorType, actor_id: e.actorId, entity: e.entity, entity_id: e.entityId, event_type: e.eventType })));
      }
      case 'RP-21': {
        const runs = await prisma.pipelineRun.findMany({ orderBy: { startedAt: 'desc' }, take: 100 });
        return this.pack(meta, ['id', 'as_of', 'source_mode', 'status', 'started_at', 'finished_at', 'error'], runs.map((r) => ({ id: Number(r.id), as_of: r.asOf.toISOString().slice(0, 10), source_mode: r.sourceMode, status: r.status, started_at: r.startedAt.toISOString(), finished_at: r.finishedAt?.toISOString() || '', error: r.error || '' })));
      }
      default:
        throw new NotFoundException(`Report not implemented: ${id}`);
    }
  }

  private pack(meta: { id: string; name: string }, columns: string[], rows: Record<string, any>[]): ReportResult {
    return serializeJson({ id: meta.id, name: meta.name, columns, rows });
  }
}
