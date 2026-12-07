import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Breadcrumbs from '../../components/common/Breadcrumbs';
import Card from '../../components/common/Card';
import Button from '../../components/common/Button';
import { useTranslation } from 'react-i18next';
import Alert from '../../components/common/Alert';
import { VoiceInput } from '../../components/common/VoiceInput';
import { CategoryPicker } from '../../components/common/CategoryPicker';
import { useReports } from '../../hooks/useReports';
import { useAuth } from '../../hooks/useAuth';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Info,
  ShieldCheck,
  LayoutDashboard,
  Search,
  MapPin,
  Trash2
} from 'lucide-react';
import CoordinatePicker from '../../components/map/CoordinatePicker';
import {
  compressImageFileToDataUrl,
  readVideoFileToDataUrl,
  validateMediaItemForApi
} from '../../lib/imageUtils';
import { useCategories } from '../../hooks/useCategories';
import {
  queueReport,
  flushQueue,
  getAttentionQueuedReports,
  removeQueuedReport,
  updateQueuedReport,
  OFFLINE_QUEUE_EVENT
} from '../../utils/offlineQueue';
import DuplicateCandidatesNotice from '../../components/common/DuplicateCandidatesNotice';
import { findDuplicateCandidates } from '../../lib/phase4Api';
const REPORT_DRAFT_STORAGE_KEY = 'civicreflex_report_draft_v1';

const createDefaultFormData = (user) => ({
  category: 'roads',
  subcategory: 'Pothole Repair',
  title: '',
  description: '',
  landmark: '',
  severity: 'Medium',
  citizenName: user?.name || '',
  citizenPhone: user?.phone || '',
  latitude: '',
  longitude: ''
});

