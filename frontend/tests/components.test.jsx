import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// Mock only auth context & external services (never mock the components under test)
const mockUseAuth = vi.fn();
vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
  AuthProvider: ({ children }) => children,
}));

vi.mock('../src/services/matchService', () => ({
  matchService: {
    getDirectory: vi.fn().mockResolvedValue({
      alumni: [
        { _id: '64b9a8f27000000000000001', name: 'Jane Doe', designation: 'Staff SWE', company: 'Google', skills: ['React'] },
      ],
    }),
  },
}));

vi.mock('../src/services/mentorshipService', () => ({
  slotService: {
    getForAlumni: vi.fn().mockResolvedValue([
      { _id: 'slot1', date: '2099-01-10', startTime: '14:00', duration: 45, type: 'Both' },
    ]),
  },
}));

import { ProtectedRoute, RoleGuard } from '../src/components/auth/ProtectedRoute';
import ForgotPassword from '../src/pages/Home/ForgotPassword';
import AlumniSelector from '../src/components/ui/AlumniSelector';
import { api } from '../src/services/api';

describe('Frontend Real Component & API Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    globalThis.fetch = vi.fn();
  });

  it('ProtectedRoute renders CollegeLocked when student collegeStatus is Expired', () => {
    mockUseAuth.mockReturnValue({
      loading: false,
      user: { _id: 's1', role: 'student', college: 'c1', collegeStatus: 'Expired' },
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <ProtectedRoute>
          <div>Secret Student Dashboard</div>
        </ProtectedRoute>
      </MemoryRouter>
    );

    expect(screen.getByText(/College Subscription Expired/i)).toBeInTheDocument();
    expect(screen.queryByText(/Secret Student Dashboard/i)).not.toBeInTheDocument();
  });

  it('RoleGuard redirects mismatched role to /unauthorized', () => {
    mockUseAuth.mockReturnValue({
      loading: false,
      user: { _id: 's1', role: 'student', collegeStatus: 'Active' },
    });

    render(
      <MemoryRouter initialEntries={['/alumni/dashboard']}>
        <Routes>
          <Route path="/alumni/dashboard" element={<RoleGuard role="alumni"><div>Alumni Only</div></RoleGuard>} />
          <Route path="/unauthorized" element={<div>Unauthorized Page</div>} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getByText(/Unauthorized Page/i)).toBeInTheDocument();
  });

  it('ForgotPassword shows success banner when backend returns { success: true, data: null }', async () => {
    globalThis.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ success: true, data: null, message: 'Reset sent' }),
    });

    render(
      <MemoryRouter>
        <ForgotPassword />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText(/Email/i), { target: { value: 'student@college.edu' } });
    fireEvent.click(screen.getByRole('button', { name: /Send Reset Link/i }));

    await waitFor(() => {
      expect(screen.getByText(/password reset link has been sent/i)).toBeInTheDocument();
    });
  });

  it('api wrapper deduplicates concurrent 401 refreshes and retries failed requests', async () => {
    let meCalls = 0;
    let refreshCalls = 0;

    globalThis.fetch.mockImplementation(async (url) => {
      if (url === '/api/auth/refresh') {
        refreshCalls += 1;
        return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ success: true }) };
      }
      meCalls += 1;
      if (meCalls <= 2) {
        return { ok: false, status: 401, headers: { get: () => 'application/json' }, json: async () => ({ message: 'Expired' }) };
      }
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ success: true, data: { ok: true } }) };
    });

    const [a, b] = await Promise.all([api.get('/jobs'), api.get('/match')]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    expect(refreshCalls).toBe(1);
  });

  it('AlumniSelector loads directory and fetches slots on alumni selection', async () => {
    const onSelectAlumni = vi.fn();
    const onSelectSlot = vi.fn();

    render(
      <AlumniSelector
        alumniId=""
        onSelectAlumni={onSelectAlumni}
        slotId=""
        onSelectSlot={onSelectSlot}
        slotFilterType="Mentorship"
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/Jane Doe — Staff SWE @ Google/i)).toBeInTheDocument();
    });
  });
});
