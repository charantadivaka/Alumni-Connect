import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from '../src/context/AuthContext';
import { SocketProvider, useSocket } from '../src/context/SocketContext';
import { VideoCallProvider, useVideoCall } from '../src/context/VideoCallContext';

const mockSocketState = vi.hoisted(() => ({
  socket: null,
  ioMock: vi.fn(),
  apiGetMock: vi.fn(),
  refreshSessionMock: vi.fn(),
  clearCsrfTokenMock: vi.fn(),
  setCsrfTokenMock: vi.fn(),
}));

vi.mock('socket.io-client', () => ({
  io: (...args) => mockSocketState.ioMock(...args),
}));

vi.mock('../src/services/api', () => ({
  api: {
    get: (...args) => mockSocketState.apiGetMock(...args),
  },
  refreshSession: (...args) => mockSocketState.refreshSessionMock(...args),
  clearCsrfToken: (...args) => mockSocketState.clearCsrfTokenMock(...args),
  setCsrfToken: (...args) => mockSocketState.setCsrfTokenMock(...args),
}));

function createMockSocket() {
  const handlers = new Map();
  const ioHandlers = new Map();

  const register = (map, event, fn) => {
    const list = map.get(event) || [];
    list.push(fn);
    map.set(event, list);
  };

  const unregister = (map, event, fn) => {
    if (!fn) {
      map.delete(event);
      return;
    }
    const list = map.get(event) || [];
    map.set(event, list.filter((entry) => entry !== fn));
  };

  return {
    on: vi.fn((event, fn) => register(handlers, event, fn)),
    off: vi.fn((event, fn) => unregister(handlers, event, fn)),
    emit: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    io: {
      on: vi.fn((event, fn) => register(ioHandlers, event, fn)),
      off: vi.fn((event, fn) => unregister(ioHandlers, event, fn)),
    },
    trigger(event, payload) {
      for (const fn of handlers.get(event) || []) {
        fn(payload);
      }
    },
    triggerIo(event, payload) {
      for (const fn of ioHandlers.get(event) || []) {
        fn(payload);
      }
    },
    listenerCount(event) {
      return (handlers.get(event) || []).length;
    },
  };
}

describe('AuthContext stability', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    mockSocketState.refreshSessionMock.mockResolvedValue(false);
    mockSocketState.clearCsrfTokenMock.mockReset();
    mockSocketState.setCsrfTokenMock.mockReset();
  });

  it('clears user and localStorage on 401 verify response and guards null updateUser', async () => {
    localStorage.setItem('alumni_user', JSON.stringify({ _id: 'u1', role: 'student' }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401 }));

    let latestAuth;
    function Probe() {
      latestAuth = useAuth();
      return <div data-testid="state">{latestAuth.loading ? 'loading' : String(latestAuth.user)}</div>;
    }

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('state')).toHaveTextContent('null');
    });

    expect(localStorage.getItem('alumni_user')).toBeNull();

    act(() => {
      latestAuth.updateUser({ name: 'Ignored' });
    });
    expect(latestAuth.user).toBeNull();
    expect(localStorage.getItem('alumni_user')).toBeNull();
  });

  it('preserves cached session when verify encounters a transient network error', async () => {
    localStorage.setItem('alumni_user', JSON.stringify({ _id: 'u1', role: 'student', name: 'Asha' }));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));

    let latestAuth;
    function Probe() {
      latestAuth = useAuth();
      return <div data-testid="state">{latestAuth.loading ? 'loading' : (latestAuth.user?.name || 'null')}</div>;
    }

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('state')).toHaveTextContent('Asha');
    });
    expect(localStorage.getItem('alumni_user')).not.toBeNull();
  });

  it('clears state, storage, and CSRF token in logout finally even if request fails', async () => {
    const fetchMock = vi.fn(async (url) => {
      if (url === '/api/auth/me') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'csrf-123' },
          json: async () => ({ success: true, data: { _id: 'u1', role: 'student', name: 'Asha' } }),
        };
      }
      throw new Error('logout offline');
    });
    vi.stubGlobal('fetch', fetchMock);

    let latestAuth;
    function Probe() {
      latestAuth = useAuth();
      return <div data-testid="user">{latestAuth.user?.name || 'anon'}</div>;
    }

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('user')).toHaveTextContent('Asha');
    });

    await act(async () => {
      await latestAuth.logout();
    });

    expect(mockSocketState.clearCsrfTokenMock).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('alumni_user')).toBeNull();
    expect(latestAuth.user).toBeNull();
  });
});

