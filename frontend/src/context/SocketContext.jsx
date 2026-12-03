import { createContext, useContext, useEffect, useState, useRef } from 'react';
import { io } from 'socket.io-client';
import { useAuth } from './AuthContext';

const SocketContext = createContext(null);

export const SocketProvider = ({ children }) => {
  const { user } = useAuth();
  const [socket, setSocket] = useState(null);
  const [onlineUsers, setOnlineUsers] = useState([]);

  const userId = user?._id;

  useEffect(() => {
    if (!userId) {
      setSocket(prev => {
        if (prev) prev.disconnect();
        return null;
      });
      setOnlineUsers([]);
      return;
    }

    // Connect to server (Vite/Nginx proxy handles '/' in dev & Docker; set VITE_SOCKET_URL on split hosting like Vercel+Render)
    const socketUrl = import.meta.env.VITE_SOCKET_URL || '/';
    const newSocket = io(socketUrl, { withCredentials: true });
    setSocket(newSocket);

    newSocket.on('connect', () => {
      newSocket.emit('user_online', userId);
    });

    // Re-register as online after a reconnect (e.g. after a network drop)
    newSocket.on('reconnect', () => {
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

  const isOnline = (userId) => onlineUsers.includes(userId);

  return (
    <SocketContext.Provider value={{ socket, onlineUsers, isOnline }}>
      {children}
    </SocketContext.Provider>
  );
};

export const useSocket = () => useContext(SocketContext);
