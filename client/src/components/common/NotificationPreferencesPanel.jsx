import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Button from './Button';
import { Settings, CheckCircle2 } from 'lucide-react';
import {
  fetchNotificationPreferences,
  updateNotificationPreferences
} from '../../lib/phase4Api';

export function NotificationPreferencesPanel() {
  const { t, i18n } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');
  const [prefs, setPrefs] = useState({
    preferredLanguage: 'en',
    inApp: true,
    email: true,
    categories: {
      ticketUpdates: true,
      slaAlerts: true,
      moderationUpdates: true,
      dailyDigest: false
    }
  });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError('');
      try {
        const res = await fetchNotificationPreferences();
        if (!cancelled && res) {
          setPrefs({
            preferredLanguage: res.preferredLanguage || 'en',
            inApp: res.notificationPreferences?.inApp !== false,
            email: res.notificationPreferences?.email !== false,
            categories: {
              ticketUpdates: res.notificationPreferences?.categories?.ticketUpdates !== false,
              slaAlerts: res.notificationPreferences?.categories?.slaAlerts !== false,
              moderationUpdates: res.notificationPreferences?.categories?.moderationUpdates !== false,
              dailyDigest: Boolean(res.notificationPreferences?.categories?.dailyDigest)
            }
          });
        }
      } catch (err) {
        if (!cancelled) {
          setError(err?.message || t('notifications.loadError'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [t]);

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSavedMsg('');
    try {
      const updated = await updateNotificationPreferences(prefs);
      if (updated?.preferredLanguage && updated.preferredLanguage !== i18n.language) {
        i18n.changeLanguage(updated.preferredLanguage);
      }
      setSavedMsg(t('preferences.savedMsg'));
    } catch (err) {
      setError(err?.message || 'Unable to save preferences');
    } finally {
      setSaving(false);
    }
  };

  const toggleCategory = (key) => {
    setPrefs((prev) => ({
      ...prev,
      categories: {
        ...prev.categories,
        [key]: !prev.categories[key]
      }
    }));
  };

  return (
    <section
      aria-label={t('preferences.title')}
      style={{
        backgroundColor: '#FFFFFF',
        border: '1px solid var(--color-border)',
        borderRadius: '2px',
        padding: '1.1rem 1.25rem',
        marginBottom: '1.5rem'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
        <Settings size={18} color="var(--color-primary-navy)" aria-hidden="true" />
        <h2 style={{ margin: 0, fontSize: '1.05rem', fontFamily: 'var(--font-serif)', color: 'var(--color-primary-navy)' }}>
          {t('preferences.title')}
        </h2>
      </div>

      {loading ? (
        <div style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)' }}>Loading...</div>
      ) : (
        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {error && (
            <div role="alert" style={{ padding: '0.5rem 0.75rem', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', fontSize: '0.8125rem', borderRadius: '2px' }}>
              {error}
            </div>
          )}
          {savedMsg && (
            <div role="status" style={{ padding: '0.5rem 0.75rem', backgroundColor: '#ECFDF5', border: '1px solid #A7F3D0', color: '#065F46', fontSize: '0.8125rem', borderRadius: '2px', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <CheckCircle2 size={15} aria-hidden="true" />
              <span>{savedMsg}</span>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem' }}>
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', cursor: 'pointer', fontSize: '0.85rem' }}>
              <input
                type="checkbox"
                checked={prefs.inApp}
                onChange={(e) => setPrefs((p) => ({ ...p, inApp: e.target.checked }))}
                style={{ marginTop: '3px' }}
              />
              <span>
                <strong style={{ display: 'block', color: 'var(--color-primary-navy)' }}>{t('preferences.inAppLabel')}</strong>
                <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>{t('preferences.inAppHelp')}</span>
              </span>
            </label>

            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', cursor: 'pointer', fontSize: '0.85rem' }}>
              <input
                type="checkbox"
                checked={prefs.email}
                onChange={(e) => setPrefs((p) => ({ ...p, email: e.target.checked }))}
                style={{ marginTop: '3px' }}
              />
              <span>
                <strong style={{ display: 'block', color: 'var(--color-primary-navy)' }}>{t('preferences.emailLabel')}</strong>
                <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>{t('preferences.emailHelp')}</span>
              </span>
            </label>

            <div>
              <label htmlFor="pref-language-select" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-primary-navy)', marginBottom: '0.25rem' }}>
                {t('preferences.languageLabel')}
              </label>
              <select
                id="pref-language-select"
                value={prefs.preferredLanguage}
                onChange={(e) => setPrefs((p) => ({ ...p, preferredLanguage: e.target.value }))}
                className="form-control"
              >
                <option value="en">English (EN)</option>
                <option value="hi">हिन्दी (HI)</option>
              </select>
            </div>
          </div>

          <div style={{ borderTop: '1px solid var(--color-border-light)', paddingTop: '0.75rem' }}>
            <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-primary-navy)', marginBottom: '0.45rem' }}>
              {t('preferences.categoriesTitle')}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.5rem', fontSize: '0.82rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
                <input type="checkbox" checked={prefs.categories.ticketUpdates} onChange={() => toggleCategory('ticketUpdates')} />
                <span>{t('preferences.catTicketUpdates')}</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
                <input type="checkbox" checked={prefs.categories.slaAlerts} onChange={() => toggleCategory('slaAlerts')} />
                <span>{t('preferences.catSlaAlerts')}</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
                <input type="checkbox" checked={prefs.categories.moderationUpdates} onChange={() => toggleCategory('moderationUpdates')} />
                <span>{t('preferences.catModerationUpdates')}</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
                <input type="checkbox" checked={prefs.categories.dailyDigest} onChange={() => toggleCategory('dailyDigest')} />
                <span>{t('preferences.catDailyDigest')}</span>
              </label>
            </div>
          </div>

          <div>
            <Button type="submit" variant="primary" size="sm" disabled={saving}>
              {saving ? '...' : t('preferences.saveBtn')}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

export default NotificationPreferencesPanel;
