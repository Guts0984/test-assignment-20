'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { loginSchema, passwordResetConfirmSchema, passwordResetRequestSchema, registerSchema } from '@docs/shared/schemas/auth';
import { confirmPasswordReset, login, register as registerAccount, requestPasswordReset } from '@/entities/user';
import { applyServerErrors } from '@/shared/lib';
import { rememberNext, withNext } from '../model/next';
import { Banner, Button, Field } from '@/shared/ui';

type FormProps = { next?: string };

export const LoginForm = ({ next = '/' }: FormProps) => {
  const router = useRouter();
  const [formError, setFormError] = useState<string>();
  const { register, handleSubmit, setError, formState: { errors, isSubmitting } } = useForm({ resolver: zodResolver(loginSchema), defaultValues: { email: '', password: '' } });
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={handleSubmit(async (v) => {
        setFormError(undefined);
        try {
          await login(v);
          router.replace(next);
        } catch (e) {
          setFormError(applyServerErrors(setError, e, ['email', 'password']));
        }
      })}
    >
      {formError ? <Banner tone="error">{formError}</Banner> : null}
      <Field label="Email" type="email" autoComplete="email" error={errors.email?.message} {...register('email')} />
      <Field label="Password" type="password" autoComplete="current-password" error={errors.password?.message} {...register('password')} />
      <Button type="submit" variant="primary" busy={isSubmitting}>Sign in</Button>
      <p className="text-sm text-muted">
        <Link className="underline" href={withNext('/register', next)}>Create an account</Link> · <Link className="underline" href="/reset-password">Forgot password?</Link>
      </p>
    </form>
  );
};

export const RegisterForm = ({ next = '/' }: FormProps) => {
  const [sentTo, setSentTo] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const { register, handleSubmit, setError, formState: { errors, isSubmitting } } = useForm({ resolver: zodResolver(registerSchema), defaultValues: { name: '', email: '', password: '' } });
  if (sentTo) return <Banner tone="ok">Check your mail: we sent a link to {sentTo}. Open it to finish creating your account.</Banner>;
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={handleSubmit(async (v) => {
        setFormError(undefined);
        try {
          await registerAccount(v);
          rememberNext(next);
          setSentTo(v.email);
        } catch (e) {
          setFormError(applyServerErrors(setError, e, ['name', 'email', 'password']));
        }
      })}
    >
      {formError ? <Banner tone="error">{formError}</Banner> : null}
      <Field label="Name" autoComplete="name" error={errors.name?.message} {...register('name')} />
      <Field label="Email" type="email" autoComplete="email" error={errors.email?.message} {...register('email')} />
      <Field label="Password" type="password" autoComplete="new-password" hint="At least 10 characters" error={errors.password?.message} {...register('password')} />
      <Button type="submit" variant="primary" busy={isSubmitting}>Create account</Button>
      <p className="text-sm text-muted">Already have an account? <Link className="underline" href={withNext('/login', next)}>Sign in</Link></p>
    </form>
  );
};

export const ResetRequestForm = () => {
  const [sent, setSent] = useState(false);
  const { register, handleSubmit, setError, formState: { errors, isSubmitting } } = useForm({ resolver: zodResolver(passwordResetRequestSchema), defaultValues: { email: '' } });
  if (sent) return <Banner tone="ok">If an account exists for that address, a reset link is on its way.</Banner>;
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={handleSubmit(async (v) => {
        try {
          await requestPasswordReset(v.email);
          setSent(true);
        } catch (e) {
          applyServerErrors(setError, e, ['email']);
        }
      })}
    >
      <Field label="Email" type="email" autoComplete="email" error={errors.email?.message} {...register('email')} />
      <Button type="submit" variant="primary" busy={isSubmitting}>Send reset link</Button>
    </form>
  );
};

export const ResetConfirmForm = ({ token }: { token: string }) => {
  const router = useRouter();
  const [formError, setFormError] = useState<string>();
  const { register, handleSubmit, setError, formState: { errors, isSubmitting } } = useForm({ resolver: zodResolver(passwordResetConfirmSchema), defaultValues: { token, password: '' } });
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={handleSubmit(async (v) => {
        setFormError(undefined);
        try {
          await confirmPasswordReset(v.token, v.password);
          router.replace('/login?reset=1');
        } catch (e) {
          setFormError(applyServerErrors(setError, e, ['password']));
        }
      })}
    >
      {formError ? <Banner tone="error">{formError}</Banner> : null}
      <Field label="New password" type="password" autoComplete="new-password" hint="At least 10 characters" error={errors.password?.message} {...register('password')} />
      <Button type="submit" variant="primary" busy={isSubmitting}>Set new password</Button>
    </form>
  );
};
