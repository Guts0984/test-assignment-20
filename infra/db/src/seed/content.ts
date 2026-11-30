import type * as Y from 'yjs';
import { element, textNode } from '@docs/shared/doc/build';
import type { Rng } from './rng';

const WORDS = ['roadmap', 'launch', 'customer', 'review', 'budget', 'sprint', 'design', 'feedback', 'metrics', 'release', 'draft', 'owner', 'risk', 'timeline', 'goal', 'support', 'pricing', 'onboarding', 'quality', 'priority', 'incident', 'summary', 'decision', 'proposal'];
const FIRST = ['Alex', 'Sam', 'Jordan', 'Taylor', 'Riley', 'Casey', 'Morgan', 'Jamie', 'Avery', 'Quinn'];
const LAST = ['Rivera', 'Chen', 'Novak', 'Okafor', 'Silva', 'Haddad', 'Berg', 'Tanaka', 'Moreau', 'Ivanov'];

export const personName = (i: number): string => `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]}`;

export const sentence = (rng: Rng, words = rng.int(4, 9)): string => {
  const w = Array.from({ length: words }, () => rng.pick(WORDS));
  return `${w.join(' ')}.`.replace(/^./, (c) => c.toUpperCase());
};

export const title = (rng: Rng): string => `${rng.pick(WORDS)} ${rng.pick(WORDS)}`.replace(/^./, (c) => c.toUpperCase());

export type BlockKind = 'heading' | 'paragraph' | 'list' | 'code' | 'tasks';

export const makeBlock = (rng: Rng, bid: string, kind: BlockKind): Y.XmlElement => {
  switch (kind) {
    case 'heading':
      return element('heading', { bid, level: rng.int(1, 3) }, [textNode(title(rng))]);
    case 'list':
      return element('bulletList', { bid }, [1, 2, 3].map(() => element('listItem', {}, [element('paragraph', {}, [textNode(sentence(rng, 4))])])));
    case 'tasks':
      return element('taskList', { bid }, [1, 2].map(() => element('taskItem', { checked: rng.chance(0.4) }, [element('paragraph', {}, [textNode(sentence(rng, 3))])])));
    case 'code':
      return element('codeBlock', { bid, language: 'ts' }, [textNode('const answer = 42;')]);
    case 'paragraph':
      return element('paragraph', { bid }, [textNode(sentence(rng, rng.int(8, 20)))]);
  }
};

export const randomKind = (rng: Rng): BlockKind => {
  const r = rng.next();
  if (r < 0.15) return 'heading';
  if (r < 0.75) return 'paragraph';
  if (r < 0.88) return 'list';
  if (r < 0.95) return 'tasks';
  return 'code';
};
