'use client';

import { VerifyEmail } from '@/features/auth';
import { useUrlParams } from '@/shared/lib';
import { AuthCard } from '@/shared/ui';

export const VerifyEmailPage = () => (
  <AuthCard title="Confirm your email">
    <VerifyEmail token={useUrlParams().get('token')} />
  </AuthCard>
);
