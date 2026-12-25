import { useState, useEffect, useRef } from 'react';
import { Sidebar } from '../../components/layout/Sidebar';
import { useAuth } from '../../context/AuthContext';
import { profileService } from '../../services/profileService';
import { authService } from '../../services/authService';
import { collegeService } from '../../services/collegeService';
import { clearCsrfToken } from '../../services/api';
import '../../styles/Student/StudentProfile.css';

const StudentProfile = () => {
  const { updateUser } = useAuth();
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [is2FAEnabled, setIs2FAEnabled] = useState(false);
  const [success, setSuccess] = useState('');
  const [error, setError] = useState('');
  const fileInputRef = useRef(null);
  const feedbackTimerRef = useRef(null);

  useEffect(() => () => clearTimeout(feedbackTimerRef.current), []);

  // Colleges list for dropdown
  const [colleges, setColleges] = useState([]);

  // Form state
  const [form, setForm] = useState({
    name: '',
    department: '',
    bio: '',
    skills: '',
    careerInterests: '',
    linkedin: '',
    college: '',       // college ObjectId
    collegeRollNumber: '',
    graduationYear: '',
  });

  // Selected college object (for showing pattern hint)
  const [selectedCollege, setSelectedCollege] = useState(null);
  // Live roll number validation result
  const [rollValidation, setRollValidation] = useState(null); // null | true | false

  // ── Load profile + colleges on mount ────────────────────────────────────────
  useEffect(() => {
    const init = async () => {
      try {
        const [data, cols] = await Promise.all([
          profileService.getMyProfile(),
          collegeService.getAll(),
        ]);
        setProfile(data);
        setColleges(cols);
        setIs2FAEnabled(data.isTwoFactorEnabled || false);

        const currentCollege = data.college?._id || data.college || '';
        setForm({
          name: data.name || '',
          department: data.department || '',
          bio: data.bio || '',
          skills: (data.skills || []).join(', '),
          careerInterests: (data.careerInterests || []).join(', '),
          linkedin: data.linkedin || '',
          college: currentCollege,
          collegeRollNumber: data.collegeRollNumber || '',
          graduationYear: data.graduationYear || '',
        });

        // Set the selected college object so hint shows immediately
        if (currentCollege) {
          const found = cols.find(c => c._id === currentCollege);
          setSelectedCollege(found || null);
        }
      } catch (err) {
        setError(err.message || 'Failed to load profile');
      } finally {
        setLoading(false);
      }
    };
    init();
  }, []);

  // ── Live roll number validation ──────────────────────────────────────────────
  useEffect(() => {
    if (!selectedCollege || !form.collegeRollNumber.trim()) {
      setRollValidation(null);
      return;
    }
    try {
      const regex = new RegExp(selectedCollege.rollNumberPattern);
      setRollValidation(regex.test(form.collegeRollNumber.trim()));
    } catch {
      setRollValidation(null);
    }
  }, [form.collegeRollNumber, selectedCollege]);

  const handleChange = (e) => setForm(prev => ({ ...prev, [e.target.name]: e.target.value }));

  // ── Profile picture upload ────────────────────────────────────────────────────
  const handlePictureChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 3.5 * 1024 * 1024) {
      setError('Image must be under 3.5 MB.');
      return;
    }
    try {
      setUploading(true);
      setError('');
      const reader = new FileReader();
      reader.onloadend = async () => {
        try {
          const result = await profileService.uploadPicture({ image: reader.result });
          setProfile(prev => ({ ...prev, profilePicture: result.profilePicture }));
          updateUser({ profilePicture: result.profilePicture });
          setSuccess('Profile picture updated!');
          clearTimeout(feedbackTimerRef.current);
          feedbackTimerRef.current = setTimeout(() => setSuccess(''), 4000);
        } catch (err) {
          setError(err.message || 'Failed to upload picture.');
        } finally {
          setUploading(false);
        }
      };
      reader.readAsDataURL(file);
    } catch (err) {
      setError(err.message || 'Failed to read image.');
      setUploading(false);
    }
    // Reset input so same file can be re-selected
    e.target.value = '';
  };

  const handleCollegeChange = (e) => {
    const id = e.target.value;
    setForm(prev => ({ ...prev, college: id }));
    setSelectedCollege(colleges.find(c => c._id === id) || null);
    setRollValidation(null);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    // Client-side guard: block if college is being linked/edited and roll number doesn't match
    if (!profile?.college && selectedCollege && rollValidation === false) {
      setError(`Roll number doesn't match the ${selectedCollege.name} format. Expected: ${selectedCollege.exampleFormat}`);
      return;
    }

    try {
      setSaving(true);
      const updates = {
        ...form,
        graduationYear: form.graduationYear ? Number(form.graduationYear) : undefined,
        skills: form.skills.split(',').map(s => s.trim()).filter(Boolean),
        careerInterests: form.careerInterests.split(',').map(s => s.trim()).filter(Boolean),
        linkedin: form.linkedin.trim(),
        // Send college as ObjectId string, or null to clear it
        college: form.college || null,
      };
      if (profile?.college) {
        delete updates.college;
        delete updates.collegeRollNumber;
      }
      const updated = await profileService.update(updates);
      setProfile(updated);
      updateUser(updated);
      // Refresh selected college object from updated profile
      if (updated.college) {
        const found = colleges.find(c => c._id === (updated.college?._id || updated.college));
        setSelectedCollege(found || null);
      } else {
        setSelectedCollege(null);
      }
      setSuccess('Profile updated successfully! Your college alumni will now appear in Find Alumni.');
      clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = setTimeout(() => setSuccess(''), 5000);
    } catch (err) {
      setError(err.message || 'Failed to update profile');
    } finally {
      setSaving(false);
    }
  };

  // Roll number border feedback color
  const rollBorder =
    rollValidation === true  ? '1.5px solid var(--clr-success)' :
    rollValidation === false ? '1.5px solid var(--clr-danger)'  :
    undefined;

  const handleToggle2FA = async (e) => {
    e.preventDefault();
    setError('');
    try {
      const newState = !is2FAEnabled;
      await authService.toggle2FA(newState);
      setIs2FAEnabled(newState);
      setProfile(prev => (prev ? { ...prev, isTwoFactorEnabled: newState } : prev));
      updateUser({ isTwoFactorEnabled: newState });
      setSuccess(`Two-Factor Authentication is now ${newState ? 'enabled' : 'disabled'}.`);
      clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = setTimeout(() => setSuccess(''), 4000);
    } catch (err) {
      setError(err.message || 'Failed to toggle 2FA');
    }
  };

  return (
    <div className="dashboard-layout">
      <Sidebar />
      <main className="dashboard-main fade-in">
        <div className="page-header">
          <h1>My Profile</h1>
          <p>Manage your student profile information.</p>
        </div>

        {/* Feedback banners */}
        {success && (
          <div style={{ background: 'rgba(52,211,153,0.12)', border: '1px solid rgba(52,211,153,0.3)', borderRadius: 'var(--r-md)', padding: '12px 16px', color: 'var(--clr-success)', marginBottom: 'var(--sp-md)', fontWeight: 600 }}>
            ✅ {success}
          </div>
        )}
        {error && (
          <div style={{ background: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.3)', borderRadius: 'var(--r-md)', padding: '12px 16px', color: 'var(--clr-danger)', marginBottom: 'var(--sp-md)' }}>
            {error}
          </div>
        )}

        {loading ? (
          <div style={{ textAlign: 'center', padding: 40 }}><span className="spinner" /> Loading...</div>
        ) : (
          <div className="card" style={{ maxWidth: 620 }}>
            {/* Avatar + name banner */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 20, marginBottom: 28 }}>
              {/* ── Clickable profile picture ───────────────────────────── */}
              <div
                className="avatar-upload-wrapper"
                onClick={() => !uploading && fileInputRef.current?.click()}
                title="Click to change profile picture"
                style={{ cursor: uploading ? 'wait' : 'pointer' }}
              >
                {profile?.profilePicture ? (
                  <img
                    src={profile.profilePicture}
                    alt={profile?.name}
                    className="avatar-upload-img"
                  />
                ) : (
                  <div className="avatar-placeholder" style={{ width: 80, height: 80, fontSize: '2rem' }}>
                    {profile?.name?.[0]?.toUpperCase()}
                  </div>
                )}
                <div className="avatar-edit-overlay">
                  {uploading ? (
                    <span className="spinner" style={{ width: 22, height: 22, borderWidth: 3 }} />
                  ) : (
                    <span style={{ fontSize: '1.4rem' }}>📷</span>
                  )}
                </div>
              </div>
              {/* Hidden file input */}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                style={{ display: 'none' }}
                onChange={handlePictureChange}
              />
              <div>
                <h2 style={{ margin: '0 0 4px' }}>{profile?.name}</h2>
                <p className="text-muted" style={{ margin: 0 }}>{profile?.email}</p>
                <span className="badge badge-ghost" style={{ marginTop: 8, display: 'inline-block' }}>Student</span>
                {profile?.college?.name && (
                  <span style={{ marginLeft: 8, display: 'inline-flex', alignItems: 'center', gap: 4, background: 'var(--clr-primary-glow)', color: 'var(--clr-primary)', padding: '3px 10px', borderRadius: 'var(--r-full)', fontSize: '0.78rem', fontWeight: 700 }}>
                    🏛️ {profile.college.name}
                  </span>
                )}
                <div style={{ marginTop: 8, fontSize: '0.85rem', color: 'var(--clr-text-muted)' }}>
                  Expected Graduation Year: <strong style={{ color: 'var(--clr-text)' }}>{profile?.graduationYear || '---'}</strong>
                </div>
              </div>
            </div>

            <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>

              {/* Full Name */}
              <div className="form-group">
                <label className="form-label">Full Name</label>
                <input type="text" name="name" className="form-input" value={form.name} onChange={handleChange} required />
              </div>

              {/* ── College Section ─────────────────────────────────────────── */}
              <div style={{ background: 'var(--clr-bg-elevated)', borderRadius: 'var(--r-md)', padding: '16px', border: '1px solid var(--clr-border)' }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--clr-text-muted)', marginBottom: 12 }}>
                  🏛️ College & Roll Number
                </div>
                {profile?.college && (
                  <div style={{ fontSize: '0.8rem', color: 'var(--clr-primary)', marginBottom: 12, fontWeight: 600, background: 'var(--clr-primary-glow)', padding: '6px 12px', borderRadius: 6, display: 'inline-block' }}>
                    🔒 College and roll number are locked. Contact admin to change them.
                  </div>
                )}

                {/* College dropdown */}
                <div className="form-group" style={{ marginBottom: 12 }}>
                  <label className="form-label">
                    College
                    <span style={{ marginLeft: 6, fontWeight: 400, color: 'var(--clr-text-muted)', fontSize: '0.8rem' }}>
                      — determines which alumni you see
                    </span>
                  </label>
                  {colleges.length === 0 ? (
                    <input className="form-input" value="No colleges added by admin yet" disabled style={{ opacity: 0.6 }} />
                  ) : (
                    <select className="form-input" value={form.college} onChange={handleCollegeChange} disabled={!!profile?.college} style={{ opacity: profile?.college ? 0.6 : 1 }}>
                      <option value="">— Select your college —</option>
                      {colleges.map(c => (
                        <option key={c._id} value={c._id}>{c.name}</option>
                      ))}
                    </select>
                  )}
                </div>

                {/* College Roll Number */}
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">
                    College Roll Number
                    {selectedCollege && (
                      <span style={{ marginLeft: 8, fontWeight: 400, color: 'var(--clr-text-muted)', fontSize: '0.8rem' }}>
                        Expected format: <code style={{ background: 'var(--clr-bg-card)', padding: '1px 6px', borderRadius: 4, color: 'var(--clr-primary)' }}>{selectedCollege.exampleFormat}</code>
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    name="collegeRollNumber"
                    className="form-input"
                    placeholder={selectedCollege ? selectedCollege.exampleFormat : 'e.g. S20230010237'}
                    value={form.collegeRollNumber}
                    onChange={handleChange}
                    disabled={!!profile?.college}
                    style={{ border: rollBorder, transition: 'border-color 0.2s', opacity: profile?.college ? 0.7 : 1 }}
                  />
                  {rollValidation === true && (
                    <div style={{ fontSize: '0.8rem', color: 'var(--clr-success)', marginTop: 4, fontWeight: 600 }}>✅ Roll number format is valid</div>
                  )}
                  {rollValidation === false && (
                    <div style={{ fontSize: '0.8rem', color: 'var(--clr-danger)', marginTop: 4, fontWeight: 600 }}>
                      ❌ Doesn't match {selectedCollege?.name} pattern.
                      {selectedCollege?.patternDescription && <span style={{ fontWeight: 400, marginLeft: 4 }}>{selectedCollege.patternDescription}</span>}
                    </div>
                  )}
                  {!selectedCollege && (
                    <div style={{ fontSize: '0.78rem', color: 'var(--clr-text-muted)', marginTop: 4 }}>
                      Select a college above to validate your roll number.
                    </div>
                  )}
                </div>
              </div>

              {/* Department */}
              <div className="form-group">
                <label className="form-label">Department / Major</label>
                <input type="text" name="department" className="form-input" value={form.department} disabled style={{ opacity: 0.6 }} placeholder="e.g. Computer Science" />
              </div>

              {/* Expected Graduation Year */}
              <div className="form-group">
                <label className="form-label">Expected Graduation Year</label>
                <input type="number" name="graduationYear" className="form-input" value={form.graduationYear} onChange={handleChange} placeholder="e.g. 2026" min="1950" max="2040" />
              </div>

              {/* Bio */}
              <div className="form-group">
                <label className="form-label">Bio</label>
                <textarea name="bio" className="form-input" rows={4} maxLength={600} value={form.bio} onChange={handleChange} placeholder="Tell alumni a bit about yourself..." />
              </div>

              {/* Skills */}
              <div className="form-group">
                <label className="form-label">Skills <span style={{ fontWeight: 400, color: 'var(--clr-text-muted)' }}>(comma-separated)</span></label>
                <input type="text" name="skills" className="form-input" value={form.skills} onChange={handleChange} placeholder="e.g. JavaScript, React, Python" />
              </div>

              {/* Career Interests */}
              <div className="form-group">
                <label className="form-label">Career Interests <span style={{ fontWeight: 400, color: 'var(--clr-text-muted)' }}>(comma-separated)</span></label>
                <input type="text" name="careerInterests" className="form-input" value={form.careerInterests} onChange={handleChange} placeholder="e.g. Backend Engineering, AI/ML, Product Management" />
              </div>

              {/* LinkedIn */}
              <div className="form-group">
                <label className="form-label">LinkedIn URL</label>
                <input type="url" name="linkedin" className="form-input" value={form.linkedin} onChange={handleChange} placeholder="https://www.linkedin.com/in/your-profile" />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, alignItems: 'center' }}>
                <button 
                  type="button" 
                  className="btn btn-ghost" 
                  style={{ color: 'var(--clr-danger)' }}
                  onClick={async () => {
                    if (window.confirm("WARNING: This will permanently delete your account, applications, and all data. This cannot be undone. Are you sure?")) {
                      try {
                        setSaving(true);
                        await profileService.deleteAccount();
                        clearCsrfToken();
                        localStorage.removeItem('alumni_user');
                        alert("Your account has been deleted.");
                        window.location.href = '/login';
                      } catch (err) {
                        alert("Failed to delete account: " + (err.message || ""));
                        setSaving(false);
                      }
                    }
                  }}
                >
                  Delete Account
                </button>
                <button type="submit" className="btn btn-primary" disabled={saving}>
                  {saving ? 'Saving...' : 'Save Profile Changes'}
                </button>
              </div>
            </form>

            <div style={{ marginTop: '2rem', paddingTop: '1.5rem', borderTop: '1px solid var(--clr-border)' }}>
              <h3 style={{ marginBottom: '1rem' }}>Security Settings</h3>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '1rem', background: 'var(--clr-bg-elevated)', borderRadius: 'var(--r-md)', border: '1px solid var(--clr-border)' }}>
                <div>
                  <h4 style={{ margin: '0 0 4px 0' }}>Two-Factor Authentication (2FA)</h4>
                  <p className="text-muted text-sm" style={{ margin: 0 }}>Add an extra layer of security to your account with Email OTPs.</p>
                </div>
                <button onClick={handleToggle2FA} className={`btn ${is2FAEnabled ? 'btn-danger' : 'btn-primary'}`}>
                  {is2FAEnabled ? 'Disable 2FA' : 'Enable 2FA'}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

export default StudentProfile;
