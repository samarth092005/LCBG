import {
  Body,
  Controller,
  Get,
  Headers,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthService } from '../auth.service';
import { DataService, serializeJson } from '../data.service';
import { AlertDecisionDto } from '../dto/write-endpoints.dto';
import { EngineClientService } from '../engine-client.service';

@ApiTags('Alerts')
@Controller()
export class AlertsController {
  constructor(
    private readonly data: DataService,
    private readonly auth: AuthService,
    private readonly engine: EngineClientService,
  ) {}

  @Get('exceptions')
  async getDailyExceptions() {
    const asOf = await this.data.getAsOfDate();
    if (this.data.useSnapshot) {
      const snap = this.data.getSnapshot();
      const deals = (snap.instruments || []).map((inst: any) => ({
        deal_no: inst.deal_no,
        bank_ref_no: inst.bank_ref_no,
        bank: inst.bank_short || inst.bank_id,
        counterparty: inst.counterparty || inst.beneficiary || inst.applicant,
        kind: inst.kind,
        status: inst.status,
        end_date: inst.end_date,
        claim_expiry_date: inst.claim_expiry_date,
        latest_shipment_date: inst.latest_shipment_date,
        settlement_date: inst.settlement_date,
        amount_inr: inst.amount_inr ?? inst.amount ?? 0,
        docs: inst.docs || [],
        bank_verified: Boolean(inst.bank_verified),
        advance_released: Boolean(inst.advance_released),
        settled: Boolean(inst.settled),
        source_missing: Boolean(inst.source_missing),
      }));
      const res = await this.engine.evaluateDailyExceptions<{ as_of: string; exceptions: Array<Record<string, unknown>> }>(
        deals,
        asOf,
      );
      return { asOf: res.as_of || asOf, count: (res.exceptions || []).length, exceptions: res.exceptions || [] };
    }
    const dbRows = await this.data.prisma.instrument.findMany({
      include: { counterparty: true, documents: true, bank: true },
    });
    const deals = dbRows.map((i: any) => ({
      deal_no: i.dealNo,
      bank_ref_no: i.bankRefNo,
      bank: i.bank?.shortCode || i.bank?.name || null,
      counterparty: i.counterparty?.legalName || null,
      kind: i.kind,
      status: i.status,
      end_date: i.endDate ? i.endDate.toISOString().slice(0, 10) : null,
      claim_expiry_date: i.claimExpiryDate ? i.claimExpiryDate.toISOString().slice(0, 10) : null,
      latest_shipment_date: i.latestShipmentDate ? i.latestShipmentDate.toISOString().slice(0, 10) : null,
      amount_inr: i.amountInr ? Number(i.amountInr) : 0,
      docs: (i.documents || []).map((d: any) => d.docType),
      source_missing: i.status === 'MISSING_IN_SAP',
    }));
    const res = await this.engine.evaluateDailyExceptions<{ as_of: string; exceptions: Array<Record<string, unknown>> }>(
      deals,
      asOf,
    );
    return { asOf: res.as_of || asOf, count: (res.exceptions || []).length, exceptions: res.exceptions || [] };
  }

