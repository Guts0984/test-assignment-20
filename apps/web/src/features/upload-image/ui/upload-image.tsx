'use client';

import { useRef, useState } from 'react';
import { authFetch, failureOf } from '@/shared/api';
import { messageFor } from '@/shared/lib';
import { Button } from '@/shared/ui';

const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Uploads one picture to this page and hands back its file id; the document only ever stores that id. */
export const UploadImage = ({ pageId, onUploaded }: { pageId: string; onUploaded: (fileId: string) => void }) => {
  const input = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<string>();
  const upload = async (file: File): Promise<void> => {
    setMessage(undefined);
    if (!TYPES.includes(file.type)) return setMessage('Choose a PNG, JPEG, GIF or WebP picture.');
    const res = await authFetch(new Request(`/api/pages/${pageId}/files`, { method: 'POST', credentials: 'include', headers: { 'content-type': file.type }, body: file })).catch(() => undefined);
    if (!res) return setMessage('The picture could not be sent. Check your connection.');
    if (res.ok) return onUploaded(((await res.json()) as { id: string }).id);
    setMessage(messageFor(failureOf(await res.json().catch(() => undefined)).code));
  };
  return (
    <>
      <Button title="Insert a picture" onClick={() => input.current?.click()}>🖼 Image</Button>
      <input ref={input} type="file" accept={TYPES.join(',')} hidden aria-label="Choose picture" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} />
      {message ? <span role="alert" className="text-xs text-danger">{message}</span> : null}
    </>
  );
};
