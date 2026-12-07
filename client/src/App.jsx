import React,{lazy,Suspense} from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { AccessibilityProvider } from './context/AccessibilityContext';
import { AuthProvider } from './context/AuthContext';
import { ReportsProvider } from './context/ReportsContext';

// Common Components & Route Guard
import Layout from './components/layout/Layout';
import ProtectedRoute from './components/common/ProtectedRoute';
import ErrorBoundary from './components/common/ErrorBoundary';

// Public & Citizen Pages
const HomePage = lazy(() => import('./pages/Home/HomePage').then((m) => ({ default: m.HomePage || m.default })));
const AboutPage = lazy(() => import('./pages/About/AboutPage').then((m) => ({ default: m.AboutPage || m.default })));
const CitizenServicesPage = lazy(() => import('./pages/Citizen/CitizenServicesPage').then((m) => ({ default: m.CitizenServicesPage || m.default })));
const CitizenDashboardPage = lazy(() => import('./pages/Citizen/CitizenDashboardPage').then((m) => ({ default: m.CitizenDashboardPage || m.default })));
const ReportIssuePage = lazy(() => import('./pages/Reports/ReportIssuePage').then((m) => ({ default: m.ReportIssuePage || m.default })));
const BlindSpotsPage = lazy(() => import('./pages/BlindSpots/BlindSpotsPage').then((m) => ({ default: m.BlindSpotsPage || m.default })));
const TrackComplaintPage = lazy(() => import('./pages/Tracking/TrackComplaintPage').then((m) => ({ default: m.TrackComplaintPage || m.default })));
const NotificationsPage = lazy(() => import('./pages/Notifications/NotificationsPage').then((m) => ({ default: m.NotificationsPage || m.default })));
const LoginPage = lazy(() => import('./pages/Auth/LoginPage').then((m) => ({ default: m.LoginPage || m.default })));
const RegisterPage = lazy(() => import('./pages/Auth/RegisterPage').then((m) => ({ default: m.RegisterPage || m.default })));

// Authority Portal Layout & Pages
import AuthorityLayout from './components/layout/AuthorityLayout';

// Field Officer Portal Layout & Pages
import OfficerLayout from './components/layout/OfficerLayout';

// Milestone 4: System Administrator Portal Layout & Pages
import AdminLayout from './components/layout/AdminLayout';
// Lazy-loaded portal pages
const AuthorityDashboardPage = lazy(() => import('./pages/Authority/AuthorityDashboardPage').then((m) => ({ default: m.AuthorityDashboardPage || m.default })));
const AuthorityGrievancesPage = lazy(() => import('./pages/Authority/AuthorityGrievancesPage').then((m) => ({ default: m.AuthorityGrievancesPage || m.default })));
const AuthorityAssignmentsPage = lazy(() => import('./pages/Authority/AuthorityAssignmentsPage').then((m) => ({ default: m.AuthorityAssignmentsPage || m.default })));
const AuthorityBlindSpotsPage = lazy(() => import('./pages/Authority/AuthorityBlindSpotsPage').then((m) => ({ default: m.AuthorityBlindSpotsPage || m.default })));
const AuthorityDuplicatesPage = lazy(() => import('./pages/Authority/AuthorityDuplicatesPage').then((m) => ({ default: m.AuthorityDuplicatesPage || m.default })));
const AuthorityAnalyticsPage = lazy(() => import('./pages/Authority/AuthorityAnalyticsPage').then((m) => ({ default: m.AuthorityAnalyticsPage || m.default })));
const AuthorityProfilePage = lazy(() => import('./pages/Authority/AuthorityProfilePage').then((m) => ({ default: m.AuthorityProfilePage || m.default })));
const OfficerDashboardPage = lazy(() => import('./pages/Officer/OfficerDashboardPage').then((m) => ({ default: m.OfficerDashboardPage || m.default })));
const OfficerAssignedWorkPage = lazy(() => import('./pages/Officer/OfficerAssignedWorkPage').then((m) => ({ default: m.OfficerAssignedWorkPage || m.default })));
const OfficerInspectionsPage = lazy(() => import('./pages/Officer/OfficerInspectionsPage').then((m) => ({ default: m.OfficerInspectionsPage || m.default })));
const OfficerProfilePage = lazy(() => import('./pages/Officer/OfficerProfilePage').then((m) => ({ default: m.OfficerProfilePage || m.default })));
const AdminDashboardPage = lazy(() => import('./pages/Admin/AdminDashboardPage').then((m) => ({ default: m.AdminDashboardPage || m.default })));
const AdminUsersPage = lazy(() => import('./pages/Admin/AdminUsersPage').then((m) => ({ default: m.AdminUsersPage || m.default })));
const AdminModerationPage = lazy(() => import('./pages/Admin/AdminModerationPage').then((m) => ({ default: m.AdminModerationPage || m.default })));
const AdminWardsPage = lazy(() => import('./pages/Admin/AdminWardsPage').then((m) => ({ default: m.AdminWardsPage || m.default })));
const AdminNoticesPage = lazy(() => import('./pages/Admin/AdminNoticesPage').then((m) => ({ default: m.AdminNoticesPage || m.default })));
const AdminDepartmentsPage = lazy(() => import('./pages/Admin/AdminDepartmentsPage').then((m) => ({ default: m.AdminDepartmentsPage || m.default })));
const AdminCategoriesPage = lazy(() => import('./pages/Admin/AdminCategoriesPage').then((m) => ({ default: m.AdminCategoriesPage || m.default })));
const AdminAuditLogsPage = lazy(() => import('./pages/Admin/AdminAuditLogsPage').then((m) => ({ default: m.AdminAuditLogsPage || m.default })));
const AdminSettingsPage = lazy(() => import('./pages/Admin/AdminSettingsPage').then((m) => ({ default: m.AdminSettingsPage || m.default })));
const AdminProfilePage = lazy(() => import('./pages/Admin/AdminProfilePage').then((m) => ({ default: m.AdminProfilePage || m.default })));

