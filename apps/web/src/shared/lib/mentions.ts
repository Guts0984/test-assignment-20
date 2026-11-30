export type Person = { readonly userId: string; readonly name: string };

/** What is being typed after an "@": the query and how many characters (with the "@") stand before the caret. Undefined when no mention is being typed. */
export const mentionQuery = (before: string): { readonly query: string; readonly length: number } | undefined => {
  const m = /(?:^|[\s(])@([\p{L}\p{N}_.-]*(?: [\p{L}\p{N}_.-]+)?)$/u.exec(before);
  return m ? { query: m[1] ?? '', length: (m[1] ?? '').length + 1 } : undefined;
};

const MAX_SHOWN = 6;

/** People whose name has a word starting with the query, or contains it; best matches first. */
export const matchPeople = <T extends Person>(people: readonly T[], query: string): readonly T[] => {
  const q = query.trim().toLowerCase();
  const rank = (p: T): number => {
    const name = p.name.toLowerCase();
    if (name.startsWith(q)) return 0;
    if (name.split(/\s+/).some((w) => w.startsWith(q))) return 1;
    return name.includes(q) ? 2 : 3;
  };
  return people.filter((p) => rank(p) < 3).toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, MAX_SHOWN);
};

/** A comment is stored with `@{userId}`; people type and read `@Name`. Only the people picked from the list become mentions. */
export const toMentionTokens = (text: string, picked: readonly Person[]): string =>
  picked.toSorted((a, b) => b.name.length - a.name.length).reduce((t, p) => t.split(`@${p.name}`).join(`@{${p.userId}}`), text);

export type BodyPart = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'mention'; readonly name: string };

export const parseBody = (body: string, people: readonly Person[]): readonly BodyPart[] =>
  body.split(/(@\{[0-9a-fA-F-]{36}\})/g).flatMap((part): readonly BodyPart[] => {
    const id = /^@\{(.+)\}$/.exec(part)?.[1]?.toLowerCase();
    if (id) return [{ kind: 'mention', name: people.find((p) => p.userId === id)?.name ?? 'someone' }];
    return part === '' ? [] : [{ kind: 'text', text: part }];
  });
