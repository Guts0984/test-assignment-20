'use client';

import type { Editor } from '@tiptap/react';
import { useReducer, useEffect, useState } from 'react';
import { isSafeHref } from '@docs/shared/doc/schema';
import { AddComment } from '@/features/comment';
import { ProtectSection } from '@/features/protect-section';
import { SuggestToggle } from '@/features/suggest';
import type { Person } from '@/shared/lib';
import { UploadImage } from '@/features/upload-image';
import { Button } from '@/shared/ui';

type Props = { editor: Editor; pageId: string; people: readonly Person[]; onMention: (p: Person) => void; canEdit: boolean; canComment: boolean; isOwner: boolean; suggesting: boolean; suggestLocked: boolean; onSuggesting: (on: boolean) => void; onThread: (id: string) => void };

const Tool = ({ label, active, disabled, onClick, children }: { label: string; active?: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) => (
  <Button variant={active ? 'primary' : 'ghost'} className="min-w-10 px-2" aria-label={label} title={label} aria-pressed={active ?? false} disabled={disabled ?? false} onClick={onClick}>
    {children}
  </Button>
);

export const Toolbar = ({ editor, pageId, people, onMention, canEdit, canComment, isOwner, suggesting, suggestLocked, onSuggesting, onThread }: Props) => {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [link, setLink] = useState<string>();
  const [linkError, setLinkError] = useState(false);
  const [mentions, setMentions] = useState(false);
  useEffect(() => {
    editor.on('transaction', rerender);
    return () => void editor.off('transaction', rerender);
  }, [editor]);
  // formatting and new kinds of blocks are direct edits: while suggesting only text can be proposed
  const run = () => editor.chain().focus();

  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className="flex flex-col gap-1 border-b border-line pb-2"
      // pressing a tool must not take the cursor out of the text
      onMouseDown={(e) => (e.target as HTMLElement).closest('button') && e.preventDefault()}
    >
      <div className="flex items-center gap-1 overflow-x-auto">
        {canEdit ? (
          <>
            <Tool label="Undo" onClick={() => run().undo().run()}>↶</Tool>
            <Tool label="Redo" onClick={() => run().redo().run()}>↷</Tool>
            <Tool label="Bold" active={editor.isActive('bold')} disabled={suggesting} onClick={() => run().toggleBold().run()}><b>B</b></Tool>
            <Tool label="Italic" active={editor.isActive('italic')} disabled={suggesting} onClick={() => run().toggleItalic().run()}><i>I</i></Tool>
            <Tool label="Strikethrough" active={editor.isActive('strike')} disabled={suggesting} onClick={() => run().toggleStrike().run()}><s>S</s></Tool>
            <Tool label="Code" active={editor.isActive('code')} disabled={suggesting} onClick={() => run().toggleCode().run()}>{'</>'}</Tool>
            {[1, 2, 3].map((level) => (
              <Tool key={level} label={`Heading ${level}`} active={editor.isActive('heading', { level })} disabled={suggesting} onClick={() => run().toggleHeading({ level: level as 1 | 2 | 3 }).run()}>H{level}</Tool>
            ))}
            <Tool label="Bulleted list" active={editor.isActive('bulletList')} disabled={suggesting} onClick={() => run().toggleBulletList().run()}>•</Tool>
            <Tool label="Numbered list" active={editor.isActive('orderedList')} disabled={suggesting} onClick={() => run().toggleOrderedList().run()}>1.</Tool>
            <Tool label="Task list" active={editor.isActive('taskList')} disabled={suggesting} onClick={() => run().toggleTaskList().run()}>☑</Tool>
            <Tool label="Quote" active={editor.isActive('blockquote')} disabled={suggesting} onClick={() => run().toggleBlockquote().run()}>❝</Tool>
            <Tool label="Code block" active={editor.isActive('codeBlock')} disabled={suggesting} onClick={() => run().toggleCodeBlock().run()}>{'{}'}</Tool>
            <Tool label="Link" active={editor.isActive('link')} disabled={suggesting} onClick={() => setLink(editor.getAttributes('link').href ?? '')}>🔗</Tool>
            <Tool label="Table" disabled={suggesting} onClick={() => run().insertTable({ rows: 2, cols: 2, withHeaderRow: true }).run()}>▦</Tool>
            <Tool label="Mention someone" onClick={() => setMentions((m) => !m)}>@</Tool>
            {suggesting ? null : <UploadImage pageId={pageId} onUploaded={(fileId) => run().insertContent({ type: 'image', attrs: { fileId, alt: '' } }).run()} />}
          </>
        ) : null}
        {canComment ? <AddComment editor={editor} pageId={pageId} people={people} onCreated={onThread} /> : null}
        {isOwner ? <ProtectSection editor={editor} pageId={pageId} /> : null}
        {canEdit ? <SuggestToggle on={suggesting} disabled={suggestLocked} onChange={onSuggesting} /> : null}
      </div>
      {link !== undefined ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (link === '') {
              run().extendMarkRange('link').unsetLink().run();
              return setLink(undefined);
            }
            if (!isSafeHref(link)) return setLinkError(true);
            run().extendMarkRange('link').setLink({ href: link }).run();
            setLinkError(false);
            setLink(undefined);
          }}
        >
          <input autoFocus aria-label="Link address" placeholder="https://…" value={link} onChange={(e) => { setLink(e.target.value); setLinkError(false); }} aria-invalid={linkError} className="min-h-10 min-w-0 flex-1 rounded-md border border-line bg-surface px-2 text-base" />
          <Button type="submit" variant="primary">Apply</Button>
          <Button onClick={() => setLink(undefined)}>Cancel</Button>
          {linkError ? <span role="alert" className="w-full text-sm text-danger">Use an http, https or mailto address.</span> : null}
        </form>
      ) : null}
      {mentions ? (
        <ul className="flex flex-wrap gap-1" aria-label="People to mention">
          {people.map((m) => (
            <li key={m.userId}>
              <Button onClick={() => { onMention(m); setMentions(false); }}>@{m.name}</Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
};
