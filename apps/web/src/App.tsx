import React, { useEffect, useState } from 'react';
import { Route, Routes, useNavigate, useParams, useLocation } from 'react-router-dom';
import {
  Button,
  ClickableTile,
  DataTable,
  Dropdown,
  Header,
  HeaderGlobalAction,
  HeaderGlobalBar,
  HeaderName,
  InlineNotification,
  Modal,
  NumberInput,
  SideNav,
  SideNavItems,
  SideNavLink,
  StructuredListBody,
  StructuredListCell,
  StructuredListRow,
  StructuredListWrapper,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tag,
  TextArea,
  TextInput,
  Theme,
  Tile,
} from '@carbon/react';
import {
  CheckmarkOutline,
  Compare,
  Dashboard,
  Link as LinkIcon,
  ListBulleted,
  Meter,
  Notification,
  Report,
  Settings,
  Sun,
  Moon,
  Upload,
} from '@carbon/icons-react';
import { apiFetch } from './api/client';
import { StatusTag } from './components/StatusTag';
import { formatDate, formatInrExact, formatInrShort } from './utils/format';

const DEV_USERS = [
  { email: 'cfo@demo.local', label: 'Rajesh Mehta (CFO)' },
  { email: 'treasury.head@demo.local', label: 'Priya Nair (Treasury Head)' },
  { email: 'treasury1@demo.local', label: 'Amit Kulkarni (Treasury)' },
  { email: 'finance@demo.local', label: 'Vikram Rao (Finance Controller)' },
  { email: 'projects@demo.local', label: 'Sunil Patil (Business: 1100/1200)' },
  { email: 'viewer@demo.local', label: 'Kavita Shah (Viewer)' },
  { email: 'admin@demo.local', label: 'Admin' },
];

export default function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const [dark, setDark] = useState(false);
  const [userEmail, setUserEmail] = useState('cfo@demo.local');

  return (
    <Theme theme={dark ? 'g100' : 'white'}>
      <Header aria-label="LC & BG Control Tower">
        <HeaderName prefix="SAP TRM" onClick={() => navigate('/')}>
          LC &amp; BG Control Tower
        </HeaderName>
        <HeaderGlobalBar>
          <div style={{ display: 'flex', alignItems: 'center', marginRight: '1rem', width: 260 }}>
            <Dropdown
              id="role-switcher"
              titleText=""
              label="User role"
              size="sm"
              items={DEV_USERS}
              selectedItem={DEV_USERS.find((u) => u.email === userEmail) || DEV_USERS[0]}
              itemToString={(i) => (i ? i.label : '')}
              onChange={({ selectedItem }) => selectedItem && setUserEmail(selectedItem.email)}
            />
          </div>
          <HeaderGlobalAction
            aria-label="Toggle theme"
            tooltipAlignment="end"
            onClick={() => setDark((d) => !d)}
          >
            {dark ? <Sun size={20} /> : <Moon size={20} />}
          </HeaderGlobalAction>
        </HeaderGlobalBar>
      </Header>

      <SideNav aria-label="Main navigation" isFixedNav expanded>
        <SideNavItems>
          <SideNavLink renderIcon={Dashboard} isActive={location.pathname === '/'} onClick={() => navigate('/')}>Dashboard</SideNavLink>
          <SideNavLink renderIcon={ListBulleted} isActive={location.pathname.startsWith('/register')} onClick={() => navigate('/register')}>Register</SideNavLink>
          <SideNavLink renderIcon={LinkIcon} isActive={location.pathname.startsWith('/deals')} onClick={() => navigate('/deals')}>Deals</SideNavLink>
          <SideNavLink renderIcon={Meter} isActive={location.pathname.startsWith('/limits')} onClick={() => navigate('/limits')}>Limits</SideNavLink>
          <SideNavLink renderIcon={Compare} isActive={location.pathname.startsWith('/recon')} onClick={() => navigate('/recon')}>Reconciliation</SideNavLink>
          <SideNavLink renderIcon={CheckmarkOutline} isActive={location.pathname.startsWith('/closure')} onClick={() => navigate('/closure')}>Closure</SideNavLink>
          <SideNavLink renderIcon={Notification} isActive={location.pathname.startsWith('/alerts')} onClick={() => navigate('/alerts')}>Alerts</SideNavLink>
          <SideNavLink renderIcon={Report} isActive={location.pathname.startsWith('/reports')} onClick={() => navigate('/reports')}>Reports</SideNavLink>
          <SideNavLink renderIcon={Upload} isActive={location.pathname.startsWith('/uploads')} onClick={() => navigate('/uploads')}>Uploads</SideNavLink>
          <SideNavLink renderIcon={Settings} isActive={location.pathname.startsWith('/admin')} onClick={() => navigate('/admin')}>Admin</SideNavLink>
        </SideNavItems>
      </SideNav>

      <main style={{ marginLeft: 256, marginTop: 48, minHeight: 'calc(100vh - 48px)' }}>
        <div className="page-content">
          <Routes>
            <Route path="/" element={<DashboardPage userEmail={userEmail} />} />
            <Route path="/register" element={<RegisterPage userEmail={userEmail} />} />
            <Route path="/instruments/:id" element={<InstrumentDetailPage userEmail={userEmail} />} />
            <Route path="/deals" element={<DealsPage userEmail={userEmail} />} />
            <Route path="/limits" element={<LimitsPage userEmail={userEmail} />} />
            <Route path="/recon" element={<ReconPage userEmail={userEmail} />} />
            <Route path="/closure" element={<ClosurePage userEmail={userEmail} />} />
            <Route path="/alerts" element={<AlertsPage userEmail={userEmail} />} />
            <Route path="/reports" element={<ReportsPage userEmail={userEmail} />} />
            <Route path="/uploads" element={<UploadsPage />} />
            <Route path="/admin" element={<AdminPage userEmail={userEmail} />} />
          </Routes>
        </div>
      </main>
    </Theme>
  );
}

