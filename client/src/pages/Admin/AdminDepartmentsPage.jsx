import React, { useState, useEffect, useCallback } from 'react';
import { useReports } from '../../hooks/useReports';
import { useAuth } from '../../hooks/useAuth';
import { apiRequest } from '../../lib/api';
import Card from '../../components/common/Card';
import Button from '../../components/common/Button';
import Alert from '../../components/common/Alert';
import Badge from '../../components/common/Badge';
import {
  Building2,
  Plus,
  Edit2,
  PowerOff,
  Search,
  X,
  Users,
  ShieldAlert,
  ExternalLink,
  CheckCircle2,
  Eye,
  ChevronLeft,
  ChevronRight
} from 'lucide-react';

const VERIFICATION_LABELS = {
  verified: { label: 'Verified', variant: 'success' },
  published_unreverified: { label: 'Snapshot: 08 Dec 2025 (Unverified)', variant: 'warning' },
  awaiting_verification: { label: 'Awaiting verification', variant: 'info' },
  demo_unverified: { label: 'Demo data — Unverified', variant: 'warning' },
  conflict_flagged: { label: 'Conflict flagged', variant: 'danger' }
};

export const AdminDepartmentsPage = () => {
  const { user: currentAdmin } = useAuth();
  const { departmentsList, saveDepartment, deleteDepartment, isMockMode } = useReports();

  const [activeTab, setActiveTab] = useState('directorate'); // 'directorate' | 'departments'
  const [feedback, setFeedback] = useState(null);

  // =========================================================================
  // TAB 1: Official GBA & 5 City Corporations Directorate Officers
  // =========================================================================
  const [officers, setOfficers] = useState([]);
  const [officersTotal, setOfficersTotal] = useState(0);
  const [officersPage, setOfficersPage] = useState(1);
  const [officersLimit] = useState(20);
  const [officersLoading, setOfficersLoading] = useState(false);
  const [officersError, setOfficersError] = useState(null);
  const [lastImport, setLastImport] = useState(null);
  const [facets, setFacets] = useState({
    corporations: [],
    zones: [],
    administrativeLevels: ['GBA Head Office', 'City Corporation', 'Zone']
  });

  const [dirSearch, setDirSearch] = useState('');
  const [levelFilter, setLevelFilter] = useState('');
  const [corpFilter, setCorpFilter] = useState('');
  const [zoneFilter, setZoneFilter] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [conflictOnly, setConflictOnly] = useState(false);

  const [selectedOfficer, setSelectedOfficer] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [linkDeptId, setLinkDeptId] = useState('');

  const fetchDirectorateOfficers = useCallback(async () => {
    if (isMockMode) {
      setOfficers([]);
      setOfficersTotal(0);
      return;
    }
    setOfficersLoading(true);
    setOfficersError(null);
    try {
      const params = new URLSearchParams();
      params.set('page', String(officersPage));
      params.set('limit', String(officersLimit));
      if (dirSearch.trim()) params.set('q', dirSearch.trim());
      if (levelFilter) params.set('administrativeLevel', levelFilter);
      if (corpFilter) params.set('corporation', corpFilter);
      if (zoneFilter) params.set('zone', zoneFilter);
      if (deptFilter) params.set('departmentId', deptFilter);
      if (conflictOnly) params.set('hasConflict', 'true');

      const data = await apiRequest(`/admin/directorate/officers?${params.toString()}`);
      setOfficers(data?.items || []);
      setOfficersTotal(data?.total || 0);
      if (data?.facets) setFacets(data.facets);
      if (data?.lastImport) setLastImport(data.lastImport);
    } catch (err) {
      setOfficersError(err?.message || 'Failed to load official directorate records.');
    } finally {
      setOfficersLoading(false);
    }
  }, [isMockMode, officersPage, officersLimit, dirSearch, levelFilter, corpFilter, zoneFilter, deptFilter, conflictOnly]);

  useEffect(() => {
    if (activeTab === 'directorate') {
      fetchDirectorateOfficers();
    }
  }, [activeTab, fetchDirectorateOfficers]);

  const handleOpenOfficerDetail = async (officerUid) => {
    setDetailLoading(true);
    try {
      const detail = await apiRequest(`/admin/directorate/officers/${encodeURIComponent(officerUid)}`);
      setSelectedOfficer(detail);
      setLinkDeptId(detail?.assignments?.[0]?.departmentId?._id || detail?.assignments?.[0]?.departmentId || '');
    } catch (err) {
      setFeedback({ type: 'alert', message: err?.message || 'Unable to load officer details.' });
    } finally {
      setDetailLoading(false);
    }
  };

  const handleVerifyOfficer = async (officerUid) => {
    try {
      await apiRequest(`/admin/directorate/officers/${encodeURIComponent(officerUid)}/verify`, {
        method: 'PATCH',
        body: { verificationState: 'verified' }
      });
      setFeedback({ type: 'success', message: `Officer ${officerUid} marked as verified.` });
      await handleOpenOfficerDetail(officerUid);
      fetchDirectorateOfficers();
    } catch (err) {
      setFeedback({ type: 'alert', message: err?.message || 'Verification update failed.' });
    }
  };

  const handleLinkDepartment = async (assignmentKey) => {
    try {
      await apiRequest(`/admin/directorate/assignments/${encodeURIComponent(assignmentKey)}/department`, {
        method: 'PATCH',
        body: { departmentId: linkDeptId || null }
      });
      setFeedback({
        type: 'success',
        message: linkDeptId
          ? 'Officer assignment linked to municipal department.'
          : 'Department link removed from officer assignment.'
      });
      if (selectedOfficer?.officerUid) {
        await handleOpenOfficerDetail(selectedOfficer.officerUid);
      }
      fetchDirectorateOfficers();
    } catch (err) {
      setFeedback({ type: 'alert', message: err?.message || 'Failed to update department link.' });
    }
  };

  // =========================================================================
  // TAB 2: CivicReflex Operational Departments
  // =========================================================================
  const [searchQuery, setSearchQuery] = useState('');
  const [editingDept, setEditingDept] = useState(null);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const [formData, setFormData] = useState({
    id: '',
    name: '',
    code: '',
    description: '',
    administrativeScope: 'CivicReflex Operational',
    corporationName: '',
    contactEmail: ''
  });

  const filteredDepts = (departmentsList || []).filter((d) => {
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchName = (d.name || '').toLowerCase().includes(q);
      const matchCode = (d.code || '').toLowerCase().includes(q);
      const matchOfficer = (d.nodalOfficer || '').toLowerCase().includes(q);
      if (!matchName && !matchCode && !matchOfficer) return false;
    }
    return true;
  });

  const handleOpenAdd = () => {
    setEditingDept(null);
    setFormData({
      id: '',
      name: '',
      code: '',
      description: '',
      administrativeScope: 'CivicReflex Operational',
      corporationName: '',
      contactEmail: ''
    });
    setIsModalOpen(true);
  };

  const handleOpenEdit = (dept) => {
    setEditingDept(dept);
    setFormData({
      id: dept.id,
      name: dept.name || '',
      code: dept.code || '',
      description: dept.description || '',
      administrativeScope: dept.administrativeScope || 'CivicReflex Operational',
      corporationName: dept.corporationName || '',
      contactEmail: dept.contactEmail || ''
    });
    setIsModalOpen(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.name || !formData.code) {
      setFeedback({ type: 'alert', message: 'Department Name and Code are required.' });
      return;
    }

    const res = await saveDepartment(formData, currentAdmin);
    if (res?.success) {
      setFeedback({
        type: 'success',
        message: `Department "${formData.name}" details successfully recorded.`
      });
      setIsModalOpen(false);
    } else {
      setFeedback({
        type: 'alert',
        message: res?.error || 'Failed to save department details.'
      });
    }
  };

  const handleDeactivate = async (deptId, deptName) => {
    if (window.confirm(`Deactivate "${deptName}"? Existing reports, tickets, and categories will be preserved.`)) {
      const res = await deleteDepartment(deptId, currentAdmin);
      if (res?.success) {
        setFeedback({
          type: 'success',
          message: `Department ${deptName} safely deactivated. Linked records remain intact.`
        });
      } else {
        setFeedback({
          type: 'alert',
          message: res?.error || `Failed to deactivate department ${deptName}.`
        });
      }
    }
  };

  const totalPages = Math.max(1, Math.ceil(officersTotal / officersLimit));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          flexWrap: 'wrap',
          gap: '1rem',
          backgroundColor: '#FFFFFF',
          padding: '1.25rem 1.5rem',
          border: '1px solid var(--color-border)',
          borderLeft: '4px solid #4F46E5',
          borderRadius: '2px',
          boxShadow: 'var(--shadow-card)'
        }}
      >
        <div>
          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 700 }}>
            Greater Bengaluru Authority &amp; City Corporations
          </div>
          <h1 style={{ fontFamily: 'var(--font-serif)', color: 'var(--color-primary-navy)', fontSize: '1.5rem', margin: '0.25rem 0' }}>
            Municipal Departments &amp; Directorate Directory
          </h1>
          <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.875rem', margin: 0 }}>
            Inspect official GBA head-office &amp; 5 City Corporation officer records (snapshot 08 Dec 2025) alongside live CivicReflex operational department metrics.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <Button
            variant="primary"
            size="sm"
            icon={Plus}
            onClick={handleOpenAdd}
          >
            Add Municipal Department
          </Button>
        </div>
      </div>

      {/* Tab Switcher */}
      <div style={{ display: 'flex', gap: '0.5rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.5rem' }}>
        <Button
          variant={activeTab === 'directorate' ? 'primary' : 'secondary'}
          size="sm"
          icon={Users}
          onClick={() => setActiveTab('directorate')}
        >
          GBA &amp; City Corporations Directory ({officersTotal})
        </Button>
        <Button
          variant={activeTab === 'departments' ? 'primary' : 'secondary'}
          size="sm"
          icon={Building2}
          onClick={() => setActiveTab('departments')}
        >
          CivicReflex Operational Departments ({filteredDepts.length})
        </Button>
      </div>

      {feedback && (
        <Alert
          type={feedback.type}
          title="Directorate Registry"
          dismissible
          onDismiss={() => setFeedback(null)}
        >
          {feedback.message}
        </Alert>
      )}

      {/* ===================================================================== */}
      {/* TAB 1: Official Government Directorate Officers                       */}
      {/* ===================================================================== */}
      {activeTab === 'directorate' && (
        <>
          <Card>
            <Card.Body>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem', alignItems: 'end' }}>
                <div style={{ position: 'relative' }}>
                  <label className="form-label" style={{ fontSize: '0.75rem' }}>Search Officer / Role / Contact</label>
                  <div style={{ position: 'relative' }}>
                    <input
                      type="text"
                      placeholder="Name, designation, phone, email..."
                      value={dirSearch}
                      onChange={(e) => {
                        setDirSearch(e.target.value);
                        setOfficersPage(1);
                      }}
                      className="form-control"
                      style={{ paddingLeft: '2.1rem', fontSize: '0.8125rem' }}
                    />
                    <Search
                      size={15}
                      color="var(--color-text-muted)"
                      style={{ position: 'absolute', left: '0.7rem', top: '50%', transform: 'translateY(-50%)' }}
                    />
                  </div>
                </div>

                <div>
                  <label className="form-label" style={{ fontSize: '0.75rem' }}>Administrative Level</label>
                  <select
                    className="form-control"
                    style={{ fontSize: '0.8125rem' }}
                    value={levelFilter}
                    onChange={(e) => {
                      setLevelFilter(e.target.value);
                      setOfficersPage(1);
                    }}
                  >
                    <option value="">All Levels</option>
                    {(facets.administrativeLevels || []).map((lvl) => (
                      <option key={lvl} value={lvl}>{lvl}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="form-label" style={{ fontSize: '0.75rem' }}>Corporation / Authority</label>
                  <select
                    className="form-control"
                    style={{ fontSize: '0.8125rem' }}
                    value={corpFilter}
                    onChange={(e) => {
                      setCorpFilter(e.target.value);
                      setOfficersPage(1);
                    }}
                  >
                    <option value="">All Authorities</option>
                    {(facets.corporations || []).map((corp) => (
                      <option key={corp} value={corp}>{corp}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="form-label" style={{ fontSize: '0.75rem' }}>Zone</label>
                  <select
                    className="form-control"
                    style={{ fontSize: '0.8125rem' }}
                    value={zoneFilter}
                    onChange={(e) => {
                      setZoneFilter(e.target.value);
                      setOfficersPage(1);
                    }}
                  >
                    <option value="">All Zones</option>
                    {(facets.zones || []).map((z) => (
                      <option key={z} value={z}>{z}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="form-label" style={{ fontSize: '0.75rem' }}>Linked Department</label>
                  <select
                    className="form-control"
                    style={{ fontSize: '0.8125rem' }}
                    value={deptFilter}
                    onChange={(e) => {
                      setDeptFilter(e.target.value);
                      setOfficersPage(1);
                    }}
                  >
                    <option value="">All (incl. Unassigned)</option>
                    {(departmentsList || []).map((d) => (
                      <option key={d.id || d._id} value={d._id || d.id}>{d.name}</option>
                    ))}
                  </select>
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8125rem', cursor: 'pointer', paddingBottom: '0.4rem' }}>
                  <input
                    type="checkbox"
                    checked={conflictOnly}
                    onChange={(e) => {
                      setConflictOnly(e.target.checked);
                      setOfficersPage(1);
                    }}
                  />
                  <span>Conflicts / Irregularities Only</span>
                </label>
              </div>

              {lastImport && (
                <div style={{ marginTop: '0.75rem', fontSize: '0.75rem', color: 'var(--color-text-muted)', display: 'flex', flexWrap: 'wrap', gap: '1rem' }}>
                  <span><strong>Source Snapshot Date:</strong> {lastImport.asOfDate}</span>
                  <span><strong>Last Import ID:</strong> {lastImport.importId}</span>
                  <span><strong>Note:</strong> Blank email fields mean not provided in source PDF, not absence of email.</span>
                </div>
              )}
            </Card.Body>
          </Card>

          <Card>
            <Card.Header variant="navy">
              <Card.Title icon={Users}>
                Published Government Officers ({officersTotal})
              </Card.Title>
            </Card.Header>
            <Card.Body noPadding>
              {officersLoading ? (
                <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                  Loading official directorate records...
                </div>
              ) : officersError ? (
                <div style={{ padding: '1.5rem' }}>
                  <Alert type="alert" title="Error">{officersError}</Alert>
                </div>
              ) : officers.length === 0 ? (
                <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                  No government officer records match your current filters (or the official CSV import has not been applied to this database yet).
                </div>
              ) : (
                <div className="table-responsive">
                  <table className="gov-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead>
                      <tr>
                        <th>Officer Name &amp; Designation</th>
                        <th>Administrative Level</th>
                        <th>Corporation &amp; Zone</th>
                        <th>Published Contact</th>
                        <th>Linked Dept.</th>
                        <th>Source &amp; Verification</th>
                        <th style={{ width: '90px', textAlign: 'right' }}>Inspect</th>
                      </tr>
                    </thead>
                    <tbody>
                      {officers.map((off) => {
                        const ver = VERIFICATION_LABELS[off.verificationState] || VERIFICATION_LABELS.published_unreverified;
                        const primaryAsn = off.assignments?.[0];
                        const hasFlags = (off.dataQualityFlags || []).some((f) => f !== 'blank_email');

                        return (
                          <tr key={off.officerUid}>
                            <td>
                              <div style={{ fontWeight: 700, color: 'var(--color-primary-navy)' }}>
                                {off.nameAsPublished}
                              </div>
                              <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
                                {off.designationAsPublished}
                              </div>
                            </td>
                            <td style={{ fontSize: '0.8125rem', fontWeight: 600 }}>
                              {off.administrativeLevel}
                            </td>
                            <td style={{ fontSize: '0.8125rem' }}>
                              {(off.assignments || []).map((a) => (
                                <div key={a.assignmentKey} style={{ marginBottom: '2px' }}>
                                  <strong>{a.corporationAsPublished}</strong>
                                  <span style={{ color: 'var(--color-text-muted)' }}> — {a.zoneAsPublished}</span>
                                </div>
                              ))}
                            </td>
                            <td style={{ fontSize: '0.75rem', fontFamily: 'monospace' }}>
                              <div>{off.phoneAsPublished || 'Not available'}</div>
                              <div style={{ color: 'var(--color-text-muted)' }}>
                                {off.emailAsPublished || 'Not published'}
                              </div>
                            </td>
                            <td style={{ fontSize: '0.8125rem' }}>
                              {primaryAsn?.departmentId?.name ? (
                                <Badge variant="info">{primaryAsn.departmentId.name}</Badge>
                              ) : (
                                <span style={{ color: 'var(--color-text-muted)' }}>Not assigned</span>
                              )}
                            </td>
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                <Badge variant={ver.variant}>{ver.label}</Badge>
                                <span style={{ fontSize: '0.6875rem', color: 'var(--color-text-muted)' }}>
                                  As of {off.source?.asOfDate || '2025-12-08'}
                                </span>
                                {hasFlags && (
                                  <span style={{ fontSize: '0.6875rem', color: '#B45309', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                                    <ShieldAlert size={11} />
                                    {off.dataQualityFlags.filter((f) => f !== 'blank_email').join(', ')}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <button
                                type="button"
                                onClick={() => handleOpenOfficerDetail(off.officerUid)}
                                style={{
                                  background: '#F8FAFC',
                                  border: '1px solid var(--color-border)',
                                  padding: '4px 8px',
                                  borderRadius: '2px',
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                  fontSize: '0.75rem'
                                }}
                              >
                                <Eye size={13} color="var(--color-gov-blue)" />
                                View
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Pagination */}
              {officersTotal > officersLimit && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.75rem 1rem', borderTop: '1px solid var(--color-border)', fontSize: '0.8125rem' }}>
                  <span>Page {officersPage} of {totalPages} ({officersTotal} officers)</span>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={ChevronLeft}
                      disabled={officersPage <= 1}
                      onClick={() => setOfficersPage((p) => Math.max(1, p - 1))}
                    >
                      Previous
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={ChevronRight}
                      disabled={officersPage >= totalPages}
                      onClick={() => setOfficersPage((p) => Math.min(totalPages, p + 1))}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </Card.Body>
          </Card>
        </>
      )}

      {/* ===================================================================== */}
      {/* TAB 2: CivicReflex Operational Departments                            */}
      {/* ===================================================================== */}
      {activeTab === 'departments' && (
        <>
          <Card>
            <Card.Body>
              <div style={{ position: 'relative', maxWidth: '400px' }}>
                <input
                  type="text"
                  placeholder="Search by department name, code, or nodal officer..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="form-control"
                  style={{ paddingLeft: '2.25rem', fontSize: '0.8125rem' }}
                />
                <Search
                  size={16}
                  color="var(--color-text-muted)"
                  style={{ position: 'absolute', left: '0.75rem', top: '50%', transform: 'translateY(-50%)' }}
                />
              </div>
            </Card.Body>
          </Card>

          <Card>
            <Card.Header variant="navy">
              <Card.Title icon={Building2}>
                Municipal Directorate Registry ({filteredDepts.length})
              </Card.Title>
            </Card.Header>
            <Card.Body noPadding>
              <div className="table-responsive">
                <table className="gov-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th style={{ width: '130px' }}>Dept. Code</th>
                      <th>Department Name</th>
                      <th>Nodal Executive Officer</th>
                      <th style={{ width: '100px', textAlign: 'center' }}>Engineers</th>
                      <th style={{ width: '100px', textAlign: 'center' }}>Active Cases</th>
                      <th style={{ width: '130px', textAlign: 'center' }}>SLA Compliance</th>
                      <th style={{ width: '130px' }}>Budget Cap</th>
                      <th style={{ width: '100px', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDepts.length === 0 ? (
                      <tr>
                        <td colSpan={8} style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--color-text-muted)' }}>
                          No operational departments found.
                        </td>
                      </tr>
                    ) : filteredDepts.map((d) => {
                      const engineers = d.engineersCount ?? d.officerCount ?? 0;
                      const activeCases = d.activeCases ?? d.activeComplaints ?? 0;
                      const sla = d.slaComplianceRate;
                      const budget = d.budgetAllocation?.amount || d.budgetAllocated;
                      const ver = VERIFICATION_LABELS[d.verificationStatus] || VERIFICATION_LABELS.awaiting_verification;

                      return (
                        <tr key={d.id || d.code}>
                          <td style={{ fontFamily: 'monospace', fontWeight: 700, color: '#4F46E5', fontSize: '0.8125rem' }}>
                            {d.code}
                          </td>
                          <td>
                            <div style={{ fontWeight: 700, color: 'var(--color-primary-navy)' }}>{d.name}</div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                              {d.contactEmail || 'Contact not available'}
                            </div>
                            <div style={{ marginTop: '4px' }}>
                              <Badge variant={ver.variant}>{ver.label}</Badge>
                            </div>
                          </td>
                          <td>
                            {d.nodalOfficer ? (
                              <>
                                <div style={{ fontSize: '0.8125rem', fontWeight: 600 }}>{d.nodalOfficer}</div>
                                <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-muted)' }}>
                                  {d.nodalOfficerDetails?.designation || 'Assigned Nodal Officer'}
                                </div>
                              </>
                            ) : (
                              <span style={{ fontSize: '0.8125rem', color: 'var(--color-text-muted)' }}>
                                Not assigned
                              </span>
                            )}
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: 700 }}>
                            {engineers}
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: 700, color: 'var(--color-primary-navy)' }}>
                            {activeCases}
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            {sla !== null && sla !== undefined ? (
                              <span style={{ fontWeight: 800, color: sla >= 90 ? '#16A34A' : '#D97706' }}>
                                {sla}%
                              </span>
                            ) : (
                              <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                                Not available
                              </span>
                            )}
                          </td>
                          <td style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                            {budget ? (
                              <div>
                                <div>{budget}</div>
                                {d.budgetAllocation?.financialYear && (
                                  <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-muted)' }}>
                                    FY {d.budgetAllocation.financialYear}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>
                                Not available
                              </span>
                            )}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <div style={{ display: 'inline-flex', gap: '4px' }}>
                              <button
                                type="button"
                                onClick={() => handleOpenEdit(d)}
                                style={{
                                  background: '#F8FAFC',
                                  border: '1px solid var(--color-border)',
                                  padding: '4px 6px',
                                  borderRadius: '2px',
                                  cursor: 'pointer'
                                }}
                                title="Edit Department"
                              >
                                <Edit2 size={13} color="var(--color-gov-blue)" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeactivate(d.id || d.code, d.name)}
                                style={{
                                  background: '#FEF2F2',
                                  border: '1px solid #FECACA',
                                  padding: '4px 6px',
                                  borderRadius: '2px',
                                  cursor: 'pointer'
                                }}
                                title="Deactivate Department"
                              >
                                <PowerOff size={13} color="#DC2626" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card.Body>
          </Card>
        </>
      )}

      {/* ===================================================================== */}
      {/* OFFICER DETAIL MODAL                                                  */}
      {/* ===================================================================== */}
      {(selectedOfficer || detailLoading) && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 70,
            backgroundColor: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem'
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              width: '100%',
              maxWidth: '640px',
              maxHeight: '90vh',
              overflowY: 'auto',
              borderRadius: '2px',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)'
            }}
          >
            <div
              style={{
                backgroundColor: 'var(--color-primary-navy)',
                color: '#FFFFFF',
                padding: '1rem 1.25rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center'
              }}
            >
              <h3 style={{ margin: 0, fontSize: '1rem', fontFamily: 'var(--font-serif)' }}>
                {detailLoading ? 'Loading Officer Record...' : `Official Officer Record — ${selectedOfficer.officerUid}`}
              </h3>
              <button
                type="button"
                onClick={() => setSelectedOfficer(null)}
                style={{ background: 'none', border: 'none', color: '#FFFFFF', cursor: 'pointer' }}
              >
                <X size={20} />
              </button>
            </div>

            {selectedOfficer && !detailLoading && (
              <div style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1rem', fontSize: '0.875rem' }}>
                <div>
                  <div style={{ fontSize: '1.125rem', fontWeight: 700, color: 'var(--color-primary-navy)' }}>
                    {selectedOfficer.nameAsPublished}
                  </div>
                  <div style={{ color: 'var(--color-text-secondary)' }}>
                    {selectedOfficer.designationAsPublished}
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', background: '#F8FAFC', padding: '0.75rem', border: '1px solid var(--color-border)' }}>
                  <div><strong>Administrative Level:</strong> {selectedOfficer.administrativeLevel}</div>
                  <div><strong>Phone (as published):</strong> {selectedOfficer.phoneAsPublished || 'Not available'}</div>
                  <div><strong>Email (as published):</strong> {selectedOfficer.emailAsPublished || 'Not published in source'}</div>
                  <div><strong>Verification:</strong> {selectedOfficer.verificationStatus}</div>
                </div>

                {/* Source Provenance */}
                <div style={{ border: '1px solid var(--color-border)', padding: '0.75rem' }}>
                  <div style={{ fontWeight: 700, marginBottom: '0.25rem' }}>Official Source Provenance</div>
                  <div><strong>Document:</strong> {selectedOfficer.source?.title}</div>
                  <div><strong>As-Of Date:</strong> {selectedOfficer.source?.asOfDate}</div>
                  <div><strong>Source File:</strong> {selectedOfficer.source?.datasetFile}</div>
                  {selectedOfficer.source?.url && (
                    <div style={{ marginTop: '4px' }}>
                      <a href={selectedOfficer.source.url} target="_blank" rel="noreferrer" style={{ color: 'var(--color-gov-blue)', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        View Official PDF Source <ExternalLink size={12} />
                      </a>
                    </div>
                  )}
                </div>

                {/* Assignments & Department Linking */}
                <div>
                  <div style={{ fontWeight: 700, marginBottom: '0.5rem' }}>Published Postings &amp; Assignments</div>
                  {(selectedOfficer.assignments || []).map((a) => (
                    <div key={a.assignmentKey} style={{ border: '1px solid var(--color-border)', padding: '0.75rem', marginBottom: '0.5rem' }}>
                      <div><strong>Corporation:</strong> {a.corporationAsPublished}</div>
                      <div><strong>Zone:</strong> {a.zoneAsPublished}</div>
                      <div><strong>Role:</strong> {a.roleAsPublished}</div>
                      <div style={{ marginTop: '0.5rem', display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                        <select
                          className="form-control"
                          style={{ fontSize: '0.8125rem', maxWidth: '280px' }}
                          value={linkDeptId}
                          onChange={(e) => setLinkDeptId(e.target.value)}
                        >
                          <option value="">Not assigned to a CivicReflex Department</option>
                          {(departmentsList || []).map((d) => (
                            <option key={d.id || d._id} value={d._id || d.id}>{d.name} ({d.code})</option>
                          ))}
                        </select>
                        <Button variant="secondary" size="sm" onClick={() => handleLinkDepartment(a.assignmentKey)}>
                          Save Dept. Link
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Conflict Peers */}
                {selectedOfficer.conflictPeers?.length > 0 && (
                  <Alert type="warning" title="Identity / Contact Conflict Flagged">
                    <div>This record shares a phone number or normalized name with another published entry:</div>
                    <ul style={{ margin: '0.25rem 0 0 1.25rem' }}>
                      {selectedOfficer.conflictPeers.map((peer) => (
                        <li key={peer.officerUid}>
                          {peer.nameAsPublished} — {peer.designationAsPublished} ({peer.phoneAsPublished})
                        </li>
                      ))}
                    </ul>
                  </Alert>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: '0.5rem', borderTop: '1px solid var(--color-border)' }}>
                  <Button
                    variant="primary"
                    size="sm"
                    icon={CheckCircle2}
                    onClick={() => handleVerifyOfficer(selectedOfficer.officerUid)}
                  >
                    Mark as Verified
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setSelectedOfficer(null)}>
                    Close
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* ADD / EDIT OPERATIONAL DEPARTMENT MODAL                               */}
      {/* ===================================================================== */}
      {isModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            backgroundColor: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem'
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              width: '100%',
              maxWidth: '540px',
              borderRadius: '2px',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)',
              overflow: 'hidden'
            }}
          >
            <div
              style={{
                backgroundColor: 'var(--color-primary-navy)',
                color: '#FFFFFF',
                padding: '1rem 1.25rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center'
              }}
            >
              <h3 style={{ margin: 0, fontSize: '1rem', fontFamily: 'var(--font-serif)' }}>
                {editingDept ? `Edit ${editingDept.name}` : 'Add Municipal Department'}
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                style={{ background: 'none', border: 'none', color: '#FFFFFF', cursor: 'pointer' }}
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSubmit}>
              <div style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '0.75rem' }}>
                  <div className="form-group">
                    <label className="form-label" htmlFor="dept-name">Department Name <span className="required">*</span></label>
                    <input
                      id="dept-name"
                      type="text"
                      required
                      className="form-control"
                      placeholder="e.g. Solid Waste Management"
                      value={formData.name}
                      onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="dept-code">Dept Code <span className="required">*</span></label>
                    <input
                      id="dept-code"
                      type="text"
                      required
                      disabled={Boolean(editingDept)}
                      className="form-control"
                      placeholder="e.g. BSWML-SWM"
                      value={formData.code}
                      onChange={(e) => setFormData({ ...formData, code: e.target.value })}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                  <div className="form-group">
                    <label className="form-label" htmlFor="dept-scope">Administrative Scope</label>
                    <select
                      id="dept-scope"
                      className="form-control"
                      value={formData.administrativeScope}
                      onChange={(e) => setFormData({ ...formData, administrativeScope: e.target.value })}
                    >
                      <option value="CivicReflex Operational">CivicReflex Operational</option>
                      <option value="GBA">Greater Bengaluru Authority (GBA)</option>
                      <option value="City Corporation">City Corporation</option>
                    </select>
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="dept-email">Official Contact Email</label>
                    <input
                      id="dept-email"
                      type="email"
                      className="form-control"
                      placeholder="Leave blank if unavailable"
                      value={formData.contactEmail}
                      onChange={(e) => setFormData({ ...formData, contactEmail: e.target.value })}
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="dept-desc">Description</label>
                  <input
                    id="dept-desc"
                    type="text"
                    className="form-control"
                    placeholder="Department mandate or scope..."
                    value={formData.description}
                    onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  />
                </div>
              </div>

              <div style={{ backgroundColor: '#F8FAFC', padding: '0.75rem 1.25rem', borderTop: '1px solid var(--color-border)', display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <Button variant="secondary" size="sm" type="button" onClick={() => setIsModalOpen(false)}>
                  Cancel
                </Button>
                <Button variant="primary" size="sm" type="submit">
                  Save Department
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminDepartmentsPage;
