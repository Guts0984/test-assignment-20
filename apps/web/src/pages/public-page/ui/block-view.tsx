import type { ReactNode } from 'react';
import type { BlockModel, NodeModel, Run } from '@docs/shared/doc/model';
import { hrefOf, isProposed, visibleRuns } from '../lib/blocks';

const RunView = ({ run }: { run: Run }) => {
  let out: ReactNode = run.text;
  if ('code' in run.marks) out = <code className="rounded bg-canvas px-1">{out}</code>;
  if ('bold' in run.marks) out = <strong>{out}</strong>;
  if ('italic' in run.marks) out = <em>{out}</em>;
  if ('strike' in run.marks) out = <s>{out}</s>;
  const href = hrefOf(run);
  return href ? <a href={href} rel="noopener noreferrer" target="_blank" className="text-brand underline">{out}</a> : <>{out}</>;
};

const str = (n: BlockModel, k: string): string => (typeof n.attrs[k] === 'string' ? n.attrs[k] : '');
const num = (n: BlockModel, k: string): number => (typeof n.attrs[k] === 'number' ? n.attrs[k] : 1);

/** One node of a shared page. Everything from the document is drawn as text nodes; nothing is ever inserted as HTML. */
export const BlockView = ({ node }: { node: NodeModel }) => {
  if (node.kind === 'text') return <>{visibleRuns(node.runs).map((r, i) => <RunView key={i} run={r} />)}</>;
  if (isProposed(node)) return null;
  const kids = node.children.map((c, i) => <BlockView key={i} node={c} />);
  switch (node.type) {
    case 'heading': {
      const level = num(node, 'level');
      if (level === 1) return <h2 className="mt-5 text-2xl font-semibold">{kids}</h2>;
      return level === 2 ? <h3 className="mt-4 text-xl font-semibold">{kids}</h3> : <h4 className="mt-4 text-lg font-semibold">{kids}</h4>;
    }
    case 'bulletList': return <ul className="list-disc pl-6">{kids}</ul>;
    case 'orderedList': return <ol className="list-decimal pl-6" start={num(node, 'start')}>{kids}</ol>;
    case 'listItem': return <li>{kids}</li>;
    case 'taskList': return <ul className="pl-1">{kids}</ul>;
    case 'taskItem': return (
      <li className="flex gap-2">
        <span role="img" aria-label={node.attrs.checked === true ? 'Done' : 'Not done'}>{node.attrs.checked === true ? '☑' : '☐'}</span>
        <div className="min-w-0 flex-1">{kids}</div>
      </li>
    );
    case 'blockquote': return <blockquote className="border-l-2 border-line pl-3 text-muted">{kids}</blockquote>;
    case 'codeBlock': return <pre className="overflow-x-auto rounded bg-canvas p-2"><code>{kids}</code></pre>;
    case 'table': return <div className="my-2 overflow-x-auto"><table className="w-full border-collapse"><tbody>{kids}</tbody></table></div>;
    case 'tableRow': return <tr>{kids}</tr>;
    case 'tableHeader': return <th className="border border-line px-2 py-1 text-left" colSpan={num(node, 'colspan')} rowSpan={num(node, 'rowspan')}>{kids}</th>;
    case 'tableCell': return <td className="border border-line px-2 py-1" colSpan={num(node, 'colspan')} rowSpan={num(node, 'rowspan')}>{kids}</td>;
    case 'horizontalRule': return <hr className="my-4 border-line" />;
    case 'hardBreak': return <br />;
    case 'mention': return <span className="font-medium text-brand">@{str(node, 'label') || 'someone'}</span>;
    case 'image': return <span className="text-sm text-muted">[Picture{str(node, 'alt') ? `: ${str(node, 'alt')}` : ''} — sign in to see it]</span>;
    default: return <p className="my-2">{kids}</p>;
  }
};
