import React from 'react';
import { Link, Outlet } from 'react-router-dom';
import TopUtilityBar from './TopUtilityBar';
import BrandingHeader from './BrandingHeader';
import Navbar from '../navigation/Navbar';
import AnnouncementTicker from '../navigation/AnnouncementTicker';
import OfflineBanner from '../common/OfflineBanner';
import Footer from './Footer';
import { useAccessibility } from '../../context/AccessibilityContext';

export const Layout = () => {
  const { simpleMode, toggleSimpleMode } = useAccessibility();

  return (
    <div className="portal-app-wrapper" style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh' }}>
      {/* Screen Reader Skip Link */}
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      {/* Top Utility Strip (Accessibility, Language, Screen Reader) */}
      <TopUtilityBar />

      {/* Main Branding Section (Emblem, Title, Subtitle, Helpline) */}
      <BrandingHeader />

      {/* Primary Navigation Bar (Navy Blue with Dropdowns & Mobile Drawer) */}
      <Navbar />

      {/* Announcement Ticker (hidden in Simple Mode to reduce visual distraction) */}
      {!simpleMode && <AnnouncementTicker />}

      {/* Offline Queue & Reconnection Sync Status */}
      <OfflineBanner />

      {/* Simple Mode Quick Access & Return Strip */}
      {simpleMode && (
        <section
          aria-label="Simple Mode navigation bar"
          className="simple-mode-bar"
          style={{
            backgroundColor: '#F1F5F9',
            borderBottom: '2px solid #0B2545',
            padding: '0.75rem 0'
          }}
        >
          <div
            className="portal-container"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.75rem'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
              <span style={{ fontWeight: 700, color: '#0B2545', marginRight: '0.25rem' }}>
                Essential Services:
              </span>
              <Link to="/report" className="btn btn-primary btn-sm">
                Submit Issue
              </Link>
              <Link to="/track" className="btn btn-secondary btn-sm">
                Track Complaint
              </Link>
              <Link to="/dashboard" className="btn btn-secondary btn-sm">
                My Dashboard
              </Link>
              <Link to="/notifications" className="btn btn-secondary btn-sm">
                Notifications
              </Link>
            </div>
            <button
              type="button"
              onClick={toggleSimpleMode}
              className="btn btn-secondary btn-sm"
              aria-label="Return to Normal View"
            >
              Return to Normal View
            </button>
          </div>
        </section>
      )}

      {/* Main Page Content */}
      <main
        id="main-content"
        tabIndex="-1"
        style={{
          flex: '1 0 auto',
          paddingBottom: '3rem',
          outline: 'none'
        }}
      >
        <Outlet />
      </main>

      {/* CivicReflex Portal Footer */}
      <Footer />
    </div>
  );
};

export default Layout;