function DashboardPage({ userEmail }: { userEmail: string }) {
  const navigate = useNavigate();
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    apiFetch('/dashboard/summary', userEmail).then(setData).catch((e) => setErr(e.message));
  }, [userEmail]);

  if (err) return <InlineNotification kind="error" title="API unreachable" subtitle={`${err}. Start the API server on port 3000.`} />;
  if (!data) return <p>Loading dashboard...</p>;

  const t = data.tiles;
  const openTotal = t.openExposure.bgValueInr + t.openExposure.lcValueInr;

  return (
    <div>
      <h2>Dashboard</h2>
      <p style={{ color: '#525252', marginBottom: '1.5rem' }}>
        As of {formatDate(data.asOf)} · Last synced {data.lastSyncAt} · Company code 1000 (Astral)
      </p>

      <div className="kpi-grid">
        <ClickableTile className="kpi-tile" onClick={() => navigate('/register')}>
          <div style={{ fontSize: 12, color: '#525252' }}>Open exposure</div>
          <div className="kpi-value">{formatInrShort(openTotal)}</div>
          <div style={{ fontSize: 12, color: '#525252' }}>{t.openExposure.bgCount} BGs {formatInrShort(t.openExposure.bgValueInr)} · {t.openExposure.lcCount} LCs {formatInrShort(t.openExposure.lcValueInr)}</div>
        </ClickableTile>

        <ClickableTile className="kpi-tile" onClick={() => navigate('/limits')}>
          <div style={{ fontSize: 12, color: '#525252' }}>Bank limit used</div>
          <div className="kpi-value">{t.limitUsed.overallPct}%</div>
          <div style={{ fontSize: 12, color: '#525252' }}>Highest: {t.limitUsed.topSubLimit?.bank} {t.limitUsed.topSubLimit?.type} {t.limitUsed.topSubLimit?.pct}%</div>
        </ClickableTile>

        <ClickableTile className="kpi-tile" onClick={() => navigate('/closure')}>
          <div style={{ fontSize: 12, color: '#525252' }}>Overdue for closure</div>
          <div className={`kpi-value ${t.overdueForClosure.count > 0 ? 'kpi-error' : ''}`}>{formatInrShort(t.overdueForClosure.valueInr)}</div>
          <div style={{ fontSize: 12, color: '#525252' }}>{t.overdueForClosure.count} items · {formatInrShort(t.overdueForClosure.commissionWastedInr)} wasted</div>
        </ClickableTile>

        <ClickableTile className="kpi-tile" onClick={() => navigate('/closure')}>
          <div style={{ fontSize: 12, color: '#525252' }}>Money released YTD</div>
          <div className="kpi-value kpi-success">{formatInrShort(t.moneyReleasedYtd.limitInr)}</div>
          <div style={{ fontSize: 12, color: '#525252' }}>Margin {formatInrShort(t.moneyReleasedYtd.marginInr)} · {formatInrShort(t.moneyReleasedYtd.yearlyCommissionInr)}/yr</div>
        </ClickableTile>

        <ClickableTile className="kpi-tile" onClick={() => navigate('/recon')}>
          <div style={{ fontSize: 12, color: '#525252' }}>Reconciliation breaks</div>
          <div className="kpi-value">{t.reconciliation.openBreaks} open</div>
          <div style={{ fontSize: 12, color: '#525252' }}>{formatInrShort(t.reconciliation.valueInr)} · oldest {t.reconciliation.oldestDays}d</div>
        </ClickableTile>

        <ClickableTile className="kpi-tile" onClick={() => navigate('/register?status=PAYMENT_DUE')}>
          <div style={{ fontSize: 12, color: '#525252' }}>Payments due (30d)</div>
          <div className="kpi-value">{formatInrShort(t.paymentsDue30d.valueInr)}</div>
          <div style={{ fontSize: 12, color: '#525252' }}>{t.paymentsDue30d.count} usance LCs</div>
        </ClickableTile>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem' }}>
        <Tile>
          <h4>Exposure vs limit by bank</h4>
          <p style={{ fontSize: 12, color: '#525252', marginBottom: '1rem' }}>LC (blue) · BG (purple) · Rs crore</p>
          {data.exposureByBank.map((b: any) => {
            const bgPct = b.bgLimitInr ? Math.min(100, (b.bgUsedInr / b.bgLimitInr) * 100) : 0;
            const lcPct = b.lcLimitInr ? Math.min(100, (b.lcUsedInr / b.lcLimitInr) * 100) : 0;
            return (
              <div key={b.bank} style={{ marginBottom: '0.75rem', cursor: 'pointer' }} onClick={() => navigate('/limits')}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                  <strong>{b.bank}</strong>
                  <span className="mono">BG {bgPct.toFixed(1)}% · LC {lcPct.toFixed(1)}%</span>
                </div>
                <div className="bar-track"><div className={bgPct >= 90 ? 'bar-fill-err' : 'bar-fill-bg'} style={{ width: `${bgPct}%` }} /></div>
                <div className="bar-track"><div className="bar-fill-lc" style={{ width: `${lcPct}%` }} /></div>
              </div>
            );
          })}
        </Tile>

        <Tile>
          <h4>Today&apos;s actions</h4>
          <Table size="sm" className="section-gap">
            <TableHead>
              <TableRow>
                <TableHeader>Severity</TableHeader>
                <TableHeader>Alert</TableHeader>
                <TableHeader>Due</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {data.todaysActions.map((a: any) => (
                <TableRow key={a.id} onClick={() => navigate('/alerts')} style={{ cursor: 'pointer' }}>
                  <TableCell><Tag type={a.severity === 'CRITICAL' ? 'red' : a.severity === 'HIGH' ? 'magenta' : 'cool-gray'} size="sm">{a.severity}</Tag></TableCell>
                  <TableCell>{a.title}</TableCell>
                  <TableCell>{formatDate(a.due_date)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Tile>
      </div>
    </div>
  );
}

function RegisterPage({ userEmail }: { userEmail: string }) {
  const navigate = useNavigate();
  const [rows, setRows] = useState<any[]>([]);
  const [q, setQ] = useState('');

  useEffect(() => {
    apiFetch(`/instruments${q ? `?q=${encodeURIComponent(q)}` : ''}`, userEmail).then((d) => setRows(d.rows || [])).catch(() => {});
  }, [userEmail, q]);

  const headers = [
    { key: 'status', header: 'Status' },
    { key: 'deal_no', header: 'Deal no' },
    { key: 'bank_ref_no', header: 'Bank ref' },
    { key: 'kind', header: 'Kind' },
    { key: 'bank_short', header: 'Bank' },
    { key: 'counterparty_name', header: 'Counterparty' },
    { key: 'amount_inr', header: 'Amount (Rs cr)' },
    { key: 'end_date', header: 'End / validity' },
    { key: 'claim_expiry_date', header: 'Claim expiry' },
    { key: 'closure', header: 'Closure' },
  ];

  const dtRows = rows.slice(0, 60).map((r) => ({ ...r, id: String(r.id), closure: `${r.closure_items_done}/${r.closure_items_total}` }));

  return (
    <div>
      <h2>Register</h2>
      <div style={{ margin: '1rem 0', maxWidth: 420 }}>
        <TextInput id="reg-search" labelText="Search deal no, bank ref, or counterparty" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <DataTable rows={dtRows} headers={headers} isSortable>
        {({ rows: tRows, headers: tHeaders, getHeaderProps, getRowProps, getTableProps }) => (
          <Table {...getTableProps()} size="sm">
            <TableHead>
              <TableRow>
                {tHeaders.map((h) => <TableHeader {...getHeaderProps({ header: h })} key={h.key}>{h.header}</TableHeader>)}
              </TableRow>
            </TableHead>
            <TableBody>
              {tRows.map((row) => {
                const orig = rows.find((x) => String(x.id) === row.id);
                return (
                  <TableRow {...getRowProps({ row })} key={row.id} onClick={() => navigate(`/instruments/${row.id}`)} style={{ cursor: 'pointer' }}>
                    <TableCell><StatusTag status={orig.status} /></TableCell>
                    <TableCell className="mono">{orig.deal_no}</TableCell>
                    <TableCell className="mono">{orig.bank_ref_no || '—'}</TableCell>
                    <TableCell>{orig.kind}{orig.bg_type ? ` (${orig.bg_type})` : ''}</TableCell>
                    <TableCell>{orig.bank_short}</TableCell>
                    <TableCell>{orig.counterparty_name}</TableCell>
                    <TableCell className="num" title={formatInrExact(orig.amount_inr)}>{formatInrShort(orig.amount_inr)}</TableCell>
                    <TableCell>{formatDate(orig.end_date)}</TableCell>
                    <TableCell>{formatDate(orig.claim_expiry_date)}</TableCell>
                    <TableCell className="mono">{orig.closure_items_done}/{orig.closure_items_total}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </DataTable>
    </div>
  );
}

function InstrumentDetailPage({ userEmail }: { userEmail: string }) {
  const { id } = useParams();
  const [inst, setInst] = useState<any>(null);
  const [postings, setPostings] = useState<any[] | null>(null);
  const [postingsErr, setPostingsErr] = useState('');
  const [letter, setLetter] = useState<any>(null);

  useEffect(() => {
    apiFetch(`/instruments/${id}`, userEmail).then(setInst).catch(() => {});
    apiFetch(`/instruments/${id}/postings`, userEmail)
      .then((d) => { setPostings(d.postings); setPostingsErr(''); })
      .catch((e) => { setPostings(null); setPostingsErr(e.message); });
  }, [id, userEmail]);

  const openLetter = (type: string) => {
    apiFetch(`/instruments/${id}/draft-letter?type=${type}`, userEmail).then(setLetter).catch(() => {});
  };

  if (!inst) return <p>Loading instrument...</p>;

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
        <div>
          <h2 className="mono">{inst.deal_no}</h2>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginTop: '0.25rem' }}>
            <StatusTag status={inst.status} />
            <Tag type="cool-gray" size="sm">{inst.kind}</Tag>
            <span className="mono">{inst.bank_ref_no}</span>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <Button kind="secondary" size="sm" onClick={() => openLetter('CANCELLATION')}>Draft cancellation letter</Button>
          <Button kind="tertiary" size="sm" onClick={() => openLetter('EXTENSION')}>Draft extension letter</Button>
        </div>
      </div>

      <StructuredListWrapper>
        <StructuredListBody>
          <StructuredListRow><StructuredListCell>Bank</StructuredListCell><StructuredListCell>{inst.bank_name} ({inst.bank_swift})</StructuredListCell></StructuredListRow>
          <StructuredListRow><StructuredListCell>Counterparty</StructuredListCell><StructuredListCell>{inst.counterparty_name}</StructuredListCell></StructuredListRow>
          <StructuredListRow><StructuredListCell>Amount</StructuredListCell><StructuredListCell>{formatInrExact(inst.amount_inr)} ({inst.currency} {inst.amount})</StructuredListCell></StructuredListRow>
          <StructuredListRow><StructuredListCell>Validity / Expiry</StructuredListCell><StructuredListCell>{formatDate(inst.start_date)} → {formatDate(inst.end_date)}</StructuredListCell></StructuredListRow>
          <StructuredListRow><StructuredListCell>Claim expiry</StructuredListCell><StructuredListCell>{formatDate(inst.claim_expiry_date)}</StructuredListCell></StructuredListRow>
          <StructuredListRow><StructuredListCell>Margin FD</StructuredListCell><StructuredListCell className="mono">{inst.margin_fd_no || '—'} ({formatInrShort(inst.required_margin_inr)})</StructuredListCell></StructuredListRow>
          <StructuredListRow><StructuredListCell>Closure progress</StructuredListCell><StructuredListCell>{inst.closure_items_done} of {inst.closure_items_total}</StructuredListCell></StructuredListRow>
        </StructuredListBody>
      </StructuredListWrapper>

      <div className="section-gap">
        <h4>FI Postings (Finance &amp; Treasury Head only)</h4>
        {postingsErr && <InlineNotification kind="info" title="Restricted" subtitle={postingsErr} hideCloseButton />}
        {postings && (
          <Table size="sm">
            <TableHead><TableRow><TableHeader>FI Doc</TableHeader><TableHeader>GL</TableHeader><TableHeader>Amount</TableHeader><TableHeader>Reference Key (Internal)</TableHeader></TableRow></TableHead>
            <TableBody>
              {postings.map((p, idx) => (
                <TableRow key={idx}>
                  <TableCell className="mono">{p.fi_doc_no}</TableCell>
                  <TableCell className="mono">{p.gl_account}</TableCell>
                  <TableCell className="num">{formatInrExact(p.amount)}</TableCell>
                  <TableCell className="mono">{p.reference_key}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <Modal
        open={Boolean(letter)}
        modalHeading="Draft letter (portal never sends to banks)"
        primaryButtonText="Copy text"
        secondaryButtonText="Close"
        onRequestClose={() => setLetter(null)}
        onRequestSubmit={() => { navigator.clipboard?.writeText(`${letter.subject}\n\n${letter.body}`); setLetter(null); }}
      >
        {letter && (
          <div>
            <p><strong>To:</strong> {letter.to}</p>
            <p><strong>Subject:</strong> {letter.subject}</p>
            <pre style={{ whiteSpace: 'pre-wrap', marginTop: '1rem', fontFamily: 'IBM Plex Mono, monospace', fontSize: 12 }}>{letter.body}</pre>
          </div>
        )}
      </Modal>
    </div>
  );
}

function DealsPage({ userEmail }: { userEmail: string }) {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => { apiFetch('/deals', userEmail).then((d) => setRows(d.instruments || [])).catch(() => {}); }, [userEmail]);
  return (
    <div>
      <h2>Deal view (PO-linked instruments)</h2>
      <Table size="sm" className="section-gap">
        <TableHead><TableRow><TableHeader>Link</TableHeader><TableHeader>Deal</TableHeader><TableHeader>Kind</TableHeader><TableHeader>Amount</TableHeader><TableHeader>Status</TableHeader></TableRow></TableHead>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="mono">{(r.links || []).join(', ')}</TableCell>
              <TableCell className="mono">{r.deal_no}</TableCell>
              <TableCell>{r.kind}</TableCell>
              <TableCell className="num">{formatInrShort(r.amount_inr)}</TableCell>
              <TableCell><StatusTag status={r.status} /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function LimitsPage({ userEmail }: { userEmail: string }) {
  const [limits, setLimits] = useState<any[]>([]);
  const [banks, setBanks] = useState<any[]>([]);
  const [reqAmt, setReqAmt] = useState(60000000);
  const [whatIf, setWhatIf] = useState<any>(null);

  useEffect(() => {
    apiFetch('/limits', userEmail).then((d) => { setLimits(d.limits || []); setBanks(d.banks || []); }).catch(() => {});
  }, [userEmail]);

  const runWhatIf = (bankId: number, type: 'LC' | 'BG') => {
    apiFetch('/limits/what-if', userEmail, { method: 'POST', body: JSON.stringify({ bankId, type, amountInr: reqAmt }) }).then(setWhatIf);
  };

  return (
    <div>
      <h2>Bank Limits &amp; What-if Check</h2>
      <Table size="sm" className="section-gap">
        <TableHead><TableRow><TableHeader>Bank</TableHeader><TableHeader>Bucket</TableHeader><TableHeader>Sanctioned</TableHeader><TableHeader>Used</TableHeader><TableHeader>Headroom</TableHeader><TableHeader>Util %</TableHeader></TableRow></TableHead>
        <TableBody>
          {limits.map((l, idx) => (
            <TableRow key={idx}>
              <TableCell><strong>{l.bank_short}</strong></TableCell>
              <TableCell>{l.limit_type}</TableCell>
              <TableCell className="num">{formatInrShort(l.sanctioned_inr)}</TableCell>
              <TableCell className="num">{formatInrShort(l.used_inr)}</TableCell>
              <TableCell className="num">{formatInrShort(l.headroom_inr)}</TableCell>
              <TableCell className="num"><Tag type={l.utilisation_pct >= 90 ? 'red' : 'green'} size="sm">{l.utilisation_pct}%</Tag></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <Tile className="section-gap">
        <h4>What-if check (test Rs 6 cr BG at ICICI)</h4>
        <div style={{ display: 'flex', gap: '1rem', alignItems: 'flex-end', marginTop: '0.75rem' }}>
          <NumberInput id="whatif-amt" label="Amount (INR)" value={reqAmt} onChange={(_, { value }) => setReqAmt(Number(value || 0))} />
          <Button onClick={() => runWhatIf(banks.find((b) => b.short_code === 'ICICI')?.id || 3, 'BG')}>Check ICICI BG</Button>
        </div>
        {whatIf && (
          <div style={{ marginTop: '1rem' }}>
            <InlineNotification
              kind={whatIf.pass ? 'success' : 'error'}
              title={whatIf.pass ? 'Pass — sufficient headroom' : 'Fail — exceeds sub-limit headroom'}
              subtitle={`Headroom after: ${formatInrShort(whatIf.headroomAfterSublimit)}`}
              hideCloseButton
            />
            {whatIf.suggestions?.map((s: any, idx: number) => (
              <p key={idx} style={{ fontSize: 13, marginTop: 4 }}>
                {s.kind === 'CLOSE_OVERDUE' ? `Suggestion: Close ${s.instruments.length} overdue/ready BGs to free ${formatInrShort(s.freesInr)}` : `Alternative bank: ${s.bank} (${formatInrShort(s.headroomInr)} free)`}
              </p>
            ))}
          </div>
        )}
      </Tile>
    </div>
  );
}

function ReconPage({ userEmail }: { userEmail: string }) {
  const [rows, setRows] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const load = () => apiFetch('/recon/breaks', userEmail).then((d) => setRows(d.rows || []));
  useEffect(() => { load().catch(() => {}); }, [userEmail]);

  const trySignoff = () => {
    apiFetch('/recon/signoffs', userEmail, { method: 'POST', body: JSON.stringify({ period: '2027-03' }) })
      .then(() => setMsg('Signed off 2027-03 successfully.'))
      .catch((e) => setMsg(e.message));
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h2>Reconciliation Breaks (R1–R6)</h2>
        <Button size="sm" onClick={trySignoff}>Sign off 2027-03</Button>
      </div>
      {msg && <InlineNotification kind="warning" title="Sign-off status" subtitle={msg} onClose={() => setMsg('')} />}
      <Table size="sm" className="section-gap">
        <TableHead><TableRow><TableHeader>Check</TableHeader><TableHeader>Type</TableHeader><TableHeader>Bank</TableHeader><TableHeader>Diff</TableHeader><TableHeader>Age</TableHeader><TableHeader>Status</TableHeader><TableHeader>Action</TableHeader></TableRow></TableHead>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="mono">{r.check_id}</TableCell>
              <TableCell>{r.break_type}</TableCell>
              <TableCell>{r.bank}</TableCell>
              <TableCell className="num">{formatInrShort(r.diff_inr)}</TableCell>
              <TableCell>{r.age_days}d</TableCell>
              <TableCell><Tag type={r.status === 'OPEN' ? 'red' : r.status === 'ACCEPTED' ? 'gray' : 'magenta'} size="sm">{r.status}</Tag></TableCell>
              <TableCell>
                <Button size="sm" kind="ghost" onClick={() => apiFetch(`/recon/breaks/${r.id}/accept`, userEmail, { method: 'POST', body: JSON.stringify({ reason: 'Reviewed & accepted' }) }).then(load).catch((e) => setMsg(e.message))}>
                  Accept
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function ClosurePage({ userEmail }: { userEmail: string }) {
  const navigate = useNavigate();
  const [rows, setRows] = useState<any[]>([]);
  const [view, setView] = useState('overdue');
  useEffect(() => { apiFetch(`/closure?view=${view}`, userEmail).then((d) => setRows(d.rows || [])).catch(() => {}); }, [userEmail, view]);

  return (
    <div>
      <h2>Closure &amp; Money Released</h2>
      <div style={{ display: 'flex', gap: '0.5rem', margin: '1rem 0' }}>
        <Button size="sm" kind={view === 'overdue' ? 'primary' : 'secondary'} onClick={() => setView('overdue')}>Overdue for closure</Button>
        <Button size="sm" kind={view === 'ready' ? 'primary' : 'secondary'} onClick={() => setView('ready')}>Ready to close</Button>
        <Button size="sm" kind={view === 'closed' ? 'primary' : 'secondary'} onClick={() => setView('closed')}>Closed</Button>
      </div>
      <Table size="sm">
        <TableHead><TableRow><TableHeader>Deal</TableHeader><TableHeader>Bank</TableHeader><TableHeader>Counterparty</TableHeader><TableHeader>Amount</TableHeader><TableHeader>Wasted</TableHeader><TableHeader>Status</TableHeader></TableRow></TableHead>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id} onClick={() => navigate(`/instruments/${r.id}`)} style={{ cursor: 'pointer' }}>
              <TableCell className="mono">{r.deal_no}</TableCell>
              <TableCell>{r.bank_short}</TableCell>
              <TableCell>{r.counterparty_name}</TableCell>
              <TableCell className="num">{formatInrShort(r.amount_inr)}</TableCell>
              <TableCell className="num">{formatInrExact(r.commission_wasted_to_date)}</TableCell>
              <TableCell><StatusTag status={r.status} /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function AlertsPage({ userEmail }: { userEmail: string }) {
  const [rows, setRows] = useState<any[]>([]);
  const [selected, setSelected] = useState<any>(null);
  const [note, setNote] = useState('');
  const load = () => apiFetch('/alerts', userEmail).then((d) => setRows(d.rows || []));
  useEffect(() => { load().catch(() => {}); }, [userEmail]);

  return (
    <div>
      <h2>Alerts Queue (A1–A24)</h2>
      <Table size="sm" className="section-gap">
        <TableHead><TableRow><TableHeader>Rule</TableHeader><TableHeader>Severity</TableHeader><TableHeader>Title</TableHeader><TableHeader>Status</TableHeader><TableHeader>Action</TableHeader></TableRow></TableHead>
        <TableBody>
          {rows.map((a) => (
            <TableRow key={a.id}>
              <TableCell className="mono">{a.rule_id}</TableCell>
              <TableCell><Tag type={a.severity === 'CRITICAL' ? 'red' : a.severity === 'HIGH' ? 'magenta' : 'cool-gray'} size="sm">{a.severity}</Tag></TableCell>
              <TableCell>{a.title}</TableCell>
              <TableCell>{a.status}</TableCell>
              <TableCell><Button size="sm" kind="ghost" onClick={() => setSelected(a)}>Decide</Button></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <Modal
        open={Boolean(selected)}
        modalHeading={selected ? `Decision: ${selected.title}` : ''}
        primaryButtonText="Record decision"
        secondaryButtonText="Cancel"
        onRequestClose={() => setSelected(null)}
        onRequestSubmit={() => {
          apiFetch(`/alerts/${selected.id}/decision`, userEmail, { method: 'POST', body: JSON.stringify({ decision: 'RELEASE', note: note || 'Proceeding with release' }) }).then(() => { setSelected(null); setNote(''); load(); });
        }}
      >
        <TextArea id="alert-note" labelText="Decision note (required)" value={note} onChange={(e) => setNote(e.target.value)} />
      </Modal>
    </div>
  );
}

function ReportsPage({ userEmail }: { userEmail: string }) {
  const [catalog, setCatalog] = useState<any[]>([]);
  useEffect(() => { apiFetch('/reports', userEmail).then((d) => setCatalog(d.catalog || [])).catch(() => {}); }, [userEmail]);
  return (
    <div>
      <h2>Reports Catalog (RP-01 to RP-21)</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '1rem', marginTop: '1rem' }}>
        {catalog.map((r) => (
          <Tile key={r.id}>
            <div className="mono" style={{ fontSize: 12, color: '#525252' }}>{r.id}</div>
            <h5 style={{ margin: '0.25rem 0' }}>{r.name}</h5>
            <p style={{ fontSize: 12, color: '#525252' }}>{r.audience}</p>
          </Tile>
        ))}
      </div>
    </div>
  );
}

function UploadsPage() {
  return (
    <div>
      <h2>Uploads</h2>
      <InlineNotification kind="info" title="Phase 1 intake" subtitle="Upload bank statements, BG/LC evidence documents, or SAP S21 ALV Excel exports (.xlsx/.csv, max 20 MB, SHA-256 verified)." hideCloseButton />
    </div>
  );
}

function AdminPage({ userEmail }: { userEmail: string }) {
  const [users, setUsers] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  useEffect(() => {
    apiFetch('/admin/users', userEmail).then((d) => setUsers(d.rows || [])).catch(() => {});
    apiFetch('/admin/runs', userEmail).then((d) => setRuns(d.rows || [])).catch(() => {});
  }, [userEmail]);

  return (
    <div>
      <h2>Admin</h2>
      <h4 className="section-gap">Users &amp; Roles</h4>
      <Table size="sm">
        <TableHead><TableRow><TableHeader>Name</TableHeader><TableHeader>Email</TableHeader><TableHeader>Role</TableHeader></TableRow></TableHead>
        <TableBody>{users.map((u) => <TableRow key={u.email}><TableCell>{u.name}</TableCell><TableCell className="mono">{u.email}</TableCell><TableCell>{u.role}</TableCell></TableRow>)}</TableBody>
      </Table>
      <h4 className="section-gap">Pipeline Runs</h4>
      <Table size="sm">
        <TableHead><TableRow><TableHeader>Run</TableHeader><TableHeader>As-of</TableHeader><TableHeader>Source</TableHeader><TableHeader>Loaded</TableHeader><TableHeader>Status</TableHeader></TableRow></TableHead>
        <TableBody>{runs.map((r) => <TableRow key={r.id}><TableCell>#{r.id}</TableCell><TableCell>{r.as_of}</TableCell><TableCell>{r.source_mode}</TableCell><TableCell>{r.rows_loaded}</TableCell><TableCell><Tag type="green" size="sm">{r.status}</Tag></TableCell></TableRow>)}</TableBody>
      </Table>
    </div>
  );
}