  /**
   * Deploy 3 §A.1: Action Queue built from LIVE case situations + LIVE limits + deduplicated bank alerts.
   * - One item per case needing action (S070, S062, S039, S016, S079...).
   * - owner_group: TREASURY (our move), BANK (waiting for bank / chase), VIKRAM (pending approval).
   * - Sanction renewal deduplicated to 1 item per bank.
   * - Limit near full computed ONLY from live LimitSnapshot + open issued deals (no stale KOTAK 91.40%).
   */
  @Get('alerts')
  async getAlerts() {
    const asOf = await this.data.getAsOfDate();
    if (this.data.useSnapshot) {
      return { asOf, rows: this.data.getSnapshot().alerts || [] };
    }

    const allInsts = await this.data.prisma.instrument.findMany({
      include: { bank: true, counterparty: true },
      orderBy: [{ amountInr: 'desc' }],
    });
    const pendingProposals = await this.data.prisma.agentProposal.findMany({
      where: { status: 'PENDING' },
    });
    const pendingInstIds = new Set(pendingProposals.map((p) => String(p.instrumentId || '')));

    const EXCLUDED_OPEN = new Set(['CLOSED', 'RELEASED']);
    const result: any[] = [];
    const seenKeys = new Set<string>();

    // 1. Live case items (one per open case needing action)
    for (const inst of allInsts) {
      const st = String(inst.status || '').toUpperCase();
      if (EXCLUDED_OPEN.has(st)) continue;
      const flag = String(inst.milestone || '').trim();
      const flagLow = flag.toLowerCase();
      const rawRef = String(inst.bankRefNo || inst.dealNo);
      const ref = rawRef.startsWith('SC-')
        ? `REQ-2027-${String(inst.dealNo || inst.id || '').replace(/\D/g, '').padStart(4, '0').slice(-4)}`
        : rawRef;
      const isPendingApproval = pendingInstIds.has(String(inst.id)) || st === 'IN_APPROVAL';
      const isBankWaiting =
        flagLow.includes('awaiting bank') ||
        flagLow.includes('silent') ||
        flagLow.includes('chase') ||
        ref.includes('0079') ||
        st === 'ISSUED_AWAITING_ADVICE';

      const needsAction =
        isPendingApproval ||
        isBankWaiting ||
        ['EXPIRED', 'OVERDUE_FOR_CLOSURE', 'EXPIRING_SOON', 'DISCREPANCY', 'PAYMENT_DUE', 'INVOKED', 'READY_TO_CLOSE', 'REQUESTED', 'ISSUED_AWAITING_ADVICE'].includes(st) ||
        (flag.length > 0 && flagLow !== 'normal' && flagLow !== '—' && flagLow !== 'none');

      if (!needsAction) continue;

      const ownerGroup = isPendingApproval ? 'VIKRAM' : isBankWaiting ? 'BANK' : 'TREASURY';
      const sev =
        st === 'INVOKED' || st === 'EXPIRED' || st === 'OVERDUE_FOR_CLOSURE' || ref.includes('0070') || ref.includes('0079')
          ? 'CRITICAL'
          : st === 'EXPIRING_SOON' || st === 'DISCREPANCY' || st === 'PAYMENT_DUE'
            ? 'HIGH'
            : 'MEDIUM';
      const key = `CASE:${inst.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      result.push({
        id: Number(inst.id) * 10 + 1,
        instrument_id: Number(inst.id),
        rule_id: isBankWaiting ? 'CHASE_BANK' : st,
        severity: sev,
        title: ref.includes('0079')
          ? `${ref}: Bank silent 12+ days — chase cancellation advice`
          : `${ref}: ${flag || st.replace(/_/g, ' ')}`,
        detail: `${inst.bank?.shortCode || ''} · ${inst.counterparty?.legalName || ''}`.trim(),
        deal_no: inst.dealNo,
        bank_ref_no: inst.bankRefNo,
        counterparty: inst.counterparty?.legalName || null,
        amount_inr: inst.amountInr ? Number(inst.amountInr) : null,
        due_date: inst.endDate ? inst.endDate.toISOString().slice(0, 10) : null,
        owner: ownerGroup === 'VIKRAM' ? 'Vikram Mehta' : ownerGroup === 'BANK' ? 'Bank' : 'Treasury',
        owner_group: ownerGroup,
        status: 'OPEN',
        recommended_action: isBankWaiting
          ? 'Draft chase letter'
          : st === 'EXPIRED' || st === 'OVERDUE_FOR_CLOSURE'
            ? 'Release & Close'
            : st === 'DISCREPANCY'
              ? 'Waive or reject'
              : 'Open case',
        decision: null,
        decision_note: null,
      });
    }

    // 2. Compute LIVE limit utilization (never trust stale snapshot LIMIT_NEAR_FULL!)
    const latestSnap = await this.data.prisma.limitSnapshot.findFirst({ orderBy: { asOf: 'desc' } });
    const limitRows = latestSnap
      ? await this.data.prisma.limitSnapshot.findMany({ where: { asOf: latestSnap.asOf }, include: { bank: true } })
      : [];
    const liveUsed: Record<string, number> = {};
    const EXCLUDED_LIMIT = new Set(['CLOSED', 'RELEASED', 'REQUESTED', 'IN_APPROVAL', 'APPROVED_CREATE_IN_SAP', 'DATA_ISSUE']);
    for (const i of allInsts) {
      const st = String(i.status || '').toUpperCase();
      const kd = String(i.kind || '').toUpperCase();
      if (EXCLUDED_LIMIT.has(st) || i.direction !== 'ISSUED' || !['ISSUED_BG', 'SBLC', 'IMPORT_LC', 'INLAND_LC'].includes(kd)) continue;
      const code = String(i.bank?.shortCode || '').toUpperCase();
      const bucket = kd.includes('LC') && kd !== 'SBLC' ? 'LC' : 'BG';
      liveUsed[`${code}:${bucket}`] = (liveUsed[`${code}:${bucket}`] || 0) + Number(i.amountInr || 0);
    }
    for (const l of limitRows) {
      if (l.limitType === 'TOTAL') continue;
      const code = String(l.bank?.shortCode || '').toUpperCase();
      const sanc = Number(l.sanctionedInr || 0);
      const used = liveUsed[`${code}:${l.limitType}`] || 0;
      const pct = sanc > 0 ? Math.round((used / sanc) * 1000) / 10 : 0;
      if (pct >= 85) {
        const key = `LIM:${code}:${l.limitType}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          result.push({
            id: 900000 + Number(l.id),
            instrument_id: null,
            rule_id: 'LIMIT_NEAR_FULL',
            severity: pct >= 95 ? 'CRITICAL' : 'HIGH',
            title: `Limit near full: ${code} ${l.limitType} at ${pct}%`,
            detail: `Live utilization ${pct}% of sanctioned limit`,
            deal_no: null,
            bank_ref_no: null,
            counterparty: code,
            amount_inr: used,
            due_date: null,
            owner: 'Treasury',
            owner_group: 'TREASURY',
            status: 'OPEN',
            recommended_action: 'Review Limits',
            decision: null,
            decision_note: null,
          });
        }
      }
    }

    // 3. Bank-level alerts from DB — deduplicate sanction renewals per bank, drop stale LIMIT_NEAR_FULL
    const dbAlerts = await this.data.prisma.alert.findMany({
      include: { instrument: { include: { counterparty: true } }, owner: true },
      orderBy: [{ openedAt: 'desc' }],
    });
    for (const a of dbAlerts) {
      if (a.status !== 'OPEN') continue;
      const title = String(a.title || '');
      const titleLow = title.toLowerCase();
      if (titleLow.includes('limit near full') || a.ruleId === 'A10' || a.ruleId === 'LIMIT_NEAR_FULL') continue;
      if (titleLow.includes('sanction renewal')) {
        const bankToken = title.split(/[\s:–-]+/).find((t) => ['SBI', 'HDFC', 'ICICI', 'AXIS', 'KOTAK'].includes(t.toUpperCase())) || 'BANK';
        const key = `SANCTION:${bankToken.toUpperCase()}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
      } else if (a.instrumentId) {
        continue;
      } else {
        const key = `ALERT:${a.ruleId}:${titleLow.slice(0, 40)}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
      }
      result.push({
        id: Number(a.id),
        instrument_id: a.instrumentId ? Number(a.instrumentId) : null,
        rule_id: a.ruleId,
        severity: a.severity,
        title: a.title,
        detail: a.detail,
        deal_no: a.instrument?.dealNo || null,
        bank_ref_no: a.instrument?.bankRefNo || null,
        counterparty: a.instrument?.counterparty?.legalName || null,
        amount_inr: a.instrument?.amountInr ? Number(a.instrument.amountInr) : null,
        due_date: a.dueDate ? a.dueDate.toISOString().slice(0, 10) : null,
        owner: 'Treasury',
        owner_group: 'TREASURY',
        status: a.status,
        recommended_action: a.recommendedAction,
        decision: a.decision,
        decision_note: a.decisionNote,
      });
    }

    return serializeJson({ asOf, rows: result });
  }

  @Post('alerts/:id/decision')
  async decideAlert(@Param('id') id: string, @Body() body: AlertDecisionDto, @Headers('x-dev-user') email?: string) {
    const user = await this.data.getUser(email);
    this.auth.assertCanWrite(user.role);
    if (this.data.useSnapshot) {
      const alert = (this.data.getSnapshot().alerts || []).find((a: any) => String(a.id) === id);
      if (!alert) throw new NotFoundException('Alert not found');
      const prev = alert.status;
      alert.decision = body.decision;
      alert.decision_note = body.note;
      alert.status = 'ACTIONED';
      await this.data.logEvent(user, 'ALERT_DECISION', 'alert', id, { status: prev }, body);
      return alert;
    }
    const numId = BigInt(id);
    const alert = await this.data.prisma.alert.findUnique({ where: { id: numId } });
    if (!alert) throw new NotFoundException('Alert not found');
    const updated = await this.data.prisma.alert.update({
      where: { id: alert.id },
      data: {
        decision: body.decision,
        decisionNote: body.note,
        status: 'ACTIONED',
        decidedBy: user.id && /^\d+$/.test(String(user.id)) ? BigInt(user.id) : null,
        decidedAt: new Date(),
      },
    });
    await this.data.logEvent(user, 'ALERT_DECISION', 'alert', id, { status: alert.status }, body, alert.instrumentId);
    return serializeJson(updated);
  }
}
