import React, { useState, useEffect, useCallback } from 'react';
import Card from '../../components/common/Card';
import Button from '../../components/common/Button';
import Badge from '../../components/common/Badge';
import { apiRequest, IS_MOCK_MODE } from '../../lib/api';
import { Megaphone, Plus, Edit2, Trash2, X, ExternalLink, CheckCircle2, AlertTriangle } from 'lucide-react';

const EMPTY_FORM = {
  title: '',
  message: '',
  category: 'Citizen Services',
  sourceName: '',
  sourceUrl: '',
  targetArea: '',
  expiresAt: '',
  isActive: true
};

export const AdminNoticesPage = () => {
  const [notices, setNotices] = useState([]);
  const [loading, setLoading] = useState(!IS_MOCK_MODE);
  const [feedback, setFeedback] = useState(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingNotice, setEditingNotice] = useState(null);
  const [formData, setFormData] = useState(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);

  const loadNotices = useCallback(async () => {
    if (IS_MOCK_MODE) return;
    setLoading(true);
    try {
      const data = await apiRequest('/admin/notices');
      setNotices(Array.isArray(data) ? data : []);
    } catch (err) {
      setFeedback({ type: 'error', text: err?.message || 'Unable to load official notices.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadNotices();
  }, [loadNotices]);

  const openCreateModal = () => {
    const defaultExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 16);
    setEditingNotice(null);
    setFormData({ ...EMPTY_FORM, expiresAt: defaultExpiry });
    setIsModalOpen(true);
  };

  const openEditModal = (notice) => {
    setEditingNotice(notice);
    setFormData({
      title: notice.title || '',
      message: notice.message || '',
      category: notice.category || 'Citizen Services',
      sourceName: notice.sourceName || '',
      sourceUrl: notice.sourceUrl || '',
      targetArea: notice.targetArea || '',
      expiresAt: notice.expiresAt ? new Date(notice.expiresAt).toISOString().slice(0, 16) : '',
      isActive: notice.isActive !== false
    });
    setIsModalOpen(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const payload = {
        title: formData.title.trim(),
        message: formData.message.trim(),
        category: formData.category,
        sourceName: formData.sourceName.trim(),
        sourceUrl: formData.sourceUrl.trim(),
        targetArea: formData.targetArea.trim() || null,
        expiresAt: new Date(formData.expiresAt).toISOString(),
        isActive: Boolean(formData.isActive)
      };

      if (editingNotice) {
        await apiRequest(`/admin/notices/${encodeURIComponent(editingNotice._id || editingNotice.id)}`, {
          method: 'PATCH',
          body: payload
        });
        setFeedback({ type: 'success', text: `Official Notice "${payload.title}" updated.` });
      } else {
        await apiRequest('/admin/notices', {
          method: 'POST',
          body: payload
        });
        setFeedback({ type: 'success', text: `Official Notice "${payload.title}" published.` });
      }
      setIsModalOpen(false);
      await loadNotices();
    } catch (err) {
      setFeedback({ type: 'error', text: err?.message || 'Unable to save official notice.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (notice) => {
    try {
      await apiRequest(`/admin/notices/${encodeURIComponent(notice._id || notice.id)}`, {
        method: 'PATCH',
        body: { isActive: !notice.isActive }
      });
      await loadNotices();
    } catch (err) {
      setFeedback({ type: 'error', text: err?.message || 'Unable to update notice status.' });
    }
  };

  const handleDelete = async (notice) => {
    try {
      await apiRequest(`/admin/notices/${encodeURIComponent(notice._id || notice.id)}`, {
        method: 'DELETE'
      });
      setFeedback({ type: 'success', text: `Official Notice "${notice.title}" deleted.` });
      await loadNotices();
    } catch (err) {
      setFeedback({ type: 'error', text: err?.message || 'Unable to delete official notice.' });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--color-accent-gold-dark)' }}>
            Public Bulletin &amp; Ticker Governance
          </div>
          <h1 style={{ fontSize: '1.5rem', fontFamily: 'var(--font-serif)', color: 'var(--color-primary-navy)', margin: '0.2rem 0' }}>
            Official Civic Notices
          </h1>
          <p style={{ margin: 0, fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
            Publish verified civic announcements with mandatory source URLs. Expired or inactive notices are automatically excluded from the public ticker.
          </p>
        </div>
        <Button variant="primary" size="sm" icon={Plus} onClick={openCreateModal}>
          Publish Official Notice
        </Button>
      </div>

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

      <Card>
        <Card.Header style={{ backgroundColor: '#F8FAFC' }}>
          <h2 style={{ margin: 0, fontSize: '1rem', fontFamily: 'var(--font-serif)', color: 'var(--color-primary-navy)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Megaphone size={16} color="var(--color-gov-blue)" />
            Published &amp; Archived Notices ({notices.length})
          </h2>
        </Card.Header>
        <Card.Body style={{ padding: 0 }}>
          <div style={{ overflowX: 'auto' }}>
            <table className="gov-table" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th>Title &amp; Message</th>
                  <th>Source</th>
                  <th>Area / Category</th>
                  <th>Expiry</th>
                  <th style={{ textAlign: 'center' }}>State</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', padding: '2rem', color: 'var(--color-text-muted)' }}>
                      Loading notices...
                    </td>
                  </tr>
                ) : notices.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', padding: '2rem', color: 'var(--color-text-muted)' }}>
                      No official notices published yet.
                    </td>
                  </tr>
                ) : (
                  notices.map((n) => {
                    const isExpired = n.expiresAt && new Date(n.expiresAt) <= new Date();
                    return (
                      <tr key={n._id || n.id}>
                        <td>
                          <div style={{ fontWeight: 700, color: 'var(--color-primary-navy)' }}>{n.title}</div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>{n.message}</div>
                        </td>
                        <td>
                          <div style={{ fontSize: '0.8125rem', fontWeight: 600 }}>{n.sourceName}</div>
                          <a
                            href={n.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ fontSize: '0.7rem', color: 'var(--color-gov-blue)', display: 'inline-flex', alignItems: 'center', gap: '3px' }}
                          >
                            Source Link <ExternalLink size={10} />
                          </a>
                        </td>
                        <td>
                          <div style={{ fontSize: '0.8125rem' }}>{n.targetArea || 'City-wide'}</div>
                          <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>{n.category}</div>
                        </td>
                        <td style={{ fontSize: '0.75rem' }}>
                          {n.expiresAt ? new Date(n.expiresAt).toLocaleString('en-IN') : '—'}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          {isExpired ? (
                            <Badge variant="alert">Expired</Badge>
                          ) : n.isActive ? (
                            <Badge variant="success">Active</Badge>
                          ) : (
                            <Badge variant="neutral">Inactive</Badge>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div style={{ display: 'inline-flex', gap: '4px' }}>
                            <Button size="sm" variant="secondary" type="button" onClick={() => handleToggleActive(n)}>
                              {n.isActive ? 'Deactivate' : 'Activate'}
                            </Button>
                            <button
                              type="button"
                              onClick={() => openEditModal(n)}
                              style={{ background: '#F8FAFC', border: '1px solid var(--color-border)', padding: '4px 6px', borderRadius: '2px', cursor: 'pointer' }}
                              title="Edit Notice"
                            >
                              <Edit2 size={13} color="var(--color-gov-blue)" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(n)}
                              style={{ background: '#FEF2F2', border: '1px solid #FECACA', padding: '4px 6px', borderRadius: '2px', cursor: 'pointer' }}
                              title="Delete Notice"
                            >
                              <Trash2 size={13} color="#DC2626" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card.Body>
      </Card>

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
          <div style={{ backgroundColor: '#FFFFFF', width: '100%', maxWidth: '560px', borderRadius: '2px', overflow: 'hidden' }}>
            <div style={{ backgroundColor: 'var(--color-primary-navy)', color: '#FFFFFF', padding: '1rem 1.25rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '1rem', fontFamily: 'var(--font-serif)' }}>
                {editingNotice ? 'Edit Official Notice' : 'Publish Official Notice'}
              </h3>
              <button type="button" onClick={() => setIsModalOpen(false)} style={{ background: 'none', border: 'none', color: '#FFFFFF', cursor: 'pointer' }}>
                <X size={20} />
              </button>
            </div>
            <form onSubmit={handleSubmit}>
              <div style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div className="form-group">
                  <label className="form-label">Notice Title <span className="required">*</span></label>
                  <input
                    type="text"
                    required
                    className="form-control"
                    value={formData.title}
                    onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                    placeholder="e.g. Scheduled Water Main Maintenance"
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">Short Message <span className="required">*</span></label>
                  <textarea
                    rows={3}
                    required
                    className="form-control"
                    value={formData.message}
                    onChange={(e) => setFormData({ ...formData, message: e.target.value })}
                    placeholder="Concise bulletin for citizens..."
                  />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                  <div className="form-group">
                    <label className="form-label">Source Name <span className="required">*</span></label>
                    <input
                      type="text"
                      required
                      className="form-control"
                      value={formData.sourceName}
                      onChange={(e) => setFormData({ ...formData, sourceName: e.target.value })}
                      placeholder="e.g. BWSSB / GBA Engineering"
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Source URL (https://) <span className="required">*</span></label>
                    <input
                      type="url"
                      required
                      className="form-control"
                      value={formData.sourceUrl}
                      onChange={(e) => setFormData({ ...formData, sourceUrl: e.target.value })}
                      placeholder="https://example.org/notice"
                    />
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                  <div className="form-group">
                    <label className="form-label">Category</label>
                    <select
                      className="form-control"
                      value={formData.category}
                      onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                    >
                      <option value="Citizen Services">Citizen Services</option>
                      <option value="Sanitation & Drainage">Sanitation &amp; Drainage</option>
                      <option value="Public Safety">Public Safety</option>
                      <option value="Policy & Citizen Charter">Policy &amp; Citizen Charter</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Target Ward / Area (Optional)</label>
                    <input
                      type="text"
                      className="form-control"
                      value={formData.targetArea}
                      onChange={(e) => setFormData({ ...formData, targetArea: e.target.value })}
                      placeholder="e.g. Koramangala East / South Corp"
                    />
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', alignItems: 'center' }}>
                  <div className="form-group">
                    <label className="form-label">Expires At <span className="required">*</span></label>
                    <input
                      type="datetime-local"
                      required
                      className="form-control"
                      value={formData.expiresAt}
                      onChange={(e) => setFormData({ ...formData, expiresAt: e.target.value })}
                    />
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '1rem', fontSize: '0.875rem', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={formData.isActive}
                      onChange={(e) => setFormData({ ...formData, isActive: e.target.checked })}
                    />
                    Active (visible in public ticker)
                  </label>
                </div>
              </div>
              <div style={{ backgroundColor: '#F8FAFC', padding: '0.75rem 1.25rem', borderTop: '1px solid var(--color-border)', display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <Button variant="secondary" size="sm" type="button" onClick={() => setIsModalOpen(false)}>
                  Cancel
                </Button>
                <Button variant="primary" size="sm" type="submit" disabled={submitting}>
                  {submitting ? 'Saving...' : 'Save Notice'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminNoticesPage;
