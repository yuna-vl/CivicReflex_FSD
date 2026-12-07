import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
import Breadcrumbs from '../../components/common/Breadcrumbs';
import Button from '../../components/common/Button';
import Alert from '../../components/common/Alert';
import {
  Lock,
  Mail,
  Shield,
  ArrowRight,
  UserPlus
} from 'lucide-react';

export const LoginPage = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectPath = searchParams.get('redirect') || '';

  const { login, user, role } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const navigateByRole = (userRole) => {
    if (redirectPath) {
      navigate(redirectPath);
    } else if (userRole === 'admin') {
      navigate('/admin/dashboard');
    } else if (userRole === 'authority') {
      navigate('/authority/dashboard');
    } else if (userRole === 'field_officer') {
      navigate('/officer/dashboard');
    } else {
      navigate('/dashboard');
    }
  };

  const handleLoginSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage('');
    setIsSubmitting(true);

    try {
      const res = await login(email, password);
      if (res.success && res.user) {
        navigateByRole(res.user.role);
      } else {
        setErrorMessage(res.error || 'Invalid email or password.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div>
      <Breadcrumbs items={[{ label: 'Home', to: '/' }, { label: 'Official Login Portal' }]} />

      <div className="portal-container" style={{ paddingTop: '2rem', paddingBottom: '3.5rem', maxWidth: '1000px' }}>
        {/* Top Official Banner */}
        <div style={{ textAlign: 'center', marginBottom: '2rem' }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.5rem',
              backgroundColor: '#EEF3F8',
              color: 'var(--color-gov-blue)',
              padding: '0.35rem 0.85rem',
              borderRadius: '2px',
              fontSize: '0.75rem',
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              marginBottom: '0.75rem'
            }}
          >
            <Shield size={14} />
            <span>CivicReflex Unified Authentication Gateway (GIGW 2.0)</span>
          </div>

          <h1 style={{ fontFamily: 'var(--font-serif)', color: 'var(--color-primary-navy)', fontSize: '2rem', margin: '0 0 0.5rem 0' }}>
            CivicReflex Authentication Portal
          </h1>
          <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.9375rem', maxWidth: '640px', margin: '0 auto' }}>
            Sign in with your registered citizen or municipal official credentials. Your portal workspace is assigned automatically based on your verified account role.
          </p>
        </div>

        {/* Currently Logged In Indicator if any */}
        {user && (
          <div style={{ marginBottom: '1.5rem' }}>
            <Alert type="info" title="Active Session Detected">
              You are currently signed in as <strong>{user.name}</strong> ({user.designation || user.role}).{' '}
              <button
                type="button"
                onClick={() => navigateByRole(role)}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--color-gov-blue)',
                  fontWeight: 700,
                  textDecoration: 'underline',
                  cursor: 'pointer',
                  padding: 0
                }}
              >
                Click here to go directly to your portal dashboard →
              </button>
            </Alert>
          </div>
        )}

        <div style={{ maxWidth: '520px', margin: '0 auto' }}>
          {/* Account Sign In Form */}
          <div
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid var(--color-border)',
              borderTop: '4px solid var(--color-gov-blue)',
              padding: '1.75rem',
              borderRadius: '2px',
              boxShadow: 'var(--shadow-card)'
            }}
          >
            <h2 style={{ fontFamily: 'var(--font-serif)', color: 'var(--color-primary-navy)', fontSize: '1.25rem', margin: '0 0 1.25rem 0' }}>
              Account Sign In
            </h2>

            <form onSubmit={handleLoginSubmit}>
              {errorMessage && (
                <div style={{ marginBottom: '1.25rem' }}>
                  <Alert type="danger">{errorMessage}</Alert>
                </div>
              )}

              <div className="form-group" style={{ marginBottom: '1.25rem' }}>
                <label htmlFor="login-email" className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <Mail size={14} />
                  <span>Registered Email ID</span>
                </label>
                <input
                  id="login-email"
                  type="email"
                  className="form-control"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@domain.gov.in"
                  autoComplete="email"
                  required
                />
              </div>

              <div className="form-group" style={{ marginBottom: '1.5rem' }}>
                <label htmlFor="login-password" className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <Lock size={14} />
                  <span>Security Password</span>
                </label>
                <input
                  id="login-password"
                  type="password"
                  className="form-control"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  required
                />
              </div>

              <Button
                variant="primary"
                type="submit"
                fullWidth
                icon={ArrowRight}
                disabled={isSubmitting}
              >
                {isSubmitting ? 'Authenticating...' : 'Sign In to CivicReflex'}
              </Button>
            </form>

            <div
              style={{
                marginTop: '1.25rem',
                paddingTop: '1rem',
                borderTop: '1px solid var(--color-border)',
                fontSize: '0.875rem',
                color: 'var(--color-text-secondary)',
                textAlign: 'center'
              }}
            >
              New citizen resident?{' '}
              <Link to="/register" style={{ color: 'var(--color-gov-blue)', fontWeight: 700 }}>
                <UserPlus size={14} style={{ display: 'inline', verticalAlign: 'middle', marginRight: '4px' }} />
                Register a Citizen Account
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default LoginPage;
