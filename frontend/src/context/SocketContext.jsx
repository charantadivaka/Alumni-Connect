import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { useAuth } from './AuthContext';
import { api, refreshSession } from '../services/api';

const SocketContext = createContext(null);

export const SocketProvider = ({ children }) => {
  const { user } = useAuth();
  const [socket, setSocket] = useState(null);
  const [onlineUsers, setOnlineUsers] = useState([]);
  const lastRefreshRef = useRef(0);

  const userId = user?._id;

  useEffect(() => {
    if (!userId) {
      setSocket(null);
      setOnlineUsers([]);
      return;
    }

    let isActive = true;
    let refreshing = false;

    // Connect to server (Vite/Nginx proxy handles '/' in dev & Docker; set VITE_SOCKET_URL on split hosting like Vercel+Render)
    const socketUrl = import.meta.env.VITE_SOCKET_URL || '/';
    const newSocket = io(socketUrl, {
      withCredentials: true,
      auth: async (cb) => {
        try {
          const data = await api.get('/auth/socket-token');
          cb(data?.token ? { token: data.token } : {});
        } catch {
          // Fallback to cookie-based handshake when same-origin
          cb({});
        }
      },
    });
    setSocket(newSocket);

    const handleConnect = () => {
      if (!isActive) return;
      newSocket.emit('user_online', userId);
    };

    const handleOnlineUsers = (users) => {
      if (!isActive) return;
      setOnlineUsers(Array.isArray(users) ? users : []);
    };

    const handlePresenceDelta = ({ userId: targetId, online } = {}) => {
      if (!isActive || !targetId) return;
      setOnlineUsers(prev => {
        if (online) return prev.includes(targetId) ? prev : [...prev, targetId];
        return prev.filter(id => id !== targetId);
      });
    };

    const handleConnectError = async () => {
      if (!isActive || refreshing) return;
      const now = Date.now();
      if (now - lastRefreshRef.current < 10000) return;

      refreshing = true;
      lastRefreshRef.current = now;
      try {
        const refreshed = await refreshSession();
        if (refreshed && isActive) {
          newSocket.connect();
        }
      } finally {
        refreshing = false;
      }
    };

    newSocket.on('connect', handleConnect);
    newSocket.io?.on?.('reconnect', handleConnect);
    newSocket.on('online_users', handleOnlineUsers);
    newSocket.on('presence_delta', handlePresenceDelta);
    newSocket.on('connect_error', handleConnectError);

    return () => {
      isActive = false;
      newSocket.off('connect', handleConnect);
      newSocket.io?.off?.('reconnect', handleConnect);
      newSocket.off('online_users', handleOnlineUsers);
      newSocket.off('presence_delta', handlePresenceDelta);
      newSocket.off('connect_error', handleConnectError);
      newSocket.disconnect();
      setSocket(null);
      setOnlineUsers([]);
    };
  }, [userId]);

  const isOnline = (id) => onlineUsers.includes(id);

  return (
    <SocketContext.Provider value={{ socket, onlineUsers, isOnline }}>
      {children}
    </SocketContext.Provider>
  );
};

export const useSocket = () => useContext(SocketContext);