// Global & Component Styles
import './styles/variables.css';
import './styles/global.css';
import './styles/components.css';

// 404 Institutional Fallback Component
const NotFoundPage = () => (
  <div className="portal-container" style={{ padding: '4rem 1rem', textAlign: 'center' }}>
    <div style={{ fontFamily: 'var(--font-serif)', fontSize: '3rem', color: 'var(--color-primary-navy)', fontWeight: 700 }}>
      404
    </div>
    <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.5rem', color: 'var(--color-primary-navy)', margin: '0.5rem 0 1rem 0' }}>
      Public Page / Circular Not Found
    </h2>
    <p style={{ color: 'var(--color-text-secondary)', maxWidth: '500px', margin: '0 auto 1.5rem auto' }}>
      The requested civic portal link may have been relocated, archived, or is currently under scheduled maintenance.
    </p>
    <a href="/" className="btn btn-primary">
      Return to Portal Homepage
    </a>
  </div>
);

export function App() {
  return (
    <AccessibilityProvider>
      <AuthProvider>
        <ReportsProvider>
          <BrowserRouter>
          <Suspense fallback={<div style={{ padding: '2rem', textAlign: 'center' }}>Loading...</div>}>
            <ErrorBoundary>
              <Routes>
              {/* Public & Citizen Portal Routes */}
              <Route path="/" element={<Layout />}>
                <Route index element={<HomePage />} />
                <Route path="about" element={<AboutPage />} />
                <Route path="services" element={<CitizenServicesPage />} />
                <Route
                  path="dashboard"
                  element={
                    <ProtectedRoute allowedRoles={['citizen']}>
                      <CitizenDashboardPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="my-complaints"
                  element={
                    <ProtectedRoute allowedRoles={['citizen']}>
                      <CitizenDashboardPage />
                    </ProtectedRoute>
                  }
                />
                <Route path="report" element={<ReportIssuePage />} />
                <Route path="blind-spots" element={<BlindSpotsPage />} />
                <Route path="track" element={<TrackComplaintPage />} />
                <Route path="notifications" element={<NotificationsPage />} />
                <Route path="login" element={<LoginPage />} />
                <Route path="register" element={<RegisterPage />} />
                <Route path="*" element={<NotFoundPage />} />
              </Route>

              {/* Authority Administration Portal Routes */}
              <Route
                path="authority"
                element={
                  <ProtectedRoute allowedRoles={['authority']}>
                    <AuthorityLayout />
                  </ProtectedRoute>
                }
              >
                <Route index element={<AuthorityDashboardPage />} />
                <Route path="dashboard" element={<AuthorityDashboardPage />} />
                <Route path="grievances" element={<AuthorityGrievancesPage />} />
                <Route path="assignments" element={<AuthorityAssignmentsPage />} />
                <Route path="blind-spots" element={<AuthorityBlindSpotsPage />} />
                <Route path="duplicates" element={<AuthorityDuplicatesPage />} />
                <Route path="analytics" element={<AuthorityAnalyticsPage />} />
                <Route path="profile" element={<AuthorityProfilePage />} />
              </Route>

              {/* Field Officer Operations Console Routes */}
              <Route
                path="officer"
                element={
                  <ProtectedRoute allowedRoles={['field_officer']}>
                    <OfficerLayout />
                  </ProtectedRoute>
                }
              >
                <Route index element={<OfficerDashboardPage />} />
                <Route path="dashboard" element={<OfficerDashboardPage />} />
                <Route path="assigned-work" element={<OfficerAssignedWorkPage />} />
                <Route path="inspections" element={<OfficerInspectionsPage />} />
                <Route path="profile" element={<OfficerProfilePage />} />
              </Route>

              {/* Milestone 4: System Administrator & Content Moderation Portal Routes */}
              <Route
                path="admin"
                element={
                  <ProtectedRoute allowedRoles={['admin']}>
                    <AdminLayout />
                  </ProtectedRoute>
                }
              >
                <Route index element={<AdminDashboardPage />} />
                <Route path="dashboard" element={<AdminDashboardPage />} />
                <Route path="users" element={<AdminUsersPage />} />
                <Route path="moderation" element={<AdminModerationPage />} />
                <Route path="wards" element={<AdminWardsPage />} />
                <Route path="notices" element={<AdminNoticesPage />} />
                <Route path="departments" element={<AdminDepartmentsPage />} />
                <Route path="categories" element={<AdminCategoriesPage />} />
                <Route path="audit-logs" element={<AdminAuditLogsPage />} />
                <Route path="settings" element={<AdminSettingsPage />} />
                <Route path="profile" element={<AdminProfilePage />} />
              </Route>
            </Routes>
            </ErrorBoundary>
            </Suspense>
          </BrowserRouter>
        </ReportsProvider>
      </AuthProvider>
    </AccessibilityProvider>
  );
}

export default App;
