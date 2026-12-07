import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MapContainer, TileLayer, GeoJSON, useMap } from 'react-leaflet';
import { useReports } from '../../hooks/useReports';
import { useAuth } from '../../hooks/useAuth';
import Card from '../../components/common/Card';
import Button from '../../components/common/Button';
import {
  Map as MapIcon,
  Search,
  Edit2,
  X,
  CheckCircle2,
  AlertTriangle,
  MapPin,
  ShieldCheck
} from 'lucide-react';

const getNamedValue = (val) => (val && typeof val === 'object' ? val.name || val.label || '' : val || '');
const getAcLabel = (ac) => (ac && typeof ac === 'object' ? ac.label || ac.name || '' : ac || '');

const FitGeoJsonBounds = ({ geojson }) => {
  const map = useMap();
  useEffect(() => {
    if (!geojson) return;
    try {
      const layer = L.geoJSON(geojson);
      const bounds = layer.getBounds();
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [24, 24] });
      }
    } catch {
      // Ignore invalid geometry bounds
    }
  }, [geojson, map]);
  return null;
};

const AdminWardsPage = () => {
  const { wardsList, updateWardOperational, fetchWardById, usersList, isLoading, refreshData } = useReports();
  const { user: currentAdmin } = useAuth();
  const didRetryEmptyRef = useRef(false);

  useEffect(() => {
    if (!isLoading && (!wardsList || wardsList.length === 0) && !didRetryEmptyRef.current) {
      didRetryEmptyRef.current = true;
      refreshData?.();
    }
  }, [isLoading, wardsList, refreshData]);

  const [searchTerm, setSearchTerm] = useState('');
  const [corpFilter, setCorpFilter] = useState('All');
  const [divisionFilter, setDivisionFilter] = useState('All');
  const [subdivisionFilter, setSubdivisionFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 25;

  const [selectedWard, setSelectedWard] = useState(null);
  const [selectedWardDetail, setSelectedWardDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [formData, setFormData] = useState({
    assignedAuthority: '',
    fieldOfficersText: '',
    status: 'Active'
  });

  const authorities = useMemo(
    () => (usersList || []).filter((u) => u.role === 'authority' && u.status !== 'Suspended'),
    [usersList]
  );

  const corporations = useMemo(() => {
    const map = new Map();
    (wardsList || []).forEach((w) => {
      if (w.corporationId && w.corporationName) {
        map.set(String(w.corporationId), {
          id: String(w.corporationId),
          name: w.corporationName,
          nameKn: w.corporationNameKn || ''
        });
      }
    });
    return Array.from(map.values()).sort((a, b) => Number(a.id) - Number(b.id));
  }, [wardsList]);

  const divisions = useMemo(() => {
    const set = new Set();
    (wardsList || []).forEach((w) => {
      if (corpFilter !== 'All' && String(w.corporationId) !== corpFilter) return;
      const divName = getNamedValue(w.division);
      if (divName) set.add(divName);
    });
    return Array.from(set).sort();
  }, [wardsList, corpFilter]);

  const subdivisions = useMemo(() => {
    const set = new Set();
    (wardsList || []).forEach((w) => {
      if (corpFilter !== 'All' && String(w.corporationId) !== corpFilter) return;
      if (divisionFilter !== 'All' && getNamedValue(w.division) !== divisionFilter) return;
      const subName = getNamedValue(w.subdivision);
      if (subName) set.add(subName);
    });
    return Array.from(set).sort();
  }, [wardsList, corpFilter, divisionFilter]);

  const filteredWards = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return (wardsList || []).filter((w) => {
      const divName = getNamedValue(w.division);
      const subName = getNamedValue(w.subdivision);
      const acLabel = getAcLabel(w.assemblyConstituency);
      if (corpFilter !== 'All' && String(w.corporationId) !== corpFilter) return false;
      if (divisionFilter !== 'All' && divName !== divisionFilter) return false;
      if (subdivisionFilter !== 'All' && subName !== subdivisionFilter) return false;
      if (statusFilter !== 'All' && (w.status || 'Active') !== statusFilter) return false;
      if (!q) return true;
      return (
        String(w.wardUid || '').toLowerCase().includes(q) ||
        String(w.wardNo ?? '').includes(q) ||
        String(w.wardNumber || '').toLowerCase().includes(q) ||
        String(w.wardName || '').toLowerCase().includes(q) ||
        String(w.wardNameKn || '').toLowerCase().includes(q) ||
        String(w.corporationName || '').toLowerCase().includes(q) ||
        divName.toLowerCase().includes(q) ||
        subName.toLowerCase().includes(q) ||
        acLabel.toLowerCase().includes(q) ||
        String(w.assignedAuthority || '').toLowerCase().includes(q)
      );
    });
  }, [wardsList, searchTerm, corpFilter, divisionFilter, subdivisionFilter, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredWards.length / pageSize));
  const pagedWards = useMemo(() => {
    const safePage = Math.min(currentPage, totalPages);
    const start = (safePage - 1) * pageSize;
    return filteredWards.slice(start, start + pageSize);
  }, [filteredWards, currentPage, totalPages]);

  const totalPopulation = useMemo(
    () => filteredWards.reduce((sum, w) => sum + (Number(w.population?.total) || 0), 0),
    [filteredWards]
  );

  const activeCount = useMemo(
    () => filteredWards.filter((w) => (w.status || 'Active') === 'Active').length,
    [filteredWards]
  );

  const lastImportMeta = useMemo(() => {
    const first = (wardsList || []).find((w) => w.sourceVersion || w.importedAt);
    if (!first) return null;
    return {
      sourceDataset: first.sourceDataset || 'GBA Final Ward Boundaries',
      sourceVersion: first.sourceVersion || 'December 2025',
      importedAt: first.importedAt ? new Date(first.importedAt).toLocaleDateString('en-IN') : 'Synced'
    };
  }, [wardsList]);

  const geoJsonFeatureRef = useRef(null);

  const handleOpenWardModal = async (ward) => {
    setSelectedWard(ward);
    setSelectedWardDetail(null);
    setFormData({
      assignedAuthority: ward.assignedAuthority || '',
      fieldOfficersText: Array.isArray(ward.fieldOfficers) ? ward.fieldOfficers.join(', ') : '',
      status: ward.status || 'Active'
    });
    setIsModalOpen(true);

    if (ward.wardUid) {
      setLoadingDetail(true);
      const detail = await fetchWardById(ward.wardUid);
      setSelectedWardDetail(detail);
      setLoadingDetail(false);
    }
  };

  const handleFormSubmit = async (e) => {
    e.preventDefault();
    if (!selectedWard) return;

    const fieldOfficers = formData.fieldOfficersText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    setIsSubmitting(true);
    const identifier = selectedWard.wardUid || selectedWard.wardNumber;
    const res = await updateWardOperational(identifier, {
      assignedAuthority: formData.assignedAuthority,
      fieldOfficers,
      status: formData.status
    });
    setIsSubmitting(false);

    if (!res?.success) {
      setFeedback({ type: 'error', text: res?.error || 'Unable to update ward operational settings.' });
      return;
    }

    setFeedback({
      type: 'success',
      text: `Operational assignments updated for ${selectedWard.wardUid || selectedWard.wardNumber} (${selectedWard.wardName}) by ${currentAdmin?.name || 'Administrator'}.`
    });
    setIsModalOpen(false);
    setTimeout(() => setFeedback(null), 4000);
  };

  const wardGeoJson = useMemo(() => {
    const geom = selectedWardDetail?.geometry;
    if (!geom || !geom.type || !geom.coordinates) return null;
    return {
      type: 'Feature',
      properties: {
        wardUid: selectedWardDetail.wardUid,
        wardName: selectedWardDetail.wardName
      },
      geometry: geom
    };
  }, [selectedWardDetail]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--color-accent-gold-dark)' }}>
            Greater Bengaluru Authority (GBA) • Authoritative Ward Registry
          </div>
          <h1 style={{ fontSize: '1.5rem', fontFamily: 'var(--font-serif)', color: 'var(--color-primary-navy)', margin: '0.2rem 0' }}>
            GBA 369-Ward Jurisdiction Directory
          </h1>
          <p style={{ margin: 0, fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
            Official boundaries, corporations, divisions, and 2011 Census demographics are read-only and managed via verified KML import. Administrators manage operational authority &amp; officer assignments only.
          </p>
        </div>
        {lastImportMeta && (
          <div
            style={{
              backgroundColor: '#F8FAFC',
              border: '1px solid var(--color-border)',
              padding: '0.5rem 0.75rem',
              borderRadius: '2px',
              fontSize: '0.75rem',
              color: 'var(--color-text-secondary)'
            }}
          >
            <div style={{ fontWeight: 700, color: 'var(--color-primary-navy)', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <ShieldCheck size={14} color="#16A34A" />
              Source: {lastImportMeta.sourceVersion}
            </div>
            <div>Last Import: {lastImportMeta.importedAt}</div>
          </div>
        )}
      </div>

      {/* Summary Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem' }}>
        <Card>
          <Card.Body style={{ padding: '0.875rem 1rem' }}>
            <div style={{ fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: 700, color: 'var(--color-text-muted)' }}>
              Matching GBA Wards
            </div>
            <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--color-primary-navy)' }}>
              {filteredWards.length}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
              of {(wardsList || []).length} total imported
            </div>
          </Card.Body>
        </Card>
        <Card>
          <Card.Body style={{ padding: '0.875rem 1rem' }}>
            <div style={{ fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: 700, color: 'var(--color-text-muted)' }}>
              City Corporations
            </div>
            <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--color-primary-navy)' }}>
              {corporations.length}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
              Central • North • East • South • West
            </div>
          </Card.Body>
        </Card>
        <Card>
          <Card.Body style={{ padding: '0.875rem 1rem' }}>
            <div style={{ fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: 700, color: 'var(--color-text-muted)' }}>
              Population (2011 Census)
            </div>
            <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--color-primary-navy)' }}>
              {totalPopulation.toLocaleString('en-IN')}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
              Across matching wards
            </div>
          </Card.Body>
        </Card>
        <Card>
          <Card.Body style={{ padding: '0.875rem 1rem' }}>
            <div style={{ fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: 700, color: 'var(--color-text-muted)' }}>
              Operational Status
            </div>
            <div style={{ fontSize: '1.5rem', fontWeight: 800, color: '#16A34A' }}>
              {activeCount} Active
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
              {filteredWards.length - activeCount} revision / decommissioned
            </div>
          </Card.Body>
        </Card>
      </div>

      {/* Feedback */}
      {feedback && (
        <div
          style={{
            padding: '0.75rem 1rem',
            backgroundColor: feedback.type === 'error' ? '#FEF2F2' : '#DCFCE7',
            border: `1px solid ${feedback.type === 'error' ? '#FECACA' : '#BBF7D0'}`,
            borderRadius: '2px',
            color: feedback.type === 'error' ? '#991B1B' : '#166534',
            fontSize: '0.875rem',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem'
          }}
        >
          {feedback.type === 'error' ? <AlertTriangle size={16} /> : <CheckCircle2 size={16} />}
          {feedback.text}
        </div>
      )}

      {/* Filter Bar */}
      <Card>
        <Card.Body style={{ padding: '0.75rem 1rem', display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr 0.8fr', gap: '0.65rem', alignItems: 'center' }}>
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--color-text-muted)' }} />
            <input
              type="text"
              className="form-control"
              placeholder="Search ward no., UID, English/Kannada name, constituency..."
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setCurrentPage(1);
              }}
              style={{ paddingLeft: '2.1rem', height: '36px', fontSize: '0.85rem' }}
            />
          </div>

          <select
            className="form-control"
            style={{ height: '36px', fontSize: '0.8125rem' }}
            value={corpFilter}
            onChange={(e) => {
              setCorpFilter(e.target.value);
              setDivisionFilter('All');
              setSubdivisionFilter('All');
              setCurrentPage(1);
            }}
          >
            <option value="All">All 5 Corporations</option>
            {corporations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <select
            className="form-control"
            style={{ height: '36px', fontSize: '0.8125rem' }}
            value={divisionFilter}
            onChange={(e) => {
              setDivisionFilter(e.target.value);
              setSubdivisionFilter('All');
              setCurrentPage(1);
            }}
          >
            <option value="All">All Divisions ({divisions.length})</option>
            {divisions.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>

          <select
            className="form-control"
            style={{ height: '36px', fontSize: '0.8125rem' }}
            value={subdivisionFilter}
            onChange={(e) => {
              setSubdivisionFilter(e.target.value);
              setCurrentPage(1);
            }}
          >
            <option value="All">All Subdivisions ({subdivisions.length})</option>
            {subdivisions.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>

          <select
            className="form-control"
            style={{ height: '36px', fontSize: '0.8125rem' }}
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setCurrentPage(1);
            }}
          >
            <option value="All">All Statuses</option>
            <option value="Active">Active</option>
            <option value="Under Revision">Under Revision</option>
            <option value="Decommissioned">Decommissioned</option>
          </select>
        </Card.Body>
      </Card>

      {/* Wards Table */}
      <Card>
        <Card.Header style={{ backgroundColor: '#F8FAFC', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ margin: 0, fontSize: '1rem', fontFamily: 'var(--font-serif)', color: 'var(--color-primary-navy)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <MapIcon size={16} color="var(--color-gov-blue)" />
            GBA Ward Jurisdiction &amp; Operational Registry ({filteredWards.length})
          </h2>
          <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
            Page {Math.min(currentPage, totalPages)} of {totalPages}
          </span>
        </Card.Header>
        <Card.Body style={{ padding: 0 }}>
          <div style={{ overflowX: 'auto' }}>
            <table className="gov-table" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th style={{ width: '120px' }}>Ward ID</th>
                  <th>Ward Name (EN / KN)</th>
                  <th>Corporation</th>
                  <th>Division / Subdivision</th>
                  <th style={{ width: '110px', textAlign: 'right' }}>2011 Census</th>
                  <th>Operational Assignment</th>
                  <th style={{ width: '95px', textAlign: 'center' }}>Grievances</th>
                  <th style={{ width: '95px', textAlign: 'center' }}>Status</th>
                  <th style={{ width: '100px', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {pagedWards.length === 0 ? (
                  <tr>
                    <td colSpan={9} style={{ textAlign: 'center', padding: '2rem', color: 'var(--color-text-muted)' }}>
                      No GBA wards match the selected filters.
                    </td>
                  </tr>
                ) : (
                  pagedWards.map((w) => (
                    <tr key={w.wardUid || w.wardNumber}>
                      <td>
                        <div style={{ fontFamily: 'monospace', fontWeight: 700, color: 'var(--color-primary-navy)', fontSize: '0.8125rem' }}>
                          {w.wardUid || w.wardNumber}
                        </div>
                        <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>
                          Ward #{w.wardNo ?? w.wardNumber}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontWeight: 700, color: 'var(--color-primary-navy)' }}>{w.wardName}</div>
                        {w.wardNameKn && (
                          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>{w.wardNameKn}</div>
                        )}
                        {getAcLabel(w.assemblyConstituency) && (
                          <div style={{ fontSize: '0.6875rem', color: 'var(--color-text-muted)' }}>
                            AC: {getAcLabel(w.assemblyConstituency)}
                          </div>
                        )}
                      </td>
                      <td>
                        <div style={{ fontSize: '0.8125rem', fontWeight: 600 }}>{w.corporationName || '—'}</div>
                        {w.corporationNameKn && (
                          <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>{w.corporationNameKn}</div>
                        )}
                      </td>
                      <td>
                        <div style={{ fontSize: '0.8125rem' }}>{getNamedValue(w.division) || '—'}</div>
                        <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>{getNamedValue(w.subdivision) || '—'}</div>
                      </td>
                      <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                        <div style={{ fontWeight: 600 }}>
                          {w.population?.total != null ? Number(w.population.total).toLocaleString('en-IN') : '—'}
                        </div>
                        <div style={{ fontSize: '0.65rem', color: 'var(--color-text-muted)' }}>2011 Census</div>
                      </td>
                      <td>
                        <div style={{ fontSize: '0.8125rem', fontWeight: 600 }}>{w.assignedAuthority || 'Unassigned'}</div>
                        <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>
                          {(w.fieldOfficers || []).length > 0 ? w.fieldOfficers.join(', ') : 'No field officers mapped'}
                        </div>
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <div style={{ fontWeight: 700 }}>{w.totalGrievances || 0}</div>
                        <div style={{ fontSize: '0.7rem', color: (w.resolutionRate || 0) >= 75 ? '#16A34A' : '#D97706' }}>
                          {w.resolutionRate ?? 100}% res.
                        </div>
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <span
                          style={{
                            fontSize: '0.6875rem',
                            fontWeight: 700,
                            padding: '2px 6px',
                            borderRadius: '2px',
                            backgroundColor: (w.status || 'Active') === 'Active' ? '#DCFCE7' : '#F1F5F9',
                            color: (w.status || 'Active') === 'Active' ? '#166534' : '#64748B'
                          }}
                        >
                          {w.status || 'Active'}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <button
                          type="button"
                          onClick={() => handleOpenWardModal(w)}
                          style={{
                            background: '#F8FAFC',
                            border: '1px solid var(--color-border)',
                            padding: '4px 8px',
                            borderRadius: '2px',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            fontSize: '0.75rem',
                            fontWeight: 600,
                            color: 'var(--color-gov-blue)'
                          }}
                          title="Inspect Boundary & Edit Operational Assignment"
                        >
                          <Edit2 size={12} />
                          Manage
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.75rem 1rem', borderTop: '1px solid var(--color-border)', backgroundColor: '#F8FAFC' }}>
              <Button
                variant="secondary"
                size="sm"
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <span style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)' }}>
                Showing {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, filteredWards.length)} of {filteredWards.length}
              </span>
              <Button
                variant="secondary"
                size="sm"
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
              </Button>
            </div>
          )}
        </Card.Body>
      </Card>

      {/* Ward Detail + GeoJSON Map + Operational Assignment Modal */}
      {isModalOpen && selectedWard && (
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
              maxWidth: '760px',
              maxHeight: '92vh',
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
              <div>
                <h3 style={{ margin: 0, fontSize: '1rem', fontFamily: 'var(--font-serif)' }}>
                  {selectedWard.wardUid || selectedWard.wardNumber} — {selectedWard.wardName}
                </h3>
                <div style={{ fontSize: '0.75rem', opacity: 0.85 }}>
                  {selectedWard.corporationName || 'Legacy Ward'} • {getNamedValue(selectedWard.division) || '—'} • {getNamedValue(selectedWard.subdivision) || '—'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                style={{ background: 'none', border: 'none', color: '#FFFFFF', cursor: 'pointer' }}
              >
                <X size={20} />
              </button>
            </div>

            <div style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {/* Official Read-Only Metadata */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.75rem', backgroundColor: '#F8FAFC', padding: '0.875rem', border: '1px solid var(--color-border)', borderRadius: '2px', fontSize: '0.8125rem' }}>
                <div>
                  <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Kannada Name</div>
                  <div style={{ fontWeight: 600 }}>{selectedWard.wardNameKn || '—'}</div>
                </div>
                <div>
                  <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Assembly Constituency</div>
                  <div style={{ fontWeight: 600 }}>{getAcLabel(selectedWard.assemblyConstituency) || '—'}</div>
                </div>
                <div>
                  <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Population (2011 Census)</div>
                  <div style={{ fontWeight: 600 }}>
                    {selectedWard.population?.total != null ? Number(selectedWard.population.total).toLocaleString('en-IN') : '—'}
                    {selectedWard.population?.male != null && selectedWard.population?.female != null
                      ? ` (M: ${Number(selectedWard.population.male).toLocaleString('en-IN')}, F: ${Number(selectedWard.population.female).toLocaleString('en-IN')})`
                      : ''}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Source Dataset</div>
                  <div style={{ fontWeight: 600 }}>{selectedWard.sourceDataset || 'GBA KML'}</div>
                </div>
                <div>
                  <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Source Version</div>
                  <div style={{ fontWeight: 600 }}>{selectedWard.sourceVersion || 'Dec 2025'}</div>
                </div>
                <div>
                  <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>Last Imported</div>
                  <div style={{ fontWeight: 600 }}>
                    {selectedWard.importedAt ? new Date(selectedWard.importedAt).toLocaleDateString('en-IN') : '—'}
                  </div>
                </div>
              </div>

              {/* Ward Boundary Map */}
              <div>
                <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--color-primary-navy)', marginBottom: '0.4rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <MapPin size={14} /> Official GeoJSON Ward Boundary
                </div>
                <div style={{ height: '240px', width: '100%', border: '1px solid var(--color-border)', borderRadius: '2px', overflow: 'hidden', backgroundColor: '#F1F5F9', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {loadingDetail ? (
                    <span style={{ fontSize: '0.8125rem', color: 'var(--color-text-muted)' }}>Loading ward boundary geometry...</span>
                  ) : wardGeoJson ? (
                    <MapContainer
                      center={[12.9716, 77.5946]}
                      zoom={13}
                      style={{ height: '100%', width: '100%' }}
                      scrollWheelZoom={false}
                    >
                      <TileLayer
                        attribution="&copy; OpenStreetMap contributors"
                        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                      />
                      <GeoJSON
                        ref={geoJsonFeatureRef}
                        key={selectedWard.wardUid}
                        data={wardGeoJson}
                        style={{ color: '#003366', weight: 2.5, fillColor: '#1D4ED8', fillOpacity: 0.22 }}
                      />
                      <FitGeoJsonBounds geojson={wardGeoJson} />
                    </MapContainer>
                  ) : (
                    <span style={{ fontSize: '0.8125rem', color: 'var(--color-text-muted)' }}>Boundary geometry not available.</span>
                  )}
                </div>
              </div>

              {/* Editable Operational Assignment Form */}
              <form onSubmit={handleFormSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', borderTop: '1px solid var(--color-border)', paddingTop: '0.875rem' }}>
                <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--color-primary-navy)' }}>
                  Operational Assignment (Editable)
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                  <div className="form-group">
                    <label className="form-label" htmlFor="ward-status">Operational Status</label>
                    <select
                      id="ward-status"
                      className="form-control"
                      value={formData.status}
                      onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                    >
                      <option value="Active">Active</option>
                      <option value="Under Revision">Under Revision</option>
                      <option value="Decommissioned">Decommissioned</option>
                    </select>
                  </div>

                  <div className="form-group">
                    <label className="form-label" htmlFor="ward-auth">Assigned Municipal Authority</label>
                    <select
                      id="ward-auth"
                      className="form-control"
                      value={formData.assignedAuthority}
                      onChange={(e) => setFormData({ ...formData, assignedAuthority: e.target.value })}
                    >
                      <option value="">Unassigned</option>
                      {authorities.map((a) => (
                        <option key={a.id || a._id} value={a.name}>
                          {a.name} ({a.department})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="ward-officers">Mapped Field Officers (comma separated)</label>
                  <input
                    id="ward-officers"
                    type="text"
                    className="form-control"
                    placeholder="e.g. Mr. V. Nair, Dr. S. K. Mukherjee"
                    value={formData.fieldOfficersText}
                    onChange={(e) => setFormData({ ...formData, fieldOfficersText: e.target.value })}
                  />
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.25rem' }}>
                  <Button variant="secondary" size="sm" type="button" onClick={() => setIsModalOpen(false)}>
                    Close
                  </Button>
                  <Button variant="primary" size="sm" type="submit" disabled={isSubmitting}>
                    {isSubmitting ? 'Saving...' : 'Save Operational Settings'}
                  </Button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminWardsPage;
