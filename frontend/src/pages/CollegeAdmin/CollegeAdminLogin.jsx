import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { authService } from '../../services/authService';
import { PublicNavbar } from '../../components/layout/PublicNavbar';
import '../../styles/Home/Login.css';
import '../../styles/CollegeAdmin/CollegeAdmin.css';

const CollegeAdminLogin = () => {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ collegeId: '', password: '', otp: '', email: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState(1); // 1 = College ID + Password, 2 = 2FA OTP

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (step === 1) {
        const res = await authService.collegeAdminLogin({
          collegeId: form.collegeId.trim().toUpperCase(),
          password: form.password,
        });
        if (res.requires2FA) {
          setForm((p) => ({ ...p, email: res.email }));
          setStep(2);
          return;
        }
        login(res.user);
        navigate('/college-admin/dashboard');
      } else {
        const res = await authService.verify2FALogin({ email: form.email, otp: form.otp });
        login(res.user);
        navigate('/college-admin/dashboard');
      }
    } catch (err) {
      setError(err.message || 'Invalid College ID or password.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <PublicNavbar />
      <div className="auth-page">
        <div className="card auth-card ca-login-card">
          <div className="auth-card-header">
            <span className="auth-card-icon">🏛️</span>
            <h2 className="auth-card-title">College Admin Portal</h2>
            <p className="auth-card-sub">Sign in with your institution's College ID</p>
          </div>

          {error && <div className="auth-error-banner">{error}</div>}

          <form onSubmit={handleSubmit} className="auth-form">
            {step === 1 ? (
              <>
                <div className="form-group">
                  <label htmlFor="collegeId" className="form-label">College ID</label>
                  <input
                    id="collegeId"
                    className="form-input ca-code-input"
                    type="text"
                    name="collegeId"
                    placeholder="CLG-XXXXXX"
                    value={form.collegeId}
                    onChange={(e) => setForm((p) => ({ ...p, collegeId: e.target.value.toUpperCase() }))}
                    autoComplete="username"
                    required
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="password" className="form-label">Password</label>
                  <div className="password-field">
                    <input
                      id="password"
                      className="form-input"
                      type={showPassword ? 'text' : 'password'}
                      name="password"
                      placeholder="••••••••"
                      value={form.password}
                      onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))}
                      autoComplete="current-password"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="password-toggle"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? '🙈' : '👁️'}
                    </button>
                  </div>
                  <div className="form-extra">
                    <Link to="/forgot-password" className="form-link">Forgot / set password?</Link>
                  </div>
                </div>
              </>
            ) : (
              <div className="form-group">
                <p className="text-muted" style={{ fontSize: '0.9rem', marginBottom: 12 }}>
                  Enter the 6-digit verification code sent to <strong>{form.email}</strong>.
                </p>
                <label htmlFor="otp" className="form-label">Verification Code (OTP)</label>
                <input
                  id="otp"
                  className="form-input"
                  type="text"
                  maxLength={6}
                  placeholder="123456"
                  value={form.otp}
                  onChange={(e) => setForm((p) => ({ ...p, otp: e.target.value }))}
                  style={{ textAlign: 'center', letterSpacing: '4px', fontSize: '1.2rem', fontWeight: 700 }}
                  required
                />
              </div>
            )}

            <button className="btn btn-primary btn-full" type="submit" disabled={loading}>
              {loading ? <><span className="spinner-sm spinner" /> Signing in...</> : (step === 1 ? 'Sign In as College Admin' : 'Verify & Sign In')}
            </button>

            {step === 2 && (
              <button
                type="button"
                className="btn btn-ghost btn-full"
                onClick={() => { setStep(1); setError(''); setForm((p) => ({ ...p, otp: '' })); }}
              >
                ← Back to Login
              </button>
            )}
          </form>

          <p className="auth-footer">
            Need to register your college?{' '}
            <Link to="/register-college" className="auth-footer-link">Register here</Link>
          </p>
          <p className="auth-footer" style={{ marginTop: 8, fontSize: '0.85rem' }}>
            Student or Alumni?{' '}
            <Link to="/login" className="auth-footer-link">Regular sign in</Link>
          </p>
        </div>
      </div>
    </div>
  );
};

export default CollegeAdminLogin;
