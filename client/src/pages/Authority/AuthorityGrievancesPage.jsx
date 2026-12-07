import React, { useState, useMemo } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useReports } from '../../hooks/useReports';
import { useAuth } from '../../hooks/useAuth';
import Table from '../../components/common/Table';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import Alert from '../../components/common/Alert';
import LiveDataNotice from '../../components/common/LiveDataNotice';
import { formatShortDate, getAuthorityDirectTransitions } from '../../lib/normalizers';
import {
  Search,
  Eye,
  X,
  MapPin,
  Send,
  ArrowRight
} from 'lucide-react';

export const AuthorityGrievancesPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const selectedTicketParam = searchParams.get('ticket') || '';

  const { reports, wardsList, getTicket, getReport, fetchTicketDetails, updateGrievanceStatus, isMockMode, isLoading, apiError, refreshData } = useReports();
  const { user } = useAuth();

  // Filters state
  const [searchQuery, setSearchQuery] = useState(selectedTicketParam);
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [corporationFilter, setCorporationFilter] = useState('ALL');
  const [wardFilter, setWardFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [priorityFilter, setPriorityFilter] = useState('ALL');
  const [sortOrder, setSortOrder] = useState('NEWEST');

  const corporations = useMemo(() => {
    const map = new Map();
    (wardsList || []).forEach((w) => {
      if (w.corporationId && w.corporationName) {
        map.set(String(w.corporationId), w.corporationName);
      }
    });
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => Number(a.id) - Number(b.id));
  }, [wardsList]);

  const availableWards = useMemo(() => {
    return (wardsList || [])
      .filter((w) => corporationFilter === 'ALL' || String(w.corporationId) === corporationFilter)
      .sort((a, b) => (Number(a.wardNo) || 0) - (Number(b.wardNo) || 0));
  }, [wardsList, corporationFilter]);

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 8;

  // Selected complaint detail modal
  const [selectedTicket, setSelectedTicket] = useState(() => {
    if (selectedTicketParam) {
      return getTicket(selectedTicketParam);
    }
    return null;
  });

  // Status transition form within modal
  const [newStatus, setNewStatus] = useState('');
  const [statusRemarks, setStatusRemarks] = useState('');
  const [statusUpdateSuccess, setStatusUpdateSuccess] = useState(false);
  const [statusUpdateBusy, setStatusUpdateBusy] = useState(false);
  const [statusUpdateError, setStatusUpdateError] = useState('');

  // Sync selectedTicket when param changes
  const [prevParam, setPrevParam] = useState(selectedTicketParam);
  if (selectedTicketParam !== prevParam) {
    setPrevParam(selectedTicketParam);
    if (selectedTicketParam) {
      const found = getTicket(selectedTicketParam);
      setSelectedTicket(found);
      setStatusUpdateSuccess(false);
    }
  }

  // Filter & Sort Logic
  const filteredReports = useMemo(() => {
    return reports
      .filter((r) => {
        // Search
        if (searchQuery) {
          const q = searchQuery.toLowerCase();
          const matchTicket = r.ticketNumber.toLowerCase().includes(q);
          const matchTitle = r.title.toLowerCase().includes(q);
          const matchLoc = r.location.toLowerCase().includes(q);
          if (!matchTicket && !matchTitle && !matchLoc) return false;
        }
        // Category
        if (categoryFilter !== 'ALL' && !r.category.toLowerCase().includes(categoryFilter.toLowerCase())) {
          return false;
        }
        // Corporation
        if (corporationFilter === 'UNASSIGNED') {
          if (r.corporationId || (r.wardAssignmentStatus && r.wardAssignmentStatus !== 'unassigned' && r.wardAssignmentStatus !== 'ambiguous')) {
            return false;
          }
        } else if (corporationFilter !== 'ALL' && String(r.corporationId || '') !== corporationFilter) {
          return false;
        }
        // Ward
        if (wardFilter === 'UNASSIGNED') {
          if (r.wardUid || (r.wardNumber && r.wardNumber !== 'Unassigned')) return false;
        } else if (wardFilter !== 'ALL') {
          const matchesUid = r.wardUid && r.wardUid === wardFilter;
          const matchesNum = !r.wardUid && r.wardNumber?.includes(wardFilter);
          if (!matchesUid && !matchesNum) return false;
        }
        // Status
        if (statusFilter === 'ESCALATED_REOPENED') {
          const s = String(r.status || '').toLowerCase();
          if (!s.includes('escalated') && !s.includes('reopened')) return false;
        } else if (statusFilter !== 'ALL' && !String(r.status || '').toLowerCase().includes(statusFilter.toLowerCase())) {
          return false;
        }
        // Priority
        if (priorityFilter !== 'ALL' && r.severity?.toLowerCase() !== priorityFilter.toLowerCase()) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortOrder === 'NEWEST') return b.ticketNumber.localeCompare(a.ticketNumber);
        return a.ticketNumber.localeCompare(b.ticketNumber);
      });
  }, [reports, searchQuery, categoryFilter, corporationFilter, wardFilter, statusFilter, priorityFilter, sortOrder]);

  // Paginated records
  const totalPages = Math.ceil(filteredReports.length / pageSize) || 1;
  const paginatedReports = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredReports.slice(start, start + pageSize);
  }, [filteredReports, currentPage, pageSize]);

  const handleOpenDetail = async (ticketNumber) => {
    const found = getTicket(ticketNumber);
    setSelectedTicket(found);
    setStatusRemarks('');
    setStatusUpdateSuccess(false);
    setStatusUpdateError('');
    if (found) {
      setNewStatus(getAuthorityDirectTransitions(found.currentStatus)[0] || '');
    }
    setSearchParams({ ticket: ticketNumber });

    if (!isMockMode && ticketNumber) {
      try {
        const res = await fetchTicketDetails(ticketNumber);
        if (res?.ticket) {
          setSelectedTicket(res.ticket);
          setNewStatus(getAuthorityDirectTransitions(res.ticket.currentStatus)[0] || '');
        }
      } catch {
        // Keep local ticket preview if refresh fails
      }
    }
  };

  const handleCloseDetail = () => {
    setSelectedTicket(null);
    setSearchParams({});
  };

  const handleStatusTransitionSubmit = async (e) => {
    e.preventDefault();
    if (!selectedTicket || !newStatus || statusUpdateBusy) return;

    setStatusUpdateBusy(true);
    setStatusUpdateError('');
    setStatusUpdateSuccess(false);

    try {
      const updated = await updateGrievanceStatus(selectedTicket.ticketNumber, newStatus, statusRemarks, user);
      setStatusUpdateSuccess(true);
      const refreshed = updated && typeof updated === 'object' ? updated : getTicket(selectedTicket.ticketNumber);
      if (refreshed) {
        setSelectedTicket(refreshed);
        setNewStatus(getAuthorityDirectTransitions(refreshed.currentStatus)[0] || '');
      }
    } catch (err) {
      setStatusUpdateError(err?.message || 'Unable to transition grievance status.');
    } finally {
      setStatusUpdateBusy(false);
    }
  };

  // Table Columns (S.No, Ticket ID, Category, Location, Ward, Date, Priority, Status, Action)
  const columns = [
    {
      header: 'S.No',
      key: 'serial',
      width: '60px',
      align: 'center',
      render: (_, __, idx) => (currentPage - 1) * pageSize + idx + 1
    },
    {
      header: 'Ticket ID',
      key: 'ticketNumber',
      width: '135px',
      render: (val) => (
        <span style={{ fontFamily: 'monospace', fontWeight: 700, color: 'var(--color-gov-blue)' }}>
          {val}
        </span>
      )
    },
    {
      header: 'Complaint Subject & Category',
      key: 'title',
      render: (val, row) => (
        <div>
          <div style={{ fontWeight: 600, color: 'var(--color-primary-navy)', fontSize: '0.875rem' }}>
            {val}
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginTop: '2px' }}>
            {row.category}
          </div>
        </div>
      )
    },
    {
      header: 'Location / Landmark',
      key: 'location',
      width: '200px',
      render: (val, row) => (
        <div style={{ fontSize: '0.8125rem' }}>
          <div>{row.landmark || val}</div>
          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
            <MapPin size={11} style={{ display: 'inline', marginRight: '3px' }} />
            {row.wardNumber || row.location}
          </div>
        </div>
      )
    },
    {
      header: 'Reported Date',
      key: 'reportedAt',
      width: '125px',
      render: (val) => <span style={{ fontSize: '0.8125rem' }}>{formatShortDate(val, 'Today')}</span>
    },
    {
      header: 'Priority',
      key: 'severity',
      width: '95px',
      align: 'center',
      render: (val) => (
        <span
          style={{
            fontSize: '0.75rem',
            fontWeight: 700,
            padding: '2px 8px',
            borderRadius: '2px',
            backgroundColor: val === 'Critical' ? '#FEE2E2' : val === 'High' ? '#FEF3C7' : '#F1F5F9',
            color: val === 'Critical' ? '#991B1B' : val === 'High' ? '#92400E' : '#334155'
          }}
        >
          {val || 'Medium'}
        </span>
      )
    },
    {
      header: 'Current Status',
      key: 'status',
      width: '130px',
      align: 'center',
      render: (val) => <Badge status={val} />
    },
    {
      header: 'Action',
      key: 'actions',
      width: '110px',
      align: 'center',
      render: (_, row) => (
        <Button
          variant="secondary"
          size="sm"
          icon={Eye}
          onClick={() => handleOpenDetail(row.ticketNumber)}
          style={{ padding: '3px 8px', fontSize: '0.75rem' }}
        >
          View Log
        </Button>
      )
    }
  ];

  return (
    <div>
      {/* Header Title */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h1 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.75rem', color: 'var(--color-primary-navy)', margin: '0 0 0.25rem 0' }}>
            Comprehensive Grievance Register
          </h1>
          <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)', margin: 0 }}>
            Master municipal grievance repository with multi-field search, status transitions, and audit trails.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <Button
            variant="gold"
            icon={ArrowRight}
            onClick={() => navigate('/authority/assignments')}
          >
            Go to Work Order Assignments
          </Button>
        </div>
      </div>

      <LiveDataNotice
        isMockMode={isMockMode}
        isLoading={isLoading}
        apiError={apiError}
        onRetry={refreshData}
        resourceLabel="municipal grievance register"
      />

      {/* Filter and Search Bar */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid var(--color-border)',
          borderRadius: '2px',
          padding: '1.25rem',
          boxShadow: 'var(--shadow-subtle)',
          marginBottom: '1.5rem'
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem', marginBottom: '0.75rem' }}>
          {/* Search Query */}
          <div>
            <label className="form-label" style={{ fontSize: '0.75rem' }}>Search Ticket ID / Location</label>
            <div style={{ position: 'relative' }}>
              <input
                type="text"
                className="form-control"
                placeholder="e.g. CR-2026-8842 or M.G. Road"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                style={{ paddingLeft: '28px', fontSize: '0.8125rem' }}
              />
              <Search size={14} style={{ position: 'absolute', left: '8px', top: '50%', transform: 'translateY(-50%)', color: '#94A3B8' }} />
            </div>
          </div>

          {/* Category Filter */}
          <div>
            <label className="form-label" style={{ fontSize: '0.75rem' }}>Category</label>
            <select
              className="form-control"
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value);
                setCurrentPage(1);
              }}
              style={{ fontSize: '0.8125rem' }}
            >
              <option value="ALL">All Civic Categories</option>
              <option value="Road">Road Damage / Potholes</option>
              <option value="Garbage">Garbage and Waste</option>
              <option value="Streetlight">Streetlight Issues</option>
              <option value="Drainage">Drainage and Waterlogging</option>
              <option value="Footpath">Footpath & Accessibility</option>
              <option value="Safety">Public Safety</option>
            </select>
          </div>

          {/* Corporation Filter */}
          <div>
            <label className="form-label" style={{ fontSize: '0.75rem' }}>GBA Corporation</label>
            <select
              className="form-control"
              value={corporationFilter}
              onChange={(e) => {
                setCorporationFilter(e.target.value);
                setWardFilter('ALL');
                setCurrentPage(1);
              }}
              style={{ fontSize: '0.8125rem' }}
            >
              <option value="ALL">All Corporations</option>
              {corporations.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
              <option value="UNASSIGNED">Unassigned / Outside GBA</option>
            </select>
          </div>

          {/* Ward Filter */}
          <div>
            <label className="form-label" style={{ fontSize: '0.75rem' }}>GBA Ward</label>
            <select
              className="form-control"
              value={wardFilter}
              onChange={(e) => {
                setWardFilter(e.target.value);
                setCurrentPage(1);
              }}
              style={{ fontSize: '0.8125rem' }}
            >
              <option value="ALL">All Wards ({availableWards.length})</option>
              <option value="UNASSIGNED">Unassigned</option>
              {availableWards.map((w) => (
                <option key={w.wardUid || w.wardNumber} value={w.wardUid || w.wardNumber}>
                  #{w.wardNo ?? w.wardNumber} {w.wardName}
                </option>
              ))}
            </select>
          </div>

          {/* Status Filter */}
          <div>
            <label className="form-label" style={{ fontSize: '0.75rem' }}>Lifecycle Status</label>
            <select
              className="form-control"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setCurrentPage(1);
              }}
              style={{ fontSize: '0.8125rem' }}
            >
              <option value="ALL">All Lifecycle Statuses</option>
              <option value="Reported">Reported</option>
              <option value="Verified">Verified</option>
              <option value="Under Review">Under Review</option>
              <option value="Assigned">Assigned</option>
              <option value="In Progress">In Progress</option>
              <option value="Resolved">Resolved</option>
              <option value="Citizen-Confirmed">Citizen-Confirmed</option>
              <option value="ESCALATED_REOPENED">Escalated / Reopened</option>
            </select>
          </div>

          {/* Priority Filter */}
          <div>
            <label className="form-label" style={{ fontSize: '0.75rem' }}>Priority Level</label>
            <select
              className="form-control"
              value={priorityFilter}
              onChange={(e) => {
                setPriorityFilter(e.target.value);
                setCurrentPage(1);
              }}
              style={{ fontSize: '0.8125rem' }}
            >
              <option value="ALL">All Priorities</option>
              <option value="Critical">Critical Priority</option>
              <option value="High">High Priority</option>
              <option value="Medium">Medium Priority</option>
              <option value="Low">Low Priority</option>
            </select>
          </div>
        </div>

        {/* Results Counter & Sort */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '0.5rem', borderTop: '1px solid var(--color-border-light)', fontSize: '0.8125rem', color: 'var(--color-text-secondary)' }}>
          <div>
            Showing <strong>{filteredReports.length}</strong> matching grievances (Page {currentPage} of {totalPages})
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span>Sort:</span>
            <select
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value)}
              style={{ fontSize: '0.75rem', padding: '2px 6px', border: '1px solid var(--color-border)' }}
            >
              <option value="NEWEST">Newest First</option>
              <option value="OLDEST">Oldest First</option>
            </select>
          </div>
        </div>
      </div>

      {/* Main Table */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid var(--color-border)',
          borderRadius: '2px',
          padding: '1.25rem',
          boxShadow: 'var(--shadow-subtle)',
          marginBottom: '1.5rem'
        }}
      >
        {!isMockMode && isLoading && reports.length === 0 ? (
          <div style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--color-text-secondary)', fontSize: '0.875rem' }}>
            Loading municipal grievances from backend server...
          </div>
        ) : !isMockMode && apiError && reports.length === 0 ? (
          <div style={{ padding: '2.5rem', textAlign: 'center', color: '#991B1B', fontSize: '0.875rem' }}>
            Grievance register could not be loaded because the backend request failed. Use Retry Connection above.
          </div>
        ) : (
        <Table
          columns={columns}
          data={paginatedReports}
          emptyMessage="No grievances matching the selected filter criteria."
          caption="Municipal Grievance Register Database"
        />
        )}

        {/* Pagination Controls */}
        {totalPages > 1 && (
          <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '0.5rem', marginTop: '1.5rem' }}>
            <Button
              variant="secondary"
              size="sm"
              disabled={currentPage === 1}
              onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
            >
              Previous
            </Button>

            {Array.from({ length: totalPages }, (_, i) => i + 1).map((page) => (
              <button
                key={page}
                type="button"
                onClick={() => setCurrentPage(page)}
                style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: '2px',
                  border: '1px solid var(--color-border)',
                  backgroundColor: currentPage === page ? 'var(--color-gov-blue)' : '#FFFFFF',
                  color: currentPage === page ? '#FFFFFF' : 'var(--color-dark-slate)',
                  fontWeight: 700,
                  fontSize: '0.8125rem',
                  cursor: 'pointer'
                }}
              >
                {page}
              </button>
            ))}

            <Button
              variant="secondary"
              size="sm"
              disabled={currentPage === totalPages}
              onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
            >
              Next
            </Button>
          </div>
        )}
      </div>

      {/* Detailed Complaint Modal / Drawer */}
      {selectedTicket && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.5)',
            zIndex: 2000,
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
              maxWidth: '850px',
              maxHeight: '90vh',
              overflowY: 'auto',
              borderRadius: '2px',
              borderTop: '4px solid var(--color-gov-blue)',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.3)',
              padding: '1.75rem'
            }}
          >
            {/* Modal Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '1px solid var(--color-border)', paddingBottom: '1rem', marginBottom: '1.25rem' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.25rem' }}>
                  <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '1.25rem', color: 'var(--color-primary-navy)' }}>
                    {selectedTicket.ticketNumber}
                  </span>
                  <Badge status={selectedTicket.currentStatus} />
                  <span style={{ fontSize: '0.75rem', fontWeight: 700, padding: '2px 8px', borderRadius: '2px', backgroundColor: '#FEF3C7', color: '#92400E' }}>
                    {selectedTicket.urgencyLevel}
                  </span>
                </div>
                <h3 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.25rem', color: 'var(--color-primary-navy)', margin: '0.25rem 0' }}>
                  {selectedTicket.subject}
                </h3>
                <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)' }}>
                  {selectedTicket.address} • {selectedTicket.ward}
                </div>
              </div>

              <button
                type="button"
                onClick={handleCloseDetail}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748B' }}
              >
                <X size={24} />
              </button>
            </div>

            {statusUpdateError && (
              <div style={{ marginBottom: '1rem' }}>
                <Alert type="danger" title="Status Transition Rejected">
                  {statusUpdateError}
                </Alert>
              </div>
            )}

            {statusUpdateSuccess && (
              <div style={{ marginBottom: '1rem' }}>
                <Alert type="success" title="Status Transition Successfully Committed">
                  Grievance record updated to <strong>{selectedTicket.currentStatus}</strong>. Change propagated to citizen audit tracking and field logs.
                </Alert>
              </div>
            )}

            {/* Complaint Detail Columns */}
            <div className="grid-2" style={{ gap: '1.5rem', marginBottom: '1.5rem' }}>
              {/* Left Column: Evidence Photo & Description */}
              <div>
                <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: '0.35rem' }}>
                  Citizen Photographic Evidence
                </div>
                <div style={{ border: '1px solid var(--color-border)', borderRadius: '2px', overflow: 'hidden', height: '220px', backgroundColor: '#F1F5F9', marginBottom: '1rem' }}>
                  {(selectedTicket.inspection?.beforePhotoUrl || selectedTicket.photoUrl || getReport(selectedTicket.ticketNumber)?.photoUrl) ? (
                    <img
                      src={selectedTicket.inspection?.beforePhotoUrl || selectedTicket.photoUrl || getReport(selectedTicket.ticketNumber)?.photoUrl}
                      alt="Civic defect evidence"
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  ) : (
                    <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#64748B', fontSize: '0.8125rem' }}>
                      No citizen photograph attached
                    </div>
                  )}
                </div>
                {selectedTicket.inspection?.afterPhotoUrl && (
                  <div style={{ marginBottom: '1rem' }}>
                    <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', fontWeight: 700, color: 'var(--color-success-green)', marginBottom: '0.35rem' }}>
                      Post-Repair Verification Photo
                    </div>
                    <div style={{ border: '1px solid var(--color-success-border)', borderRadius: '2px', overflow: 'hidden', height: '160px', backgroundColor: '#F1F5F9' }}>
                      <img
                        src={selectedTicket.inspection.afterPhotoUrl}
                        alt="Post-repair evidence"
                        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                      />
                    </div>
                  </div>
                )}

                <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: '0.35rem' }}>
                  Grievance Description & Impact
                </div>
                <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', lineHeight: 1.6, backgroundColor: '#F8FAFC', padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: '2px', margin: 0 }}>
                  {selectedTicket.description || 'Deep surface crater creating a direct hazard for vehicular and pedestrian traffic. Immediate road patch required.'}
                </p>
              </div>

              {/* Right Column: Metadata & Assignment Info */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div style={{ backgroundColor: '#F8FAFC', border: '1px solid var(--color-border)', padding: '1rem', borderRadius: '2px' }}>
                  <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', fontWeight: 700, color: 'var(--color-gov-blue)', marginBottom: '0.5rem' }}>
                    Reporter Information (Anonymity Compliant)
                  </div>
                  <div style={{ fontSize: '0.8125rem', lineHeight: 1.6 }}>
                    <div><strong>Citizen:</strong> {selectedTicket.citizenName || 'Registered Ward Resident'}</div>
                    <div><strong>Contact:</strong> {selectedTicket.citizenContact || 'Verified Citizen Account'}</div>
                    <div><strong>Submission Date:</strong> {selectedTicket.submissionDate}</div>
                    <div><strong>Statutory SLA Deadline:</strong> {selectedTicket.expectedResolutionDate}</div>
                  </div>
                </div>

                <div style={{ backgroundColor: '#F8FAFC', border: '1px solid var(--color-border)', padding: '1rem', borderRadius: '2px' }}>
                  <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', fontWeight: 700, color: 'var(--color-gov-blue)', marginBottom: '0.5rem' }}>
                    Current Assignment & Responsible Nodal Desk
                  </div>
                  <div style={{ fontSize: '0.8125rem', lineHeight: 1.6 }}>
                    <div><strong>Department:</strong> {selectedTicket.assignedAuthority?.department || 'Unassigned'}</div>
                    <div><strong>Assigned Officer:</strong> {selectedTicket.assignedAuthority?.name || 'Awaiting Allocation'}</div>
                    <div><strong>Contact:</strong> {selectedTicket.assignedAuthority?.contact || 'N/A'}</div>
                  </div>
                </div>

                {/* Authority Lifecycle Status Transition Form */}
                {(() => {
                  const allowedTargets = getAuthorityDirectTransitions(selectedTicket.currentStatus);
                  const canAssignFromStatus = [
                    'Reported',
                    'Verified',
                    'Under Review',
                    'Escalated',
                    'Reopened - Under Investigation',
                    'Assigned'
                  ].includes(selectedTicket.currentStatus);
                  const activeNextStatus = allowedTargets.includes(newStatus)
                    ? newStatus
                    : (allowedTargets[0] || '');

                  return (
                    <div style={{ border: '2px solid var(--color-gold)', padding: '1rem', borderRadius: '2px', backgroundColor: '#FFFDF9' }}>
                      <div style={{ fontSize: '0.8125rem', fontWeight: 700, color: 'var(--color-primary-navy)', marginBottom: '0.5rem' }}>
                        Execute Authorized Status Transition
                      </div>
                      {allowedTargets.length > 0 ? (
                        <form onSubmit={handleStatusTransitionSubmit}>
                          <div style={{ marginBottom: '0.5rem' }}>
                            <label className="form-label" style={{ fontSize: '0.75rem' }}>Transition Status To:</label>
                            <select
                              className="form-control"
                              value={activeNextStatus}
                              onChange={(e) => setNewStatus(e.target.value)}
                              style={{ fontSize: '0.8125rem' }}
                            >
                              {allowedTargets.map((statusOpt) => (
                                <option key={statusOpt} value={statusOpt}>
                                  {statusOpt}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div style={{ marginBottom: '0.75rem' }}>
                            <label className="form-label" style={{ fontSize: '0.75rem' }}>Officer Administrative Remarks:</label>
                            <input
                              type="text"
                              className="form-control"
                              placeholder="e.g. Escalated for zonal review / Administrative directive"
                              value={statusRemarks}
                              onChange={(e) => setStatusRemarks(e.target.value)}
                              style={{ fontSize: '0.8125rem' }}
                              required
                            />
                          </div>

                          <Button variant="primary" size="sm" fullWidth type="submit" icon={Send} disabled={statusUpdateBusy || !activeNextStatus}>
                            {statusUpdateBusy ? 'Committing Status...' : 'Commit Status Transition to Audit History'}
                          </Button>
                        </form>
                      ) : (
                        <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
                          {selectedTicket.currentStatus === 'Reopened - Under Investigation'
                            ? 'Reopened complaints require officer reassignment before field execution can resume.'
                            : selectedTicket.currentStatus === 'Resolved'
                              ? 'Ticket is Resolved and awaiting citizen confirmation or dispute.'
                              : selectedTicket.currentStatus === 'Citizen-Confirmed'
                                ? 'Ticket is closed (Citizen-Confirmed).'
                                : 'No direct authority status transition is permitted from this status.'}
                        </div>
                      )}

                      {canAssignFromStatus && (
                        <div style={{ marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-border-light)' }}>
                          <Button
                            variant="gold"
                            size="sm"
                            fullWidth
                            icon={ArrowRight}
                            onClick={() => navigate(`/authority/assignments?ticket=${selectedTicket.ticketNumber}`)}
                          >
                            {selectedTicket.currentStatus === 'Assigned'
                              ? 'Reassign Officer in Assignment Console'
                              : 'Assign Officer & Department'}
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>

            {/* Complete Status History Audit Trail */}
            <div>
              <div style={{ fontSize: '0.875rem', fontWeight: 700, color: 'var(--color-primary-navy)', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.35rem', marginBottom: '0.75rem' }}>
                Complete Statutory Lifecycle Audit Trail
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {selectedTicket.timeline?.map((step, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: 'flex',
                      gap: '0.75rem',
                      fontSize: '0.8125rem',
                      padding: '0.5rem 0.75rem',
                      backgroundColor: '#F8FAFC',
                      borderLeft: '3px solid var(--color-gov-blue)',
                      borderRadius: '2px'
                    }}
                  >
                    <div style={{ minWidth: '90px', fontWeight: 700, color: 'var(--color-gov-blue)' }}>
                      {step.stage}
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 600, color: 'var(--color-primary-navy)' }}>
                        {step.title}
                      </div>
                      <div style={{ color: 'var(--color-text-secondary)', marginTop: '2px' }}>
                        {step.description}
                      </div>
                      <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                        Timestamp: {step.date} • Officer: {step.officer}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ marginTop: '1.5rem', textAlign: 'right' }}>
              <Button variant="secondary" onClick={handleCloseDetail}>
                Close Modal
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AuthorityGrievancesPage;