describe('SocketContext stability', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    mockSocketState.ioMock.mockReset();
    mockSocketState.refreshSessionMock.mockReset();
    mockSocketState.apiGetMock.mockResolvedValue({ token: 'sock-tok' });
  });

  it('refreshes session on connect_error with cooldown and cleans up listeners on unmount', async () => {
    const mockSock = createMockSocket();
    mockSocketState.ioMock.mockReturnValue(mockSock);
    mockSocketState.refreshSessionMock.mockResolvedValue(true);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ success: true, data: { _id: 'user-42', role: 'student' } }),
      })
    );

    let socketCtx;
    function Probe() {
      socketCtx = useSocket();
      return <div data-testid="online">{socketCtx.onlineUsers.join(',')}</div>;
    }

    const view = render(
      <AuthProvider>
        <SocketProvider>
          <Probe />
        </SocketProvider>
      </AuthProvider>
    );

    await waitFor(() => {
      expect(mockSocketState.ioMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      mockSock.trigger('connect');
      mockSock.trigger('online_users', ['user-42', 'alumni-9']);
    });
    expect(mockSock.emit).toHaveBeenCalledWith('user_online', 'user-42');
    expect(screen.getByTestId('online')).toHaveTextContent('user-42,alumni-9');
    expect(socketCtx.isOnline('alumni-9')).toBe(true);

    act(() => {
      mockSock.trigger('presence_delta', { userId: 'alumni-12', online: true });
      mockSock.trigger('presence_delta', { userId: 'alumni-9', online: false });
    });
    expect(socketCtx.isOnline('alumni-12')).toBe(true);
    expect(socketCtx.isOnline('alumni-9')).toBe(false);

    act(() => {
      mockSock.triggerIo('reconnect');
    });
    expect(mockSock.emit).toHaveBeenCalledTimes(2);

    await act(async () => {
      mockSock.trigger('connect_error', new Error('unauthorized'));
      await Promise.resolve();
    });
    expect(mockSocketState.refreshSessionMock).toHaveBeenCalledTimes(1);
    expect(mockSock.connect).toHaveBeenCalledTimes(1);

    // Second connect_error within 10s cooldown should not trigger another refresh
    await act(async () => {
      mockSock.trigger('connect_error', new Error('still unauthorized'));
      await Promise.resolve();
    });
    expect(mockSocketState.refreshSessionMock).toHaveBeenCalledTimes(1);

    view.unmount();
    expect(mockSock.disconnect).toHaveBeenCalledTimes(1);
    expect(mockSock.listenerCount('connect')).toBe(0);
    expect(mockSock.listenerCount('online_users')).toBe(0);
    expect(mockSock.listenerCount('presence_delta')).toBe(0);
    expect(mockSock.listenerCount('connect_error')).toBe(0);
  });
});

