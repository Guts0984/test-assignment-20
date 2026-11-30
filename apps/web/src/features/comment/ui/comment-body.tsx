import { parseBody, type Person } from '@/shared/lib';

/** A comment's text: everything is drawn as text, mentions as names. */
export const CommentBody = ({ body, people }: { body: string; people: readonly Person[] }) => (
  <p className="whitespace-pre-wrap break-words">
    {parseBody(body, people).map((p, i) => (p.kind === 'text' ? p.text : <span key={i} data-testid="comment-mention" className="font-medium text-brand">@{p.name}</span>))}
  </p>
);
