'use client';

import { RegisterForm } from '@/features/auth';
import { AuthCard } from '@/shared/ui';

export const RegisterPage = () => (
  <AuthCard title="Create your account">
    <RegisterForm />
  </AuthCard>
);
