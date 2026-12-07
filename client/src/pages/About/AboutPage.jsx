import React, { useEffect, useState } from 'react';
import Breadcrumbs from '../../components/common/Breadcrumbs';
import Card from '../../components/common/Card';
import Table from '../../components/common/Table';
import Badge from '../../components/common/Badge';
import Alert from '../../components/common/Alert';
import Emblem from '../../components/common/Emblem';
import { SLA_TARGETS } from '../../data/mockStatistics';
import { apiRequest, IS_MOCK_MODE } from '../../lib/api';
import { ShieldCheck, Target, Award, CheckCircle2 } from 'lucide-react';

const FALLBACK_DIRECTORY_OFFICERS = [
  { corporation: 'Central City Corporation', zone: 'Corporation-wide', officerName: 'Sri. Rajendra Cholan P, I.A.S.', designation: 'Commissioner', phone: '94485 73007', email: 'commissionerbccc@gmail.com' },
  { corporation: 'Central City Corporation', zone: 'Zone 01', officerName: 'Suguna', designation: 'Chief Engineer', phone: '94806 83016', email: '' },
  { corporation: 'Central City Corporation', zone: 'Zone 02', officerName: 'Vijayakumar Haridas', designation: 'Chief Engineer', phone: '94806 83059', email: '' },
  { corporation: 'East City Corporation', zone: 'Corporation-wide', officerName: 'Sri. Ramesh D S, I.A.S.', designation: 'Commissioner', phone: '87627 08901', email: 'commissioner.becc@gmail.com' },
  { corporation: 'East City Corporation', zone: 'Zone 01', officerName: 'M Lokesh', designation: 'Chief Engineer', phone: '94806 83176', email: '' },
  { corporation: 'East City Corporation', zone: 'Zone 02', officerName: 'M Krishnamurthy', designation: 'Chief Engineer', phone: '94806 83822', email: '' },
  { corporation: 'West City Corporation', zone: 'Corporation-wide', officerName: 'Dr. Rajendra K V, I.A.S.', designation: 'Commissioner', phone: '99722 46800', email: 'commissioner.bwcc@gmail.com' },
  { corporation: 'West City Corporation', zone: 'Zone 01', officerName: 'Svayamprabha', designation: 'Chief Engineer', phone: '96321 84693', email: '' },
  { corporation: 'West City Corporation', zone: 'Zone 02', officerName: 'G Vishvanath', designation: 'Chief Engineer', phone: '9480684268', email: '' },
  { corporation: 'North City Corporation', zone: 'Corporation-wide', officerName: 'Sri. Pommala Sunil Kumar, I.A.S.', designation: 'Commissioner', phone: '94806 84949', email: 'bengalurunorthcitycorporation@gmail.com' },
  { corporation: 'North City Corporation', zone: 'Zone 01', officerName: 'S P Ranganath', designation: 'Chief Engineer', phone: '94806 84473', email: '' },
  { corporation: 'North City Corporation', zone: 'Zone 02', officerName: 'Yamuna', designation: 'Chief Engineer', phone: '94806 83126', email: '' },
  { corporation: 'South City Corporation', zone: 'Corporation-wide', officerName: 'Sri. Ramesh K N I.A.S.', designation: 'Commissioner', phone: '94825 09549', email: 'comm.south.bga@gmail.comm' },
  { corporation: 'South City Corporation', zone: 'Zone 01', officerName: 'Basavaraj Kabade', designation: 'Chief Engineer', phone: '97396 25025', email: '' },
  { corporation: 'South City Corporation', zone: 'Zone 02', officerName: 'K V Ravi', designation: 'Chief Engineer', phone: '94806 83818', email: '' }
];

