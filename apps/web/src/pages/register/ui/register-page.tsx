'use client';

import { RegisterForm, safeNext } from '@/features/auth';
import { useUrlParams } from '@/shared/lib';
import { AuthCard } from '@/shared/ui';

export const RegisterPage = () => (
  <AuthCard title="Create your account">
    <RegisterForm next={safeNext(useUrlParams().get('next'))} />
  </AuthCard>
);
