'use client';

import { useUrlParams } from '@/shared/lib';

import { ResetConfirmForm, ResetRequestForm } from '@/features/auth';
import { AuthCard } from '@/shared/ui';

export const ResetPasswordPage = () => {
  const token = useUrlParams().get('token');
  return token ? (
    <AuthCard title="Choose a new password">
      <ResetConfirmForm token={token} />
    </AuthCard>
  ) : (
    <AuthCard title="Reset your password">
      <ResetRequestForm />
    </AuthCard>
  );
};
