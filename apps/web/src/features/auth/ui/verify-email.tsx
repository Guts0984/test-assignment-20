'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { verifyEmail } from '@/entities/user';
import { failureOf } from '@/shared/api';
import { messageFor } from '@/shared/lib';
import { Banner, Button, Field } from '@/shared/ui';
import { takeNext } from '../model/next';

/** A button, not an automatic request: mail programs open links by themselves and would use the link up. */
export const VerifyEmail = ({ token }: { token: string | null }) => {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [password, setPassword] = useState('');
  const confirm = async (): Promise<void> => {
    if (!token || !password) return;
    setBusy(true);
    setError(undefined);
    try {
      await verifyEmail(token, password);
      router.replace(takeNext());
    } catch (e) {
      setError(failureOf(e).code === 'TOKEN_INVALID' || failureOf(e).code === 'VALIDATION_FAILED' ? 'This link or password is not right. Use the password you chose when you registered.' : messageFor(failureOf(e).code));
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      {!token ? <Banner tone="error">This link is incomplete. Open it again from the mail.</Banner> : null}
      {error ? <Banner tone="error">{error}</Banner> : null}
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
        <Field label="The password you chose" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} hint="Only the person who registered knows it: a link alone does not create the account." />
        <Button type="submit" variant="primary" busy={busy} disabled={!token || !password}>Confirm my email</Button>
      </form>
      <p className="text-sm text-muted"><Link className="underline" href="/register">Ask for a new link</Link> · <Link className="underline" href="/login">Sign in</Link></p>
    </div>
  );
};