export const AboutPage = () => {
  const [liveSlaRows, setLiveSlaRows] = useState(null);
  const [slaError, setSlaError] = useState(false);
  const [directoryOfficers, setDirectoryOfficers] = useState(FALLBACK_DIRECTORY_OFFICERS);
  const [directoryNote, setDirectoryNote] = useState('Source snapshot: 08 Dec 2025 — current appointment not reverified');

  useEffect(() => {
    if (IS_MOCK_MODE) return undefined;
    let active = true;
    apiRequest('/reports/public-stats')
      .then((data) => {
        if (!active) return;
        const t = data?.slaTargets;
        if (t && typeof t.highSlaHours === 'number') {
          setLiveSlaRows([
            { department: 'Priority Redressal (Critical / High)', service: 'Urgent Safety & Infrastructure Hazards', timeline: `${t.highSlaHours} Hours` },
            { department: 'Standard Municipal Works (Medium)', service: 'Roads, Drainage, Sanitation & Streetlights', timeline: `${t.mediumSlaHours} Hours` },
            { department: 'Routine Maintenance (Low)', service: 'General Civic Upkeep & Non-Urgent Requests', timeline: `${t.lowSlaHours} Hours` },
            { department: 'Executive Escalation', service: 'Automatic Admin Escalation After Breach', timeline: `${t.autoEscalationDays} Days` }
          ]);
        } else {
          setSlaError(true);
        }
      })
      .catch(() => {
        if (active) setSlaError(true);
      });

    apiRequest('/stats/directory')
      .then((data) => {
        if (!active) return;
        if (Array.isArray(data?.officers) && data.officers.length > 0) {
          setDirectoryOfficers(data.officers);
        }
        if (data?.verificationNote) {
          setDirectoryNote(data.verificationNote);
        }
      })
      .catch(() => {
        // Keep transcribed fallback directory if live endpoint is unreachable
      });

    return () => {
      active = false;
    };
  }, []);
  const slaColumns = [
    {
      header: 'Department / Wing',
      key: 'department',
      render: (val) => <span style={{ fontWeight: 600 }}>{val}</span>
    },
    {
      header: 'Civic Infrastructure Service',
      key: 'service',
      render: (val) => <span style={{ color: 'var(--color-primary-navy)' }}>{val}</span>
    },
    {
      header: 'Mandatory SLA Benchmark',
      key: 'timeline',
      render: (val) => (
        <span style={{ fontWeight: 700, color: 'var(--color-success-green)', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
          <CheckCircle2 size={13} /> {val}
        </span>
      )
    }
  ];

  const officerColumns = [
    {
      header: 'Ward & Zone',
      key: 'corporation',
      render: (val, row) => (
        <div>
          <strong>{val}</strong>{' '}
          <span style={{ color: 'var(--color-text-secondary)', fontSize: '0.75rem' }}>
            ({row.zone}{typeof row.wardCount === 'number' && row.wardCount > 0 ? ` • ${row.wardCount} Wards` : ''})
          </span>
        </div>
      )
    },
    { header: 'Designated Officer', key: 'officerName', render: (val) => <span style={{ fontWeight: 600, color: 'var(--color-gov-blue)' }}>{val}</span> },
    { header: 'Designation', key: 'designation' },
    {
      header: 'Official Contact',
      key: 'phone',
      render: (val, row) => (
        <div style={{ fontSize: '0.8125rem' }}>
          {val && <div><code>{val}</code></div>}
          {row.email && <div style={{ color: 'var(--color-text-secondary)' }}><code>{row.email}</code></div>}
        </div>
      )
    }
  ];

  return (
    <div>
      <Breadcrumbs items={[{ label: 'About Us' }]} />

      <div className="portal-container" style={{ paddingTop: '2rem' }}>
        {/* Institutional Mission Header */}
        <div
          style={{
            backgroundColor: '#FFFFFF',
            border: '1px solid var(--color-border)',
            borderLeft: '5px solid var(--color-primary-navy)',
            padding: '1.75rem',
            borderRadius: '2px',
            marginBottom: '2rem'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '1.25rem', flexWrap: 'wrap' }}>
            <Emblem size={64} />
            <div>
              <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--color-gold)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Institutional Overview
              </span>
              <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.875rem', margin: '0.25rem 0', color: 'var(--color-primary-navy)' }}>
                About CivicReflex
              </h2>
              <p style={{ fontSize: '1rem', color: 'var(--color-gov-blue)', fontWeight: 600, margin: 0 }}>
                Citizen Civic Services & Accountability Portal — Your City. Your Voice. Accountable Action.
              </p>
            </div>
          </div>
        </div>

        {/* 3 Core Pillars */}
        <div className="grid-3" style={{ gap: '1.25rem', marginBottom: '2.5rem' }}>
          <Card>
            <Card.Header variant="navy">
              <Card.Title icon={Target}>Our Mission</Card.Title>
            </Card.Header>
            <Card.Body>
              <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
                To transform public infrastructure maintenance from reactive complaints into transparent, accountable civic partnerships through geotagged evidence, SLA tracking, and mandatory community verification.
              </p>
            </Card.Body>
          </Card>

          <Card>
            <Card.Header variant="navy">
              <Card.Title icon={ShieldCheck}>Blind Spots Focus</Card.Title>
            </Card.Header>
            <Card.Body>
              <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
                Unlike conventional portals that only fix reported breakdowns, CivicReflex proactively maps pedestrian safety hazards: dark street stretches, missing ramps, and broken pavements, prioritizing women and disabled citizens.
              </p>
            </Card.Body>
          </Card>

          <Card>
            <Card.Header variant="navy">
              <Card.Title icon={Award}>Citizen Verification</Card.Title>
            </Card.Header>
            <Card.Body>
              <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
                No complaint can be closed unilaterally by a contractor or engineer. A minimum threshold of local ward residents must physically verify the remediation, eliminating paper-only completions.
              </p>
            </Card.Body>
          </Card>
        </div>

        {/* Citizen Charter & SLA Section */}
        <section id="sla" style={{ marginBottom: '2.5rem' }}>
          <div className="section-heading">
            <span>Citizen Charter & Service Level Commitments</span>
            <Badge variant="navy">Gazette Benchmark</Badge>
          </div>
          <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', marginBottom: '1rem' }}>
            The following timeframes are statutory Citizen Charter commitments. Unresolved grievances automatically escalate through the municipal hierarchy upon SLA breach.
          </p>
          {IS_MOCK_MODE ? (
            <Table columns={slaColumns} data={SLA_TARGETS} caption="Citizen Charter SLAs" />
          ) : slaError ? (
            <Alert type="info" title="SLA Benchmarks Unavailable">
              Live Citizen Charter SLA thresholds could not be retrieved from the server right now.
            </Alert>
          ) : liveSlaRows ? (
            <Table columns={slaColumns} data={liveSlaRows} caption="Live Citizen Charter SLAs" />
          ) : (
            <div style={{ padding: '1rem', border: '1px solid var(--color-border)', backgroundColor: '#FFFFFF' }}>
              Loading SLA benchmarks...
            </div>
          )}
        </section>

        {/* Ward & Field Engineer Directory */}
        <section id="directory" style={{ marginBottom: '2.5rem' }}>
          <div className="section-heading">
            <span>Ward Engineers & Nodal Officers Directory</span>
            <Badge variant="neutral">{directoryNote}</Badge>
          </div>
          <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', marginBottom: '1rem' }}>
            Designated Chief Engineers and City Corporation Commissioners responsible for municipal zones and wards across Greater Bengaluru Authority (GBA).
          </p>
          <Table columns={officerColumns} data={directoryOfficers} caption="Ward Officers Directory" />
        </section>
      </div>
    </div>
  );
};

export default AboutPage;

