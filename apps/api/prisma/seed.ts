import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const DEFAULT_SETTINGS: Array<{ key: string; value: unknown; description: string }> = [
  { key: 'expiring_soon_days', value: 30, description: 'Status EXPIRING_SOON threshold in days' },
  { key: 'alert_thresholds_days', value: [30, 15, 7], description: 'Alert A1/A2/A3 thresholds' },
  { key: 'lc_expiry_unused_days', value: 15, description: 'A8 LC expiry unused threshold' },
  { key: 'usance_due_days', value: 7, description: 'A9 usance payment due alert days' },
  { key: 'payment_due_status_days', value: 30, description: 'PAYMENT_DUE status threshold days' },
  { key: 'limit_warning_pct', value: 90, description: 'A10 bank limit warning percentage' },
  { key: 'received_bg_verify_working_days', value: 5, description: 'A11/V17 received BG verification SLA' },
  { key: 'ready_to_close_reminder_days', value: 15, description: 'A6 reminder days' },
  { key: 'break_age_alert_days', value: 10, description: 'A12 open break age threshold' },
  { key: 'commission_tolerance', value: { pct: 0.01, min_inr: 100 }, description: 'R4 commission tolerance' },
  { key: 'margin_tolerance_pct', value: 0.01, description: 'R5 margin tolerance' },
  { key: 'totals_tolerance_inr', value: 1000, description: 'R6 tie-out tolerance INR' },
  { key: 'signoff_max_open_break_inr', value: 100000, description: 'Period sign-off blocking threshold INR' },
  { key: 'lc_presentation_days_default', value: 21, description: 'Default LC presentation days' },
  { key: 'limit_count_tolerance', value: true, description: 'Count LC tolerance in limit usage' },
  { key: 'sblc_limit_bucket', value: 'BG', description: 'Default SBLC limit bucket' },
  { key: 'commission_billing_cycle', value: 'QUARTERLY_ADVANCE', description: 'Default commission billing cycle' },
  { key: 'gst_rate', value: 0.18, description: 'GST rate on bank commission/charges' },
  { key: 'doa_thresholds', value: [
      { max_inr: 10000000, role: 'TREASURY_HEAD' },
      { max_inr: 50000000, role: 'FINANCE_DIRECTOR' },
      { max_inr: null, role: 'CFO' }
    ], description: 'V18 Delegation of Authority thresholds' },
  { key: 'business_by_profit_center_prefix', value: { '1': 'Pipes', '2': 'Adhesives' }, description: 'Business mapping by profit centre prefix' },
  { key: 'fallback_match', value: { amount_tol_inr: 1, date_tol_days: 3, name_similarity: 0.9 }, description: 'R1 fallback matching rules' },
  { key: 'day_count_inr', value: 365, description: 'Day count basis for INR' },
  { key: 'day_count_fx', value: 360, description: 'Day count basis for FX interest' },
  { key: 'commission_days_inclusive', value: true, description: 'Include both period start and end days' },
  { key: 'bg_holiday_rule', value: 'NONE', description: 'BG expiry holiday extension rule' },
  { key: 'cl_include_lc', value: true, description: 'Include open LCs in contingent liability' },
  { key: 'cost_of_funds', value: 0.09, description: 'Company borrowing rate for opportunity cost' },
  { key: 'fd_rate', value: 0.065, description: 'Margin FD interest rate' },
  { key: 'agent_min_confidence', value: 0.9, description: 'Minimum confidence for agent auto-fill' },
  { key: 'sap_date_format', value: 'DD.MM.YYYY', description: 'SAP export date format' },
  { key: 'sap_decimal_format', value: '1,234.56', description: 'SAP export decimal format' },
  { key: 'amendment_limit_rule', value: 'HIGHER_OF_OLD_NEW', description: 'Pending LC amendment limit rule' },
  { key: 'region', value: 'IN', description: 'Operating region (IN or GCC)' },
  { key: 'tax_on_charges', value: { type: 'GST', rate: 0.18 }, description: 'Tax rule on bank charges' },
  { key: 'trade_credit_max_days', value: { capital: 1095, non_capital: 365 }, description: 'RBI trade credit ceiling days' },
  { key: 'boe_pending_days', value: 90, description: 'A19 Bill of Entry pending days' },
];

