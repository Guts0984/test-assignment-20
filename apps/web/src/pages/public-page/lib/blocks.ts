import { z } from 'zod';
import type { Json, NodeModel, Run } from '@docs/shared/doc/model';
import { isSafeHref, MARK_DELETE, MARK_INSERT, SUGGESTED_BLOCK_ATTR } from '@docs/shared/doc/schema';

const json: z.ZodType<Json> = z.lazy(() => z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(json), z.record(z.string(), json)]));
const run = z.object({ text: z.string(), marks: z.record(z.string(), json) });
const node: z.ZodType<NodeModel> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('text'), runs: z.array(run) }),
    z.object({ kind: z.literal('element'), type: z.string(), attrs: z.record(z.string(), json), children: z.array(node) }),
  ]),
);

/** The blocks of a shared page. Anything that is not a block is left out rather than trusted. */
export const readPublicBlocks = (content: readonly unknown[]): readonly NodeModel[] =>
  content.flatMap((c) => {
    const parsed = node.safeParse(c);
    return parsed.success ? [parsed.data] : [];
  });

/** A public reader sees the page as it stands: text that is only proposed is not part of it, text proposed for deletion still is. */
export const isProposed = (n: NodeModel): boolean => n.kind === 'element' && SUGGESTED_BLOCK_ATTR in n.attrs;
export const visibleRuns = (runs: readonly Run[]): readonly Run[] =>
  runs.filter((r) => !(MARK_INSERT in r.marks)).map((r) => ({ text: r.text, marks: Object.fromEntries(Object.entries(r.marks).filter(([k]) => k !== MARK_DELETE)) }));

export const hrefOf = (r: Run): string | undefined => {
  const link = r.marks.link;
  const href = typeof link === 'object' && link !== null && !Array.isArray(link) ? (link as { href?: unknown }).href : undefined;
  return isSafeHref(href) ? href : undefined;
};
