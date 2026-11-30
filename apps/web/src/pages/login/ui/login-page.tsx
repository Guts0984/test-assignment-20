'use client';

import { LoginForm, safeNext } from '@/features/auth';
import { useUrlParams } from '@/shared/lib';
import { AuthCard, Banner } from '@/shared/ui';

export const LoginPage = () => {
  const params = useUrlParams();
  return (
    <AuthCard title="Sign in">
      {params.get('reset') ? <Banner tone="ok">Password changed. Sign in with the new one.</Banner> : null}
      <LoginForm next={safeNext(params.get('next'))} />
    </AuthCard>
  );
};
