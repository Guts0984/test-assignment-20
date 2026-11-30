'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { restoreSession, signedOut, useSession } from '@/entities/user';
import { getAccessToken, refreshSession } from '@/shared/api';
import { publicEnv } from '@/shared/config';
import { registerOffline } from '@/shared/offline';
import { createSocketManager, SocketContext } from '@/shared/socket';

const makeQueryClient = (): QueryClient =>
  new QueryClient({
    // "always": without a network a query runs and fails at once, so the screens can fall back to what this device kept
    defaultOptions: { queries: { staleTime: 5_000, retry: 1, refetchOnWindowFocus: false, networkMode: 'always' }, mutations: { networkMode: 'always' } },
  });

/** The one realtime connection lives as long as someone is signed in. */
const SocketProvider = ({ children }: { children: ReactNode }) => {
  const session = useSession();
  const socket = useMemo(() => createSocketManager({ path: publicEnv.NEXT_PUBLIC_WS_PATH, getToken: getAccessToken, refreshToken: refreshSession, onSignedOut: signedOut }), []);
  const signedIn = session.status === 'authenticated';
  useEffect(() => {
    if (!signedIn) return undefined;
    socket.start();
    return () => socket.stop();
  }, [signedIn, socket]);
  return <SocketContext.Provider value={socket}>{children}</SocketContext.Provider>;
};

export const Providers = ({ children }: { children: ReactNode }) => {
  const [client] = useState(makeQueryClient);
  useEffect(() => {
    void restoreSession();
    registerOffline();
  }, []);
  return (
    <QueryClientProvider client={client}>
      <SocketProvider>{children}</SocketProvider>
    </QueryClientProvider>
  );
};
