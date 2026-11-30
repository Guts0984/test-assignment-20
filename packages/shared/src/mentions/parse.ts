import { z } from 'zod';

const uuid = z.uuid();

export type DocMention = { readonly mentionId: string; readonly userId: string };

type PmNode = {
  readonly type?: string;
  readonly attrs?: Readonly<Record<string, unknown>>;
  readonly content?: readonly PmNode[];
};

const isNode = (x: unknown): x is PmNode => typeof x === 'object' && x !== null && !Array.isArray(x);

const mentionAttrs = z.object({ mid: z.string().min(1).max(64), userId: uuid });

/** Mentions in a ProseMirror JSON document: inline atoms `mention{mid, userId}`. Invalid ones are ignored. */
export const parseDocMentions = (doc: unknown): readonly DocMention[] => {
  const out = new Map<string, DocMention>();
  const walk = (n: PmNode): void => {
    if (n.type === 'mention') {
      const a = mentionAttrs.safeParse(n.attrs);
      if (a.success) out.set(a.data.mid, { mentionId: a.data.mid, userId: a.data.userId });
    }
    if (Array.isArray(n.content)) for (const c of n.content) if (isNode(c)) walk(c);
  };
  if (isNode(doc)) walk(doc);
  return [...out.values()];
};

const COMMENT_MENTION = /@\{([0-9a-fA-F-]{36})\}/g;

/** Mentions in a comment body use the token `@{<userId>}`; each distinct user is one mention. */
export const parseCommentMentions = (body: string): readonly string[] => {
  const ids = new Set<string>();
  for (const m of body.matchAll(COMMENT_MENTION)) {
    const id = m[1];
    if (id !== undefined && uuid.safeParse(id).success) ids.add(id.toLowerCase());
  }
  return [...ids];
};

/** Mentions present in `before` but gone in `after` (deleted within the 30-second window). */
export const removedMentions = (before: readonly DocMention[], after: readonly DocMention[]): readonly DocMention[] => {
  const still = new Set(after.map((m) => m.mentionId));
  return before.filter((m) => !still.has(m.mentionId));
};