const CODE_MAPS = [
  { system: 'S21', field: 'product_type', code: '311', mapsTo: 'LC', description: 'Letter of Credit (S21 Trade Finance)' },
  { system: 'S21', field: 'product_type', code: '86A', mapsTo: 'BG', description: 'Bank Guarantee (S21 Trade Finance)' },
  { system: 'S21', field: 'transaction_type', code: '100', mapsTo: 'ISSUE', description: 'Issue LC / BG' },
  { system: 'S21', field: 'transaction_type', code: '200', mapsTo: 'RECEIVE', description: 'Receive LC / BG (confirm in S21)' },
  { system: 'S21', field: 'flow_type', code: '1860', mapsTo: 'REMAINING_CREDIT', description: 'Remaining credit amount' },
  { system: 'S21', field: 'flow_type', code: '1100', mapsTo: 'NOMINAL', description: 'Nominal principal flow' },
  { system: 'S21', field: 'flow_type', code: '1200', mapsTo: 'COMMISSION', description: 'Bank commission flow' },
  { system: 'S21', field: 'flow_type', code: '1210', mapsTo: 'GST', description: 'GST on commission / charges' },
  { system: 'S21', field: 'flow_type', code: '1220', mapsTo: 'CHARGE', description: 'Amendment / SWIFT / handling charge' },
  { system: 'S21', field: 'flow_type', code: '1230', mapsTo: 'STAMP_DUTY', description: 'Stamp duty flow' },
  { system: 'S21', field: 'flow_type', code: '1300', mapsTo: 'MARGIN', description: 'Margin money FD flow' },
  { system: 'S21', field: 'flow_type', code: '1400', mapsTo: 'DRAWDOWN', description: 'LC drawing / presentation' },
  { system: 'S21', field: 'flow_type', code: '1410', mapsTo: 'SETTLEMENT', description: 'LC payment settlement' },
  { system: 'S21', field: 'flow_type', code: '1500', mapsTo: 'INVOCATION', description: 'BG invocation claim flow' },
];

const DEV_USERS = [
  { email: 'cfo@demo.local', name: 'Rajesh Mehta', role: 'CFO', isFinanceController: false, profitCenters: [] },
  { email: 'treasury.head@demo.local', name: 'Priya Nair', role: 'TREASURY_HEAD', isFinanceController: false, profitCenters: [] },
  { email: 'treasury1@demo.local', name: 'Amit Kulkarni', role: 'TREASURY', isFinanceController: false, profitCenters: [] },
  { email: 'treasury2@demo.local', name: 'Sneha Iyer', role: 'TREASURY', isFinanceController: false, profitCenters: [] },
  { email: 'finance@demo.local', name: 'Vikram Rao', role: 'FINANCE', isFinanceController: true, profitCenters: [] },
  { email: 'projects@demo.local', name: 'Sunil Patil', role: 'BUSINESS', isFinanceController: false, profitCenters: ['1100', '1200'] },
  { email: 'viewer@demo.local', name: 'Kavita Shah', role: 'VIEWER', isFinanceController: false, profitCenters: [] },
  { email: 'admin@demo.local', name: 'Admin', role: 'ADMIN', isFinanceController: false, profitCenters: [] },
  { email: 'purchase@demo.local', name: 'Rohan Desai', role: 'BUSINESS', isFinanceController: false, profitCenters: ['1300'] },
];

async function main() {
  for (const s of DEFAULT_SETTINGS) {
    await prisma.setting.upsert({
      where: { key: s.key },
      update: {},
      create: { key: s.key, value: s.value as any, description: s.description, updatedBy: 'seed' },
    });
  }

  for (const c of CODE_MAPS) {
    await prisma.codeMap.upsert({
      where: { system_field_code: { system: c.system, field: c.field, code: c.code } },
      update: {},
      create: c,
    });
  }

  for (const u of DEV_USERS) {
    await prisma.appUser.upsert({
      where: { email: u.email },
      update: { name: u.name, role: u.role, isFinanceController: u.isFinanceController, profitCenters: u.profitCenters },
      create: u,
    });
  }

  console.log('Seed completed: settings, code_map, app_user');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
