import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
import Breadcrumbs from '../../components/common/Breadcrumbs';
import Button from '../../components/common/Button';
import Alert from '../../components/common/Alert';
import {
  UserPlus,
  User,
  Mail,
  Lock,
  Phone,
  MapPin,
  Shield,
  ArrowRight
} from 'lucide-react';

export const RegisterPage = () => {
  const navigate = useNavigate();
  const { register, login } = useAuth();

  const [formData, setFormData] = useState({
    name: '',
    email: '',
    password: '',
    confirmPassword: '',
    phone: '',
    ward: 'Bengaluru Central'
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    setErrorMessage('');
    setSuccessMessage('');

    if (!formData.name.trim()) {
      setErrorMessage('Full name is required.');
      return;
    }
    if (!formData.email.trim()) {
      setErrorMessage('Email address is required.');
      return;
    }
    if (formData.password.length < 8) {
      setErrorMessage('Password must be at least 8 characters long.');
      return;
    }
    if (formData.password !== formData.confirmPassword) {
      setErrorMessage('Password and confirm password do not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      const regRes = await register(formData);
      if (!regRes.success) {
        setErrorMessage(regRes.error || 'Unable to register account.');
        return;
      }

      const loginRes = await login(formData.email, formData.password);
      if (loginRes.success) {
        navigate('/dashboard');
        return;
      }

      setSuccessMessage('Account registered successfully. Please sign in with your credentials.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: 'Home', to: '/' },
          { label: 'Official Login Portal', to: '/login' },
          { label: 'Citizen Registration' }
        ]}
      />

      <div className="portal-container" style={{ paddingTop: '2rem', paddingBottom: '3.5rem', maxWidth: '640px' }}>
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
            <span>Citizen Grievance Portal Registration</span>
          </div>

          <h1 style={{ fontFamily: 'var(--font-serif)', color: 'var(--color-primary-navy)', fontSize: '2rem', margin: '0 0 0.5rem 0' }}>
            Create Citizen Account
          </h1>
          <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.9375rem', margin: '0 auto' }}>
            Register to lodge geotagged civic grievances, endorse community Blind Spot audits, and verify municipal repairs.
          </p>
        </div>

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
          <form onSubmit={handleSubmit}>
            {errorMessage && (
              <div style={{ marginBottom: '1.25rem' }}>
                <Alert type="danger">{errorMessage}</Alert>
              </div>
            )}

            {successMessage && (
              <div style={{ marginBottom: '1.25rem' }}>
                <Alert type="success">
                  {successMessage}{' '}
                  <Link to="/login" style={{ fontWeight: 700 }}>
                    Proceed to Sign In →
                  </Link>
                </Alert>
              </div>
            )}

            <div className="form-group" style={{ marginBottom: '1.1rem' }}>
              <label htmlFor="reg-name" className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <User size={14} />
                <span>Full Name *</span>
              </label>
              <input
                id="reg-name"
                name="name"
                type="text"
                className="form-control"
                value={formData.name}
                onChange={handleChange}
                placeholder="Enter your full name"
                required
              />
            </div>

            <div className="form-group" style={{ marginBottom: '1.1rem' }}>
              <label htmlFor="reg-email" className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <Mail size={14} />
                <span>Email Address *</span>
              </label>
              <input
                id="reg-email"
                name="email"
                type="email"
                className="form-control"
                value={formData.email}
                onChange={handleChange}
                placeholder="citizen@example.com"
                required
              />
            </div>

            <div className="grid-2" style={{ gap: '1rem', marginBottom: '1.1rem' }}>
              <div className="form-group">
                <label htmlFor="reg-password" className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <Lock size={14} />
                  <span>Password *</span>
                </label>
                <input
                  id="reg-password"
                  name="password"
                  type="password"
                  className="form-control"
                  value={formData.password}
                  onChange={handleChange}
                  placeholder="Minimum 8 characters"
                  minLength={8}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="reg-confirm-password" className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <Lock size={14} />
                  <span>Confirm Password *</span>
                </label>
                <input
                  id="reg-confirm-password"
                  name="confirmPassword"
                  type="password"
                  className="form-control"
                  value={formData.confirmPassword}
                  onChange={handleChange}
                  placeholder="Re-enter password"
                  minLength={8}
                  required
                />
              </div>
            </div>

            <div className="grid-2" style={{ gap: '1rem', marginBottom: '1.5rem' }}>
              <div className="form-group">
                <label htmlFor="reg-phone" className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <Phone size={14} />
                  <span>Phone (Optional)</span>
                </label>
                <input
                  id="reg-phone"
                  name="phone"
                  type="tel"
                  className="form-control"
                  value={formData.phone}
                  onChange={handleChange}
                  placeholder="+91 98XXXXXXXX"
                />
              </div>

              <div className="form-group">
                <label htmlFor="reg-ward" className="form-label" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <MapPin size={14} />
                  <span>Residential Ward</span>
                </label>
                <select
                  id="reg-ward"
                  name="ward"
                  className="form-control"
                  value={formData.ward}
                  onChange={handleChange}
                >
                  <option value="Bengaluru Central">Bengaluru Central City Corporation</option>
                  <option value="Bengaluru North">Bengaluru North City Corporation</option>
                  <option value="Bengaluru East">Bengaluru East City Corporation</option>
                  <option value="Bengaluru South">Bengaluru South City Corporation</option>
                  <option value="Bengaluru West">Bengaluru West City Corporation</option>
                </select>
              </div>
            </div>

            <Button
              variant="primary"
              type="submit"
              fullWidth
              icon={UserPlus}
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Creating Citizen Account...' : 'Register Citizen Account'}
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
            Already have a registered account?{' '}
            <Link to="/login" style={{ color: 'var(--color-gov-blue)', fontWeight: 700, inlineSize: 'auto' }}>
              Sign In Here <ArrowRight size={13} style={{ display: 'inline', verticalAlign: 'middle' }} />
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
};

export default RegisterPage;
