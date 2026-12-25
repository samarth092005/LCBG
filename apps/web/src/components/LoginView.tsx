import React, { useState } from 'react';
import { Button, Tag } from '@carbon/react';
import { ArrowRight, Locked, Security } from '@carbon/icons-react';

export interface Persona {
  email: string;
  name: string;
  role: string;
  scope: string;
  tagType: any;
}

export const PERSONAS: Persona[] = [
  { email: 'cfo@demo.local', name: 'Rajesh Mehta', role: 'CFO', scope: 'Full portfolio · approvals · no FI ref keys', tagType: 'blue' },
  { email: 'treasury.head@demo.local', name: 'Priya Nair', role: 'TREASURY_HEAD', scope: 'Full access incl. FI postings, limits & settings', tagType: 'purple' },
  { email: 'treasury1@demo.local', name: 'Amit Kulkarni', role: 'TREASURY', scope: 'Register · uploads · closure · draft letters', tagType: 'teal' },
  { email: 'finance@demo.local', name: 'Vikram Rao', role: 'FINANCE', scope: 'FI postings · break acceptance · period sign-off', tagType: 'green' },
  { email: 'projects@demo.local', name: 'Sunil Patil', role: 'BUSINESS', scope: 'Scoped to profit centres 1100 & 1200 (Pipes)', tagType: 'cool-gray' },
  { email: 'viewer@demo.local', name: 'Kavita Shah', role: 'VIEWER', scope: 'Read-only dashboard & register', tagType: 'gray' },
  { email: 'admin@demo.local', name: 'Admin', role: 'ADMIN', scope: 'Users, settings, code map & pipeline runs', tagType: 'warm-gray' },
];

export const LoginView: React.FC<{ onSignIn: (persona: Persona) => void }> = ({ onSignIn }) => {
  const [selected, setSelected] = useState<Persona>(PERSONAS[0]);

  return (
    <div className="login-shell">
      <section className="login-left">
        <div>
          <div className="login-eyebrow">SAP TRM · Trade Finance Add-on · Company Code 1000</div>
          <h1 className="login-headline">Find the money stuck in forgotten LCs and BGs.</h1>
          <p className="login-sub">
            Reconcile SAP TRM deals, FI postings, and bank statements in one calm workspace.
            Track every milestone from request to bank cancellation, surface wasted commission,
            and protect non-fund-based limit headroom.
          </p>

          <div className="login-metrics">
            <div>
              <div className="login-metric-val">107</div>
              <div className="login-metric-lbl">Tracked instruments</div>
            </div>
            <div>
              <div className="login-metric-val">5 Banks</div>
              <div className="login-metric-lbl">HDFC · SBI · ICICI · AXIS · KOTAK</div>
            </div>
            <div>
              <div className="login-metric-val">R1–R6</div>
              <div className="login-metric-lbl">Automated recon &amp; A1–A24 alerts</div>
            </div>
          </div>
        </div>

        <div className="login-safety">
          <Locked size={14} />
          <span>READ-ONLY SAP S21 ARCHITECTURE · ZERO WRITE-BACK · HUMAN-APPROVED DRAFT LETTERS</span>
        </div>
      </section>

      <section className="login-right">
        <div style={{ maxWidth: 460, width: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
            <Security size={18} />
            <span className="mono" style={{ fontSize: 12, color: '#525252' }}>DEV SSO · ROLE ENTRY</span>
          </div>
          <h2 style={{ fontSize: '1.75rem', fontWeight: 400, margin: '0 0 0.35rem 0' }}>Sign in to Control Tower</h2>
          <p style={{ fontSize: 13, color: '#525252', margin: 0 }}>
            Select a role persona to enter with live RBAC scoping enforced by the API.
          </p>

          <div className="persona-grid">
            {PERSONAS.map((p) => {
              const isSelected = selected.email === p.email;
              return (
                <button
                  key={p.email}
                  type="button"
                  className={`persona-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => setSelected(p)}
                >
                  <div>
                    <div className="persona-name">{p.name}</div>
                    <div className="persona-desc">{p.scope}</div>
                  </div>
                  <Tag type={p.tagType} size="sm">{p.role}</Tag>
                </button>
              );
            })}
          </div>

          <Button
            size="lg"
            renderIcon={ArrowRight}
            style={{ width: '100%', maxWidth: '100%' }}
            onClick={() => onSignIn(selected)}
          >
            Enter as {selected.name} ({selected.role})
          </Button>
          <p style={{ fontSize: 11, color: '#6f6f6f', marginTop: '1rem' }}>
            Production deployments authenticate via company OIDC (Azure AD / Entra ID).
          </p>
        </div>
      </section>
    </div>
  );
};
