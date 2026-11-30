'use client';

import { useUrlParams } from '@/shared/lib';

import { LoginForm } from '@/features/auth';
import { Banner, AuthCard } from '@/shared/ui';

export const LoginPage = () => {
  const params = useUrlParams();
  const next = params.get('next');
  return (
    <AuthCard title="Sign in">
      {params.get('reset') ? <Banner tone="ok">Password changed. Sign in with the new one.</Banner> : null}
      <LoginForm next={next && next.startsWith('/') && !next.startsWith('//') ? next : '/'} />
    </AuthCard>
  );
};
