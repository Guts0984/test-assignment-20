'use client';

import { createContext, useContext } from 'react';
import type { SocketManager } from './socket-manager';

export const SocketContext = createContext<SocketManager | undefined>(undefined);

export const useSocket = (): SocketManager => {
  const s = useContext(SocketContext);
  if (!s) throw new Error('useSocket needs the socket provider');
  return s;
};
