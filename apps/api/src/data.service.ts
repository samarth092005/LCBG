import { Injectable } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';

export interface DevUser {
  email: string;
  name: string;
  role: 'CFO' | 'TREASURY_HEAD' | 'TREASURY' | 'FINANCE' | 'BUSINESS' | 'VIEWER' | 'ADMIN';
  is_finance_controller: boolean;
  profit_centers: string[];
}

@Injectable()
export class DataService {
  readonly dataset: any;
  readonly eventLog: any[] = [];
  readonly signoffs: any[] = [];
  readonly reconBreaks: any[] = [];
  readonly alerts: any[] = [];
  readonly settings: Record<string, any> = {
    expiring_soon_days: 30,
    limit_warning_pct: 90,
    signoff_max_open_break_inr: 100000,
    sblc_limit_bucket: 'BG',
    gst_rate: 0.18,
    commission_billing_cycle: 'QUARTERLY_ADVANCE',
    agents_enabled: process.env.AGENTS_ENABLED === 'true',
  };

  constructor() {
    const candidates = [
      path.resolve(process.cwd(), '../../data/inbox/sap/dataset.json'),
      path.resolve(process.cwd(), 'data/inbox/sap/dataset.json'),
      '/data/inbox/sap/dataset.json',
    ];
    const found = candidates.find((p) => fs.existsSync(p));
    if (found) {
      this.dataset = JSON.parse(fs.readFileSync(found, 'utf-8'));
    } else {
      this.dataset = { as_of: '2027-03-24', banks: [], users: [], instruments: [], bank_limits: [], statements: [], planted_breaks: [] };
    }

    // Seed live derived statuses for overdue / claim / expiring / data_issue
    const asOf = new Date(this.dataset.as_of);
    for (const i of this.dataset.instruments) {
      if (i.kind === 'ISSUED_BG' && !i.claim_expiry_date) {
        i.status = 'DATA_ISSUE';
        i.data_issue = true;
      } else if (i.status === 'CLOSED') {
        i.days_to_end = 0;
      } else if (i.claim_expiry_date && new Date(i.claim_expiry_date) < asOf) {
        i.status = 'OVERDUE_FOR_CLOSURE';
        i.days_overdue = Math.floor((asOf.getTime() - new Date(i.claim_expiry_date).getTime()) / 86400000);
        i.commission_wasted_to_date = Math.round(i.amount_inr * (i.commission_rate || 0.012) * i.days_overdue / 365 * 1.18 * 100) / 100;
      } else if (i.docs?.includes('RELEASE_LETTER') || i.docs?.includes('ORIGINAL_RETURNED')) {
        i.status = 'READY_TO_CLOSE';
      } else if (i.docs?.includes('DEMAND_LETTER')) {
        i.status = 'INVOKED';
      } else if (i.end_date && new Date(i.end_date) < asOf && i.claim_expiry_date && new Date(i.claim_expiry_date) >= asOf) {
        i.status = 'IN_CLAIM_PERIOD';
      } else if (i.maturity_date && Math.floor((new Date(i.maturity_date).getTime() - asOf.getTime()) / 86400000) <= 30) {
        i.status = 'PAYMENT_DUE';
      } else if (i.end_date && Math.floor((new Date(i.end_date).getTime() - asOf.getTime()) / 86400000) <= 30) {
        i.status = 'EXPIRING_SOON';
      }
      i.days_to_end = i.end_date ? Math.floor((new Date(i.end_date).getTime() - asOf.getTime()) / 86400000) : null;
      i.milestone = i.status === 'CLOSED' ? 'B8' : i.status === 'READY_TO_CLOSE' ? 'B7' : i.status === 'INVOKED' ? 'B6' : i.kind.includes('LC') ? 'L3' : 'B3';
      i.closure_items_total = i.kind === 'RECEIVED_BG' ? 3 : i.kind.includes('LC') ? 7 : 9;
      i.closure_items_done = i.status === 'CLOSED' ? i.closure_items_total : i.status === 'READY_TO_CLOSE' ? i.closure_items_total - 3 : 2;
    }

    // Seed reconciliation breaks from planted_breaks
    let bid = 1;
    for (const pb of this.dataset.planted_breaks || []) {
      if (pb.type === 'CLEAN') continue;
      this.reconBreaks.push({
        id: bid++,
        check_id: pb.type.startsWith('COMMISSION') || pb.type === 'CHARGE_AFTER_CANCEL' ? 'R4' : pb.type === 'MARGIN_DIFF' ? 'R5' : pb.type === 'FLOW_NOT_POSTED' ? 'R3' : pb.type === 'TERMS_DIFFER' ? 'R2' : 'R1',
        break_type: pb.type,
        bank: pb.bank,
        deal_no: pb.deal_no || null,
        bank_ref_no: pb.bank_ref_no || null,
        field: pb.type === 'COMMISSION_OVER' ? 'charges_period_inr' : pb.type === 'TERMS_DIFFER' ? 'expiry_date / amount' : 'status',
        sap_value: pb.type === 'BANK_NOT_SAP' ? null : 'OPEN / expected',
        bank_value: pb.type === 'SAP_NOT_BANK' ? 'CANCELLED' : 'Mismatch',
        diff_inr: pb.type === 'COMMISSION_OVER' ? 42000 : pb.type === 'TERMS_DIFFER' ? 500000 : 25000000,
        age_days: 5 + bid * 2,
        status: 'OPEN',
        owner: pb.bank === 'FI' ? 'Vikram Rao' : 'Amit Kulkarni',
        note: null,
        accepted_reason: null,
      });
    }

    // Seed alerts
    let aid = 1;
    for (const i of this.dataset.instruments) {
      if (i.status === 'OVERDUE_FOR_CLOSURE' || i.status === 'INVOKED' || i.status === 'EXPIRING_SOON' || i.verification_failed) {
        this.alerts.push({
          id: aid++,
          rule_id: i.verification_failed ? 'A22' : i.status === 'INVOKED' ? 'A7' : i.status === 'OVERDUE_FOR_CLOSURE' ? 'A5' : 'A2',
          severity: i.verification_failed || i.status === 'INVOKED' ? 'CRITICAL' : i.status === 'OVERDUE_FOR_CLOSURE' ? 'HIGH' : 'MEDIUM',
          title: `${i.status === 'OVERDUE_FOR_CLOSURE' ? 'Overdue for closure' : i.status === 'INVOKED' ? 'Extend-or-pay / invocation' : i.verification_failed ? 'Possible fake BG' : 'Expiring soon'}: ${i.bank_ref_no}`,
          deal_no: i.deal_no,
          bank_ref_no: i.bank_ref_no,
          counterparty: i.counterparty_name,
          amount_inr: i.amount_inr,
          due_date: i.end_date,
          owner: 'Priya Nair',
          status: 'OPEN',
          recommended_action: i.status === 'OVERDUE_FOR_CLOSURE' ? 'Send cancellation request to bank (draft ready)' : 'Review and record decision',
          decision: null,
          decision_note: null,
        });
      }
    }
    const iciciBg = (this.dataset.bank_limits || []).find((r: any) => r.bank_short === 'ICICI' && r.limit_type === 'BG');
    if (iciciBg && iciciBg.utilisation_pct >= 90) {
      this.alerts.unshift({
        id: aid++,
        rule_id: 'A10',
        severity: 'HIGH',
        title: `Limit near full: ICICI BG at ${iciciBg.utilisation_pct}%`,
        deal_no: null,
        bank_ref_no: null,
        counterparty: 'ICICI Bank Ltd',
        amount_inr: iciciBg.used_inr,
        due_date: this.dataset.as_of,
        owner: 'Priya Nair',
        status: 'OPEN',
        recommended_action: 'Close overdue ICICI BGs or move limit to HDFC/SBI',
        decision: null,
        decision_note: null,
      });
    }
  }

  getUser(emailHeader?: string): DevUser {
    const users: DevUser[] = this.dataset.users || [];
    return (
      users.find((u) => u.email === emailHeader) ||
      users.find((u) => u.role === 'CFO') || {
        email: 'cfo@demo.local',
        name: 'Rajesh Mehta',
        role: 'CFO',
        is_finance_controller: false,
        profit_centers: [],
      }
    );
  }

  logEvent(actor: DevUser, eventType: string, entity: string, entityId: string, before: any, after: any) {
    this.eventLog.unshift({
      id: this.eventLog.length + 1,
      occurred_at: new Date().toISOString(),
      actor_type: 'USER',
      actor_id: actor.email,
      actor_role: actor.role,
      entity,
      entity_id: entityId,
      event_type: eventType,
      before,
      after,
    });
  }
}