describe('VideoCallContext stability', () => {
  let mockSock;
  let lastPc;
  let trackStopSpy;

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    mockSock = createMockSocket();
    mockSocketState.ioMock.mockReset();
    mockSocketState.ioMock.mockReturnValue(mockSock);
    mockSocketState.apiGetMock.mockResolvedValue({ token: 'sock-tok' });
    trackStopSpy = vi.fn();

    class FakeMediaStream {
      constructor(tracks = [{ kind: 'video', enabled: true, stop: trackStopSpy }]) {
        this.id = 'stream-1';
        this._tracks = tracks;
      }
      getTracks() {
        return this._tracks;
      }
      getVideoTracks() {
        return this._tracks.filter((t) => t.kind === 'video');
      }
      getAudioTracks() {
        return this._tracks.filter((t) => t.kind === 'audio');
      }
    }

    class FakeRTCPeerConnection {
      constructor() {
        this.connectionState = 'new';
        this.onicecandidate = null;
        this.ontrack = null;
        this.onconnectionstatechange = null;
        this.addTrack = vi.fn();
        this.close = vi.fn(() => {
          this.connectionState = 'closed';
        });
        this.setRemoteDescription = vi.fn().mockResolvedValue(undefined);
        this.createAnswer = vi.fn().mockResolvedValue({ type: 'answer', sdp: 'v=0' });
        this.setLocalDescription = vi.fn(async () => {
          this.onicecandidate?.({ candidate: { candidate: 'cand-1' } });
        });
        lastPc = this;
      }
    }

    vi.stubGlobal('MediaStream', FakeMediaStream);
    vi.stubGlobal('RTCPeerConnection', FakeRTCPeerConnection);
    vi.stubGlobal('RTCSessionDescription', function (desc) {
      return desc;
    });
    vi.stubGlobal('RTCIceCandidate', function (cand) {
      return cand;
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(new FakeMediaStream()),
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ success: true, data: { _id: 'student-1', role: 'student' } }),
      })
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('orders answer_call before buffered ICE candidates, tolerates transient disconnect, and cleans up on unmount', async () => {
    let callCtx;
    function Probe() {
      callCtx = useVideoCall();
      return <div data-testid="call-status">{callCtx.callStatus}</div>;
    }

    const view = render(
      <AuthProvider>
        <SocketProvider>
          <VideoCallProvider>
            <Probe />
          </VideoCallProvider>
        </SocketProvider>
      </AuthProvider>
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockSocketState.ioMock).toHaveBeenCalledTimes(1);

    act(() => {
      mockSock.trigger('incoming_call', {
        signal: { type: 'offer', sdp: 'offer-sdp' },
        from: 'alumni-7',
        callerSocket: 'sock-alumni-7',
        callerName: 'Dr. Rao',
        sessionId: 'sess-1',
        sessionType: 'video',
      });
    });

    expect(screen.getByTestId('call-status')).toHaveTextContent('incoming');

    await act(async () => {
      await callCtx.answerCall();
    });

    const emitOrder = mockSock.emit.mock.calls.map(([event, payload]) => ({ event, payload }));
    const answerIdx = emitOrder.findIndex((c) => c.event === 'answer_call');
    const iceIdx = emitOrder.findIndex((c) => c.event === 'ice_candidate');

    expect(answerIdx).toBeGreaterThan(-1);
    expect(iceIdx).toBeGreaterThan(answerIdx);
    expect(emitOrder[answerIdx].payload).toMatchObject({ to: 'sock-alumni-7' });
    expect(emitOrder[iceIdx].payload).toEqual({
      to: 'sock-alumni-7',
      candidate: { candidate: 'cand-1' },
    });

    // Brief disconnect recovers back to connected within 8s grace window
    act(() => {
      lastPc.connectionState = 'disconnected';
      lastPc.onconnectionstatechange();
    });
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(screen.getByTestId('call-status')).toHaveTextContent('active');

    act(() => {
      lastPc.connectionState = 'connected';
      lastPc.onconnectionstatechange();
    });
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.getByTestId('call-status')).toHaveTextContent('active');

    // Unmount while active emits end_call and stops local media tracks
    view.unmount();
    expect(mockSock.emit).toHaveBeenCalledWith('end_call', { to: 'sock-alumni-7' });
    expect(trackStopSpy).toHaveBeenCalled();
  });
});
