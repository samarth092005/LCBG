export interface UploadedFileDto {
  buffer: Buffer;
  size: number;
  originalname: string;
  mimetype?: string;
}

export interface SnapshotUser {
  id?: string | number;
  email: string;
  name: string;
  role: 'MAKER' | 'APPROVER' | 'VIEWER' | 'CFO' | 'TREASURY_HEAD' | 'TREASURY' | 'FINANCE' | 'BUSINESS' | 'ADMIN';
  is_finance_controller?: boolean;
  profit_centers?: string[];
}

export interface SnapshotInstrument {
  id?: number | string;
  deal_no?: string;
  bank_short?: string | null;
  profit_center?: string | null;
  business?: string | null;
  kind?: string;
  direction?: string;
  status?: string;
  amount_inr?: number;
  required_margin_inr?: number;
  commission_wasted_to_date?: number;
  end_date?: string | null;
  docs?: string[];
  // Legacy snapshot fields accessed by domain controllers (gradually narrow per controller).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

export interface SnapshotPayload {
  as_of?: string;
  users?: SnapshotUser[];
  settings?: Record<string, unknown>;
  instruments?: SnapshotInstrument[];
  bank_limits?: Record<string, unknown>[];
  money_released?: Record<string, unknown>[];
  recon_breaks?: Record<string, unknown>[];
  signoffs?: Record<string, unknown>[];
  alerts?: Record<string, unknown>[];
  event_log?: Record<string, unknown>[];
  pipeline_runs?: Record<string, unknown>[];
  bank_statements?: Record<string, unknown>[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  agent_proposals?: Record<string, any>[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  banks?: Record<string, any>[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tasks?: Record<string, any>[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  blockers?: Record<string, any>[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  money_breaks?: Record<string, any>[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

export interface InstrumentDto {
  [key: string]: unknown;
  id: number;
  company_code: string | null;
  deal_no: string;
  kind: string;
  bg_type: string | null;
  bg_structure: string | null;
  direction: string;
  bank_id: number | null;
  bank_short: string | null;
  bank_name: string | null;
  bank_swift: string | null;
  bank_ref_no: string | null;
  counterparty_id: number | null;
  counterparty_name: string | null;
  amount: number;
  currency: string;
  amount_inr: number;
  tolerance_pct: number;
  start_date: string | null;
  end_date: string | null;
  claim_expiry_date: string | null;
  latest_shipment_date: string | null;
  maturity_date: string | null;
  release_date: string | null;
  cancellation_date: string | null;
  contract_end_date: string | null;
  profit_center: string | null;
  cost_center: string | null;
  business: string | null;
  margin_pct: number | null;
  commission_rate: number | null;
  margin_fd_no: string | null;
  required_margin_inr: number;
  first_demand: boolean;
  auto_renewal: boolean;
  e_bg: boolean;
  nesl_ebg_id: string | null;
  status: string;
  milestone: string | null;
  version_no: number;
  days_to_end: number | null;
  days_to_claim_expiry: number | null;
  days_overdue: number | null;
  commission_wasted_to_date: number;
  closure_items_done: number;
  closure_items_total: number;
  data_issue: boolean;
  source_missing: boolean;
  links: string[];
  docs: string[];
}
