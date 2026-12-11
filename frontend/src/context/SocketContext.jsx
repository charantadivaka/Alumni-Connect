import { createContext, useContext, useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { useAuth } from './AuthContext';
import { api } from '../services/api';

const SocketContext = createContext(null);

export const SocketProvider = ({ children }) => {
  const { user } = useAuth();
  const [socket, setSocket] = useState(null);
  const [onlineUsers, setOnlineUsers] = useState([]);

  const userId = user?._id;

  useEffect(() => {
    if (!userId) {
      setSocket(null);
      setOnlineUsers([]);
      return;
    }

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

    newSocket.on('connect', () => {
      newSocket.emit('user_online', userId);
    });

    newSocket.on('online_users', (users) => {
      setOnlineUsers(users);
    });

    return () => {
      newSocket.disconnect();
      setSocket(null);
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