const readSavedReportDraft = () => {
  try {
    const raw = localStorage.getItem(REPORT_DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

export const ReportIssuePage = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { t } = useTranslation();
  const { submitReport, detectWardByGps, currentUser, isMockMode } = useReports();
  const { isAuthenticated } = useAuth();
  const { categories: liveCategories, loading: categoriesLoading, error: categoriesError, reload: reloadCategories } = useCategories();
  const [editingQueueId, setEditingQueueId] = useState(null);
  const [attentionReports, setAttentionReports] = useState(() => getAttentionQueuedReports());

  // Form State (initialized from saved draft so accidental navigation does not lose entries)
  const [formData, setFormData] = useState(() => {
    const saved = readSavedReportDraft();
    const defaults = createDefaultFormData(currentUser);
    if (saved?.formData && typeof saved.formData === 'object') {
      return {
        ...defaults,
        ...saved.formData,
        citizenName: saved.formData.citizenName || defaults.citizenName,
        citizenPhone: saved.formData.citizenPhone || defaults.citizenPhone
      };
    }
    return defaults;
  });

  const [wardDetection, setWardDetection] = useState({
    status: 'idle',
    ward: null,
    message: ''
  });
  const [wardConfirmed, setWardConfirmed] = useState(false);

  const [showMapPicker, setShowMapPicker] = useState(false);
  const [submittedTicket, setSubmittedTicket] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [mediaItems, setMediaItems] = useState(() => {
    const saved = readSavedReportDraft();
    if (Array.isArray(saved?.mediaItems)) return saved.mediaItems;
    if (typeof saved?.photoPreview === 'string' && saved.photoPreview) {
      return [{ id: 'draft-1', url: saved.photoPreview, type: 'image', name: 'Attached image' }];
    }
    return [];
  });
  const [mediaUrlInput, setMediaUrlInput] = useState('');
  const [isDraggingPhoto, setIsDraggingPhoto] = useState(false);
  const photoInputRef = useRef(null);
  const [draftKey, setDraftKey] = useState(() => `cr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const [offlineSaved, setOfflineSaved] = useState(false);

// Automatically persist draft across accidental navigation or page reloads
useEffect(() => {
  try {
    localStorage.setItem(
      REPORT_DRAFT_STORAGE_KEY,
      JSON.stringify({ formData, mediaItems })
    );
  } catch {
    // Ignore storage quota errors (e.g., large video clips)
    try {
      localStorage.setItem(
        REPORT_DRAFT_STORAGE_KEY,
        JSON.stringify({ formData })
      );
    } catch {
      // Ignore storage errors
    }
  }
}, [formData, mediaItems]);

// Send saved offline reports when the connection returns & track items needing review
useEffect(() => {
  const syncAttention = () => setAttentionReports(getAttentionQueuedReports());
  const sendQueued = () => {
    flushQueue(async (item) => submitReport(item)).finally(syncAttention);
  };
  syncAttention();
  sendQueued();
  window.addEventListener('online', sendQueued);
  window.addEventListener(OFFLINE_QUEUE_EVENT, syncAttention);
  return () => {
    window.removeEventListener('online', sendQueued);
    window.removeEventListener(OFFLINE_QUEUE_EVENT, syncAttention);
  };
}, [submitReport]);

// Load queued invalid report into form when ?editQueued=<queueId> is present
useEffect(() => {
  const targetId = searchParams.get('editQueued');
  if (!targetId) return;
  const match = getAttentionQueuedReports().find((item) => item.queueId === targetId);
  if (!match) return;
  const p = match.payload || {};
  setEditingQueueId(match.queueId);
  setFormData((prev) => ({
    ...prev,
    category: p.category || prev.category,
    subcategory: p.subcategory || prev.subcategory,
    title: p.title || '',
    description: p.description || '',
    landmark: p.landmark || '',
    severity: p.severity || 'Medium',
    citizenName: p.citizenName || prev.citizenName,
    citizenPhone: p.citizenPhone || prev.citizenPhone,
    latitude: p.latitude ?? '',
    longitude: p.longitude ?? ''
  }));
  if (Array.isArray(p.media)) {
    setMediaItems(p.media.map((m, idx) => ({ ...m, id: m.id || `queued-${idx}` })));
  }
  if (match.idempotencyKey) {
    setDraftKey(match.idempotencyKey);
  }
  setSubmitError(match.lastError || 'Please review and fix this saved report before resubmitting.');
}, [searchParams]);
  const subcategories = {
    roads: ['Pothole Repair', 'Damaged Footpath Slab', 'Road Resurfacing Needed', 'Missing Manhole Cover'],
    sanitation: ['Garbage Dump Clearance', 'Secondary Bin Overflow', 'Dead Animal Removal', 'Debris Dumping'],
    lighting: ['Streetlight Outage', 'Flickering Lamp', 'Damaged Electric Pole', 'Exposed High-Voltage Cable'],
    drainage: ['Storm Drain Blockage', 'Water Logging', 'Sewage Overflow', 'Broken Culvert'],
    accessibility: ['Missing Wheelchair Ramp', 'Broken Tactile Paving', 'High Curb Obstruction', 'Blocked Ramp Access'],
    public_safety: ['Dark Unlit Corridor', 'Missing Footpath Link', 'Unsafe Blind Corner', 'Vegetation Obstruction']
  };

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: value,
      ...(name === 'category' ? { subcategory: subcategories[value]?.[0] || '' } : {})
    }));
  };

  const MAX_MEDIA_ITEMS = 6;

  const processMediaFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    const remainingSlots = MAX_MEDIA_ITEMS - mediaItems.length;
    if (remainingSlots <= 0) {
      setSubmitError(`You can attach up to ${MAX_MEDIA_ITEMS} photos/videos per report.`);
      return;
    }

    const toProcess = files.slice(0, remainingSlots);
    setSubmitError('');
    const added = [];
    const errors = [];

    for (const file of toProcess) {
      const mime = String(file.type || '');
      try {
        if (mime.startsWith('image/')) {
          const url = await compressImageFileToDataUrl(file);
          added.push({
            id: `media-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            url,
            type: 'image',
            name: file.name || 'Pasted image'
          });
        } else if (mime.startsWith('video/')) {
          const url = await readVideoFileToDataUrl(file);
          added.push({
            id: `media-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            url,
            type: 'video',
            name: file.name || 'Video clip'
          });
        } else {
          errors.push(`Unsupported file type: ${file.name || mime || 'unknown'}`);
        }
      } catch (err) {
        errors.push(err?.message || `Unable to process ${file.name || 'media file'}.`);
      }
    }

    if (added.length > 0) {
      setMediaItems((prev) => [...prev, ...added].slice(0, MAX_MEDIA_ITEMS));
    }
    if (files.length > remainingSlots) {
      errors.push(`Only ${MAX_MEDIA_ITEMS} total attachments are allowed.`);
    }
    if (errors.length > 0) {
      setSubmitError(errors[0]);
    }
  };

  const handlePhotoUpload = async (e) => {
    await processMediaFiles(e.target.files);
    if (photoInputRef.current) {
      photoInputRef.current.value = '';
    }
  };

  const handleRemoveMediaItem = (id) => {
    setMediaItems((prev) => prev.filter((item) => item.id !== id));
    setSubmitError('');
  };

  const handleClearAllMedia = () => {
    setMediaItems([]);
    setMediaUrlInput('');
    setSubmitError('');
    if (photoInputRef.current) {
      photoInputRef.current.value = '';
    }
  };

  const handleAddMediaUrl = () => {
    const trimmed = mediaUrlInput.trim();
    if (!trimmed) return;
    if (mediaItems.length >= MAX_MEDIA_ITEMS) {
      setSubmitError(`You can attach up to ${MAX_MEDIA_ITEMS} photos/videos per report.`);
      return;
    }
    const isVideoUrl = /\.(mp4|webm|mov|m4v|ogg)(\?.*)?$/i.test(trimmed);
    const candidate = {
      id: `media-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      url: trimmed,
      type: isVideoUrl ? 'video' : 'image',
      name: isVideoUrl ? 'External video URL' : 'External image URL'
    };
    try {
      validateMediaItemForApi(candidate);
      setSubmitError('');
      setMediaItems((prev) => [...prev, candidate]);
      setMediaUrlInput('');
    } catch (err) {
      setSubmitError(err?.message || 'Please enter a valid http(s) media URL.');
    }
  };

  const handlePhotoPaste = async (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const mediaFiles = items
      .filter((item) => item.type && (item.type.startsWith('image/') || item.type.startsWith('video/')))
      .map((item) => item.getAsFile())
      .filter(Boolean);

    if (mediaFiles.length > 0) {
      e.preventDefault();
      await processMediaFiles(mediaFiles);
      return;
    }

    const pastedFiles = Array.from(e.clipboardData?.files || []).filter(
      (f) => f.type?.startsWith('image/') || f.type?.startsWith('video/')
    );
    if (pastedFiles.length > 0) {
      e.preventDefault();
      await processMediaFiles(pastedFiles);
    }
  };

  const handlePhotoDrop = async (e) => {
    e.preventDefault();
    setIsDraggingPhoto(false);
    await processMediaFiles(e.dataTransfer?.files);
  };

  useEffect(() => {
    const lat = Number(formData.latitude);
    const lng = Number(formData.longitude);
    const hasCoords =
      formData.latitude !== '' &&
      formData.longitude !== '' &&
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180;

    if (!hasCoords) {
      setWardDetection({ status: 'idle', ward: null, message: '' });
      setWardConfirmed(false);
      return;
    }

    let cancelled = false;
    setWardDetection((prev) => ({ ...prev, status: 'loading' }));
    const timer = setTimeout(async () => {
      const res = await detectWardByGps(lat, lng);
      if (cancelled) return;
      if (res?.wardAssignmentStatus === 'assigned' && res?.wardUid) {
        setWardDetection({ status: 'assigned', ward: res, message: '' });
        setWardConfirmed(true);
      } else if (res?.wardAssignmentStatus === 'ambiguous') {
        setWardDetection({
          status: 'ambiguous',
          ward: null,
          message: res?.message || 'Coordinates lie on an ambiguous ward boundary; report will be routed as Unassigned.'
        });
        setWardConfirmed(false);
      } else {
        setWardDetection({
          status: 'unassigned',
          ward: null,
          message: res?.message || 'Coordinates fall outside Greater Bengaluru Authority (GBA) boundaries; report will be logged as Unassigned.'
        });
        setWardConfirmed(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [formData.latitude, formData.longitude, detectWardByGps]);

  const [duplicateCheck, setDuplicateCheck] = useState({
    loading: false,
    error: false,
    enabled: true,
    candidates: []
  });

  useEffect(() => {
    const lat = Number(formData.latitude);
    const lng = Number(formData.longitude);
    const hasCoords =
      isAuthenticated &&
      formData.latitude !== '' &&
      formData.longitude !== '' &&
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      Boolean(formData.category);

    if (!hasCoords) {
      setDuplicateCheck({ loading: false, error: false, enabled: true, candidates: [] });
      return undefined;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setDuplicateCheck((prev) => ({ ...prev, loading: true, error: false }));
      try {
        const res = await findDuplicateCandidates({
          longitude: lng,
          latitude: lat,
          category: formData.category
        });
        if (!cancelled) {
          setDuplicateCheck({
            loading: false,
            error: false,
            enabled: res?.enabled !== false,
            candidates: Array.isArray(res?.candidates) ? res.candidates : []
          });
        }
      } catch {
        if (!cancelled) {
          setDuplicateCheck({
            loading: false,
            error: true,
            enabled: true,
            candidates: []
          });
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [formData.latitude, formData.longitude, formData.category, isAuthenticated]);

  const handleUseBrowserGps = () => {
    if (!navigator?.geolocation) {
      setSubmitError('Geolocation is not supported in this browser.');
      return;
    }
    setSubmitError('');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setFormData((prev) => ({
          ...prev,
          latitude: String(Number(pos.coords.latitude.toFixed(6))),
          longitude: String(Number(pos.coords.longitude.toFixed(6)))
        }));
      },
      () => {
        setSubmitError('Unable to access browser GPS. You can click the map picker or enter coordinates manually.');
      }
    );
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    const hasCoords =
      formData.latitude !== '' &&
      formData.longitude !== '' &&
      Number.isFinite(Number(formData.latitude)) &&
      Number.isFinite(Number(formData.longitude));

    const validatedMedia = mediaItems
      .map((item) => validateMediaItemForApi(item))
      .filter(Boolean);
    const firstImage = validatedMedia.find((m) => m.type === 'image');
    const payload = {
      category: formData.category,
      subcategory: formData.subcategory,
      title: formData.title,
      description: formData.description,
      landmark: formData.landmark,
      severity: formData.severity,
      citizenName: formData.citizenName,
      citizenPhone: formData.citizenPhone,
      photoUrl: firstImage?.url || null,
      media: validatedMedia,
      idempotencyKey: draftKey,
      ...(hasCoords
        ? {
            latitude: Number(formData.latitude),
            longitude: Number(formData.longitude)
          }
        : {})
    };

    // Offline: save on this device and send when connection returns
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      queueReport(payload);
      setOfflineSaved(true);
      try {
        localStorage.removeItem(REPORT_DRAFT_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
      setFormData(createDefaultFormData(currentUser));
      setMediaItems([]);
      setMediaUrlInput('');
      if (photoInputRef.current) photoInputRef.current.value = '';
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    setIsSubmitting(true);
    setSubmitError('');

    try {
      const result = await submitReport(payload);
      if (editingQueueId) {
        removeQueuedReport(editingQueueId);
        setEditingQueueId(null);
        searchParams.delete('editQueued');
        setSearchParams(searchParams, { replace: true });
      }
      setSubmittedTicket(result.ticket);
      try {
        localStorage.removeItem(REPORT_DRAFT_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
      setFormData(createDefaultFormData(currentUser));
      setMediaItems([]);
      setMediaUrlInput('');
      if (photoInputRef.current) photoInputRef.current.value = '';
      setDraftKey(`cr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      setOfflineSaved(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      const isTransientNetwork =
        err?.status === 0 ||
        err?.status === 408 ||
        (typeof navigator !== 'undefined' && !navigator.onLine);
      if (isTransientNetwork) {
        if (editingQueueId) {
          updateQueuedReport(editingQueueId, payload);
        } else {
          queueReport(payload);
        }
        setOfflineSaved(true);
        setSubmitError('');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        setSubmitError(err?.message || 'Unable to submit grievance report.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div>
      <Breadcrumbs items={[{ label: t('nav.services'), to: '/services' }, { label: t('nav.report') }]} />

      <div className="portal-container" style={{ paddingTop: '2rem' }}>
        {offlineSaved && (
  <Alert type="info" title="Saved Offline">
    You are offline. Your report is saved on this device and will be sent automatically when you reconnect.
  </Alert>
)}
        {attentionReports.length > 0 && (
          <Alert type="warning" title={`${attentionReports.length} Saved Offline Report(s) Need Review`}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.35rem' }}>
              {attentionReports.map((item) => (
                <div
                  key={item.queueId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '0.5rem',
                    padding: '0.5rem 0.75rem',
                    background: '#FFFFFF',
                    border: '1px solid #F59E0B',
                    borderRadius: '4px'
                  }}
                >
                  <div>
                    <strong>{item.payload?.title || item.payload?.category || 'Saved Report'}</strong>
                    <div style={{ fontSize: '0.8rem', color: '#92400E' }}>
                      {item.lastError || 'Validation failed — please review and resubmit.'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => navigate(`/report?editQueued=${encodeURIComponent(item.queueId)}`)}
                    >
                      Load & Fix
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => removeQueuedReport(item.queueId)}
                    >
                      Discard
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </Alert>
        )}

        {!isMockMode && !isAuthenticated && (
          <Alert type="warning" title="Sign In Required to Submit Grievance">
            You are browsing as a guest. Please{' '}
            <button
              type="button"
              onClick={() => navigate('/login?redirect=/report')}
              style={{ background: 'none', border: 'none', color: 'var(--color-gov-blue)', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', padding: 0 }}
            >
              sign in
            </button>{' '}
            or{' '}
            <button
              type="button"
              onClick={() => navigate('/register')}
              style={{ background: 'none', border: 'none', color: 'var(--color-gov-blue)', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', padding: 0 }}
            >
              register a citizen account
            </button>{' '}
            before submitting a report.
          </Alert>
        )}

        {submitError && (
          <div style={{ marginTop: '1rem' }}>
            <Alert type="danger" title="Grievance Submission Failed">
              {submitError}
            </Alert>
          </div>
        )}

        {submittedTicket ? (
          /* Confirmation Success Card */
          <div
            style={{
              backgroundColor: '#FFFFFF',
              border: '2px solid var(--color-success-green)',
              padding: '2rem',
              borderRadius: '2px',
              textAlign: 'center',
              boxShadow: 'var(--shadow-card)',
              maxWidth: '720px',
              margin: '2rem auto'
            }}
          >
            <div
              style={{
                width: '64px',
                height: '64px',
                backgroundColor: 'var(--color-success-bg)',
                borderRadius: '50%',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--color-success-green)',
                marginBottom: '1rem'
              }}
            >
              <CheckCircle2 size={36} />
            </div>

            <h2 style={{ fontFamily: 'var(--font-serif)', color: 'var(--color-primary-navy)', marginBottom: '0.5rem' }}>
              Grievance Successfully Registered
            </h2>

            <div
              style={{
                backgroundColor: '#F1F5F9',
                border: '1px dashed var(--color-border-dark)',
                padding: '1.25rem',
                borderRadius: '2px',
                margin: '1rem 0'
              }}
            >
              <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Your Generated Official Ticket Number:
              </div>
              <div
                style={{
                  fontSize: '2rem',
                  fontWeight: 700,
                  color: 'var(--color-gov-blue)',
                  fontFamily: 'monospace',
                  letterSpacing: '0.05em',
                  marginTop: '0.25rem'
                }}
              >
                {submittedTicket.ticketNumber}
              </div>
              <div style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)', marginTop: '0.35rem' }}>
                Subject: <strong>{submittedTicket.subject}</strong> ({submittedTicket.category})
              </div>
            </div>

            <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)', lineHeight: 1.6, marginBottom: '1.75rem' }}>
              Your complaint has been queued in your <strong>Citizen Dashboard</strong> and forwarded to <strong>{submittedTicket.assignedAuthority.name}</strong> ({submittedTicket.assignedAuthority.department}). Statutory resolution target: <strong>{submittedTicket.expectedResolutionDate}</strong>.
            </p>

            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center', flexWrap: 'wrap' }}>
              <Button
                variant="primary"
                size="md"
                icon={Search}
                onClick={() => navigate(`/track?ticket=${submittedTicket.ticketNumber}`)}
              >
                Track Live Status
              </Button>

              <Button
                variant="gold"
                size="md"
                icon={LayoutDashboard}
                onClick={() => navigate('/dashboard')}
              >
                View in My Dashboard
              </Button>

              <Button
                variant="secondary"
                size="md"
                onClick={() => {
                  setSubmittedTicket(null);
                  setSubmitError('');
                  setPhotoPreview(null);
                  setFormData((prev) => ({ ...prev, title: '', description: '', landmark: '', latitude: '', longitude: '' }));
                }}
              >
                File Another Grievance
              </Button>
            </div>
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1.8fr) minmax(0, 1fr)',
              gap: '2rem'
            }}
            className="reporting-grid"
          >
            {/* Left: Grievance Filing Form */}
            <Card>
              <Card.Header variant="navy">
                <Card.Title icon={AlertCircle}>Citizen Grievance Lodging Form</Card.Title>
              </Card.Header>
              <Card.Body>
                <form onSubmit={handleSubmit}>
                  {/* Category Selection */}
                  <div className="form-group">
                    <label className="form-label">
                      {t('report.category')} <span className="required">*</span>
                    </label>
                    {categoriesLoading ? (
                      <div style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>Loading categories...</div>
                    ) : categoriesError ? (
                      <Alert type="warning" title="Categories Unavailable">
                        {categoriesError}{' '}
                        <Button type="button" variant="secondary" size="sm" onClick={reloadCategories} style={{ marginLeft: '0.5rem' }}>
                          Retry
                        </Button>
                      </Alert>
                    ) : liveCategories.length === 0 ? (
                      <div style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>No active categories found.</div>
                    ) : (
                      <CategoryPicker
                        categories={liveCategories.map((c) => ({ key: c.key || c.name, label: c.name }))}
                        value={formData.category}
                        onChange={(value) => handleInputChange({ target: { name: 'category', value } })}
                      />
                    )}
                  </div>

                  {/* Subcategory */}
                  <div className="form-group">
                    <label className="form-label" htmlFor="subcat-select">
                      {t('report.subcategory')} <span className="required">*</span>
                    </label>
                    <select
                      id="subcat-select"
                      name="subcategory"
                      value={formData.subcategory}
                      onChange={handleInputChange}
                      className="form-control"
                      required
                    >
                      {(subcategories[formData.category] || []).map((sub, idx) => (
                        <option key={idx} value={sub}>
                          {sub}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Grievance Title */}
                  <div className="form-group">
                    <label className="form-label" htmlFor="title-input">
                      {t('report.title')} <span className="required">*</span>
                    </label>
                    <input
                      id="title-input"
                      type="text"
                      name="title"
                      value={formData.title}
                      onChange={handleInputChange}
                      className="form-control"
                      placeholder="e.g. Hazardous deep pothole opposite State Bank ATM on M.G. Road"
                      required
                    />
                  </div>

                  {/* Server-Authoritative GBA Ward Detection & Landmark */}
                  <div className="grid-2" style={{ gap: '1rem' }}>
                    <div className="form-group">
                      <label className="form-label">
                        GBA Ward &amp; Corporation (GPS-Derived)
                      </label>
                      <div
                        style={{
                          padding: '0.625rem 0.75rem',
                          borderRadius: '2px',
                          border: `1px solid ${wardDetection.status === 'assigned' ? '#86EFAC' : 'var(--color-border)'}`,
                          backgroundColor: wardDetection.status === 'assigned' ? '#F0FDF4' : '#F8FAFC',
                          fontSize: '0.8125rem'
                        }}
                      >
                        {wardDetection.status === 'loading' && (
                          <span style={{ color: 'var(--color-text-muted)' }}>Detecting GBA ward from coordinates...</span>
                        )}
                        {wardDetection.status === 'idle' && (
                          <span style={{ color: 'var(--color-text-muted)' }}>
                            Use GPS or Pick on Map below to auto-detect your GBA ward. Without coordinates, status defaults to <strong>Unassigned</strong>.
                          </span>
                        )}
                        {wardDetection.status === 'assigned' && wardDetection.ward && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                            <div style={{ fontWeight: 700, color: '#166534' }}>
                              Ward #{wardDetection.ward.wardNo}: {wardDetection.ward.wardName}
                              {wardDetection.ward.wardNameKn ? ` (${wardDetection.ward.wardNameKn})` : ''}
                            </div>
                            <div style={{ color: '#15803D', fontSize: '0.75rem' }}>
                              {wardDetection.ward.corporationName} • {wardDetection.ward.division} • {wardDetection.ward.subdivision}
                            </div>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginTop: '0.2rem', fontSize: '0.75rem', color: 'var(--color-primary-navy)', cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={wardConfirmed}
                                onChange={(e) => setWardConfirmed(e.target.checked)}
                              />
                              Confirm detected GBA ward location
                            </label>
                          </div>
                        )}
                        {(wardDetection.status === 'unassigned' || wardDetection.status === 'ambiguous') && (
                          <div style={{ color: '#92400E' }}>
                            <strong>Unassigned:</strong> {wardDetection.message}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="form-group">
                      <label className="form-label" htmlFor="landmark-input">
                        {t('report.landmark')} <span className="required">*</span>
                      </label>
                      <input
                        id="landmark-input"
                        type="text"
                        name="landmark"
                        value={formData.landmark}
                        onChange={handleInputChange}
                        className="form-control"
                        placeholder="e.g. Near Bus Stop #4, Opposite Post Office"
                        required
                      />
                    </div>
                  </div>

                  {/* Optional Geolocation Coordinates */}
                  <div className="form-group">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.35rem' }}>
                      <label className="form-label" style={{ margin: 0 }}>
                        Location Coordinates (Optional — plots issue on Blind Spots Map)
                      </label>
                      <div style={{ display: 'flex', gap: '0.4rem' }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={handleUseBrowserGps}
                        >
                          Use My GPS
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setShowMapPicker((v) => !v)}
                        >
                          <MapPin size={12} />
                          <span>{showMapPicker ? 'Hide Map Picker' : 'Pick on Map'}</span>
                        </button>
                      </div>
                    </div>

                    <div className="grid-2" style={{ gap: '0.75rem' }}>
                      <input
                        type="number"
                        step="any"
                        min="-90"
                        max="90"
                        name="latitude"
                        value={formData.latitude}
                        onChange={handleInputChange}
                        className="form-control"
                        placeholder="Latitude (e.g. 12.9716)"
                      />
                      <input
                        type="number"
                        step="any"
                        min="-180"
                        max="180"
                        name="longitude"
                        value={formData.longitude}
                        onChange={handleInputChange}
                        className="form-control"
                        placeholder="Longitude (e.g. 77.5946)"
                      />
                    </div>

                    {showMapPicker && (
                      <CoordinatePicker
                        latitude={formData.latitude}
                        longitude={formData.longitude}
                        ward={wardDetection.ward?.wardName || 'Bengaluru'}
                        onChange={({ latitude, longitude }) =>
                          setFormData((prev) => ({
                            ...prev,
                            latitude: String(latitude),
                            longitude: String(longitude)
                          }))
                        }
                      />
                    )}

                    <DuplicateCandidatesNotice
                      loading={duplicateCheck.loading}
                      error={duplicateCheck.error}
                      enabled={duplicateCheck.enabled}
                      candidates={duplicateCheck.candidates}
                      hasCoordinates={
                        isAuthenticated &&
                        formData.latitude !== '' &&
                        formData.longitude !== '' &&
                        Number.isFinite(Number(formData.latitude)) &&
                        Number.isFinite(Number(formData.longitude))
                      }
                    />
                  </div>

                  {/* Photo & Video Evidence Upload */}
                  <div className="form-group">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                      <label className="form-label" style={{ margin: 0 }}>
                        {t('report.photo')} (Photos &amp; Videos — up to {MAX_MEDIA_ITEMS})
                      </label>
                      {mediaItems.length > 0 && (
                        <button
                          type="button"
                          onClick={handleClearAllMedia}
                          style={{ background: 'none', border: 'none', color: '#B91C1C', fontSize: '0.75rem', fontWeight: 600, cursor: 'pointer', padding: 0 }}
                        >
                          Clear All ({mediaItems.length})
                        </button>
                      )}
                    </div>
                    <div
                      onPaste={handlePhotoPaste}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setIsDraggingPhoto(true);
                      }}
                      onDragLeave={() => setIsDraggingPhoto(false)}
                      onDrop={handlePhotoDrop}
                      style={{
                        border: `2px dashed ${isDraggingPhoto ? 'var(--color-gov-blue)' : 'var(--color-border)'}`,
                        padding: '1.25rem',
                        textAlign: 'center',
                        backgroundColor: isDraggingPhoto ? '#EFF6FF' : '#FAFBFD',
                        borderRadius: '2px',
                        transition: 'border-color 0.15s ease, background-color 0.15s ease'
                      }}
                    >
                      <input
                        ref={photoInputRef}
                        type="file"
                        id="photo-upload"
                        accept="image/*,video/*"
                        multiple
                        onChange={handlePhotoUpload}
                        style={{ display: 'none' }}
                      />
                      <label
                        htmlFor="photo-upload"
                        style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem' }}
                      >
                        <Camera size={28} color="var(--color-gov-blue)" />
                        <span style={{ fontSize: '0.875rem', fontWeight: 600, color: 'var(--color-gov-blue)' }}>
                          Click to select photos/videos, drag files here, or paste copied images (Ctrl+V / Cmd+V)
                        </span>
                        <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                          Supports multiple photos (auto-compressed to &le;60 KB) and videos (MP4/WebM/MOV up to 4 MB), or add external URLs below
                        </span>
                      </label>

                      <div style={{ marginTop: '0.75rem', display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                        <input
                          type="url"
                          className="form-control"
                          value={mediaUrlInput}
                          onPaste={handlePhotoPaste}
                          onChange={(e) => setMediaUrlInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddMediaUrl();
                            }
                          }}
                          placeholder="Paste copied image here or add an image/video URL (https://...)"
                          style={{ fontSize: '0.8125rem', flex: 1 }}
                        />
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={handleAddMediaUrl}
                          disabled={!mediaUrlInput.trim() || mediaItems.length >= MAX_MEDIA_ITEMS}
                        >
                          Add URL
                        </Button>
                      </div>

                      {mediaItems.length > 0 && (
                        <div
                          style={{
                            marginTop: '1rem',
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
                            gap: '0.75rem',
                            textAlign: 'left'
                          }}
                        >
                          {mediaItems.map((item) => (
                            <div
                              key={item.id}
                              style={{
                                position: 'relative',
                                border: '1px solid var(--color-border)',
                                borderRadius: '2px',
                                backgroundColor: '#FFFFFF',
                                padding: '0.4rem',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '0.35rem'
                              }}
                            >
                              {item.type === 'video' ? (
                                <video
                                  src={item.url}
                                  controls
                                  style={{ width: '100%', height: '115px', objectFit: 'cover', borderRadius: '2px', backgroundColor: '#0F172A' }}
                                />
                              ) : item.loadError ? (
                                <div
                                  style={{
                                    height: '115px',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    padding: '0.5rem',
                                    backgroundColor: '#FEF2F2',
                                    color: '#991B1B',
                                    fontSize: '0.72rem',
                                    textAlign: 'center'
                                  }}
                                >
                                  Unable to preview URL
                                </div>
                              ) : (
                                <img
                                  src={item.url}
                                  alt={item.name || 'Evidence preview'}
                                  onError={() =>
                                    setMediaItems((prev) =>
                                      prev.map((m) => (m.id === item.id ? { ...m, loadError: true } : m))
                                    )
                                  }
                                  style={{ width: '100%', height: '115px', objectFit: 'cover', borderRadius: '2px' }}
                                />
                              )}
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.25rem' }}>
                                <span
                                  style={{
                                    fontSize: '0.7rem',
                                    color: 'var(--color-text-muted)',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap'
                                  }}
                                  title={item.name}
                                >
                                  {item.type === 'video' ? 'Video' : 'Photo'}: {item.name || 'Attachment'}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveMediaItem(item.id)}
                                  title="Remove attachment"
                                  style={{
                                    background: '#FEF2F2',
                                    border: '1px solid #FECACA',
                                    color: '#B91C1C',
                                    borderRadius: '2px',
                                    padding: '2px 5px',
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '2px',
                                    fontSize: '0.7rem',
                                    fontWeight: 600
                                  }}
                                >
                                  <Trash2 size={11} />
                                  Remove
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Description */}
                  <div className="form-group">
                    <label className="form-label" htmlFor="desc-input">
                      {t('report.description')} <span className="required">*</span>
                    </label>
                    <VoiceInput
                      onResult={(text) =>
                        handleInputChange({
                          target: {
                              name: 'description',
                              value: formData.description ? `${formData.description} ${text}` : text,
          },
        })
            }
       />
                    <textarea
                      id="desc-input"
                      name="description"
                      rows={4}
                      value={formData.description}
                      onChange={handleInputChange}
                      className="form-control"
                      placeholder="Please specify size of pothole, duration of problem, risk to pedestrians or traffic, and any previous complaint numbers..."
                      required
                    />
                  </div>

                  {/* Severity Tier */}
                  <div className="form-group">
                    <label className="form-label">Grievance Urgency Tier</label>
                    <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                      {['Low (Routine)', 'Medium (Standard)', 'High (Traffic/Pedestrian Hazard)', 'Critical (Emergency)'].map((tier) => (
                        <label key={tier} style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.8125rem', cursor: 'pointer' }}>
                          <input
                            type="radio"
                            name="severity"
                            value={tier.split(' ')[0]}
                            checked={formData.severity === tier.split(' ')[0]}
                            onChange={handleInputChange}
                          />
                          <span>{tier}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Submit Button */}
                  <div style={{ marginTop: '1.5rem', display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <Button
                      variant="primary"
                      size="lg"
                      type="submit"
                      disabled={isSubmitting}
                      icon={isSubmitting ? null : AlertCircle}
                    >
                      {isSubmitting ? 'Registering Ticket...' : t('report.submit')}
                    </Button>
                    <Button
                      variant="secondary"
                      type="button"
                      onClick={() => {
                        setFormData({
                          category: 'roads',
                          subcategory: 'Pothole Repair',
                          title: 'Hazardous deep crater pothole near junction causing traffic skid',
                          description: '1.5 meter wide crater formed during recent monsoon showers. Multiple two-wheelers observed losing balance.',
                          landmark: 'Opposite State Bank ATM, Koramangala',
                          severity: 'High',
                          citizenName: currentUser?.name || '',
                          citizenPhone: currentUser?.phone || '9876544821',
                          latitude: '12.9352',
                          longitude: '77.6245'
                        });
                      }}
                    >
                      Fill Sample Form Data
                    </Button>
                    <Button
                      variant="secondary"
                      type="button"
                      onClick={() => {
                        try {
                          localStorage.removeItem(REPORT_DRAFT_STORAGE_KEY);
                        } catch {
                          // Ignore storage errors
                        }
                        setFormData(createDefaultFormData(currentUser));
                        setMediaItems([]);
                        setMediaUrlInput('');
                        setSubmitError('');
                        if (photoInputRef.current) photoInputRef.current.value = '';
                      }}
                    >
                      Clear Draft
                    </Button>
                    <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                      Draft saved automatically
                    </span>
                  </div>
                </form>
              </Card.Body>
            </Card>

            {/* Right: Citizen Charter Guidelines Box */}
            <div>
              <Card style={{ marginBottom: '1.5rem' }}>
                <Card.Header variant="navy">
                  <Card.Title icon={Info}>Reporting Guidelines</Card.Title>
                </Card.Header>
                <Card.Body>
                  <ul style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: '0.8125rem', lineHeight: 1.8 }}>
                    <li style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
                      <CheckCircle2 size={16} color="var(--color-success-green)" style={{ flexShrink: 0, marginTop: '2px' }} />
                      <span>{t('report.guidelines.photo')}</span>
                    </li>
                    <li style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
                      <CheckCircle2 size={16} color="var(--color-success-green)" style={{ flexShrink: 0, marginTop: '2px' }} />
                      <span>{t('report.guidelines.landmark')}</span>
                    </li>
                    <li style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
                      <CheckCircle2 size={16} color="var(--color-success-green)" style={{ flexShrink: 0, marginTop: '2px' }} />
                      <span>{t('report.guidelines.sync')}</span>
                    </li>
                  </ul>
                </Card.Body>
              </Card>

              <Card>
                <Card.Header>
                  <Card.Title icon={ShieldCheck}>Verification Guarantee</Card.Title>
                </Card.Header>
                <Card.Body>
                  <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
                    Every ticket registered in CivicReflex remains active until <strong>verified by ward citizens</strong>. Municipal engineers cannot mark work as completed without photo proof and community sign-off.
                  </p>
                </Card.Body>
              </Card>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default ReportIssuePage;
