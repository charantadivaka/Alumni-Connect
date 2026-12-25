import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { roleHomePath } from '../../utils/roleHomePath';
import { authService } from '../../services/authService';
import { PublicNavbar } from '../../components/layout/PublicNavbar';
import '../../styles/Home/Login.css';

const Login = () => {
  const { login } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const statusBanner = location.state?.message || '';
  const [form, setForm]     = useState({ email: '', password: '', otp: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError]   = useState('');
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState(1); // 1 = Login, 2 = 2FA OTP

  const handleChange = e => setForm(p => ({ ...p, [e.target.name]: e.target.value }));

  const handleSubmit = async e => {
    e.preventDefault();
    setError(''); setLoading(true);
    try {
      if (step === 1) {
        const response = await authService.login({ email: form.email, password: form.password });
        if (response.requires2FA) {
            setStep(2);
            return;
        }
        login(response.user);
        navigate(roleHomePath(response.user.role));
      } else {
        const response = await authService.verify2FALogin({ email: form.email, otp: form.otp });
        login(response.user);
        navigate(roleHomePath(response.user.role));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <PublicNavbar />
      <div className="auth-page">
        <div className="card auth-card">
          <div className="auth-card-header">
            <span className="auth-card-icon">🎓</span>
            <h2 className="auth-card-title">Welcome back</h2>
            <p className="auth-card-sub">Sign in to your account</p>
          </div>

          {statusBanner && !error && (
            <div className="auth-error-banner" style={{ background: 'var(--clr-success-bg)', color: 'var(--clr-success)', borderColor: 'var(--clr-success)' }}>
              {statusBanner}
            </div>
          )}

          {error && (
            <div className="auth-error-banner">{error}</div>
          )}

          <form onSubmit={handleSubmit} className="auth-form">
            {step === 1 ? (
              <>
                <div className="form-group">
                  <label htmlFor="email" className="form-label">Email</label>
                  <input id="email" className="form-input" type="email" name="email" placeholder="you@university.edu"
                    value={form.email} onChange={handleChange} required aria-required="true" />
                </div>
                <div className="form-group">
                  <label htmlFor="password" className="form-label">Password</label>
                  <div className="password-field">
                    <input id="password" className="form-input" type={showPassword ? 'text' : 'password'} name="password"
                      placeholder="••••••••" value={form.password} onChange={handleChange} required aria-required="true" />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="password-toggle"
                      aria-label={showPassword ? "Hide password" : "Show password"}
                    >
                      {showPassword ? '👁️' : '👁️‍🗨️'}
                    </button>
                  </div>
                  <div className="form-extra">
                    <Link to="/forgot-password" className="form-link">Forgot password?</Link>
                  </div>
                </div>
              </>
            ) : (
              <div className="form-group">
                <p style={{ fontSize: '0.9rem', marginBottom: '15px', color: 'var(--clr-text-muted)' }}>
                  A verification code has been sent to your email. Please enter it below.
                </p>
                <label htmlFor="otp" className="form-label">Authentication Code (OTP)</label>
                <input id="otp" className="form-input" type="text" name="otp" placeholder="123456"
                  value={form.otp} onChange={handleChange} required aria-required="true" maxLength={6}
                  style={{ textAlign: 'center', letterSpacing: '4px', fontSize: '1.2rem', fontWeight: 'bold' }} />
              </div>
            )}
            <button className="btn btn-primary btn-full" type="submit" disabled={loading}>
              {loading ? <><span className="spinner-sm spinner" /> Processing...</> : (step === 1 ? 'Sign In' : 'Verify & Sign In')}
            </button>

            {step === 2 && (
              <button
                type="button"
                className="btn btn-ghost btn-full"
                style={{ marginTop: '0.5rem' }}
                onClick={() => {
                  setStep(1);
                  setError('');
                  setForm(p => ({ ...p, otp: '' }));
                }}
              >
                ← Back to Sign In
              </button>
            )}
          </form>

          <p className="auth-footer">
            Don't have an account?{' '}
            <Link to="/role-select" className="auth-footer-link">Get started</Link>
          </p>
          <p className="auth-footer" style={{ marginTop: 8, fontSize: '0.85rem' }}>
            College administrator?{' '}
            <Link to="/college-admin/login" className="auth-footer-link">Sign in with College ID</Link>
          </p>
        </div>
      </div>
    </div>
  );
};

export default Login;
