import { err, ok, type Result } from '../result/result';
import {
  ALLOWED_MARKS,
  ALLOWED_NODES,
  MARK_DELETE,
  MARK_INSERT,
  MAX_ATTR_STRING,
  MAX_DEPTH,
  NODE_ATTRS,
  SECTION_ATTR,
  isSafeHref,
  type AttrKind,
} from '../doc/schema';
import type { Json, NodeModel } from '../doc/model';
import type { Rejection } from './types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (message: string) => err<Rejection>({ code: 'INVALID_DOCUMENT_SHAPE', message });

const attrOk = (kind: AttrKind, v: Json): boolean => {
  switch (kind) {
    case 'string':
      return typeof v === 'string' && v.length <= MAX_ATTR_STRING;
    case 'int':
      return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1000;
    case 'bool':
      return typeof v === 'boolean';
  }
};

const markOk = (name: string, value: Json): boolean => {
  if (!ALLOWED_MARKS.has(name)) return false;
  if (name === 'link') {
    return typeof value === 'object' && value !== null && !Array.isArray(value) && isSafeHref((value as { href?: unknown }).href);
  }
  if (name === MARK_INSERT || name === MARK_DELETE) {
    const v = value as { sid?: unknown; author?: unknown };
    return typeof value === 'object' && value !== null && typeof v.sid === 'string' && v.sid.length > 0 && v.sid.length <= 64 && typeof v.author === 'string' && v.author.length > 0 && v.author.length <= 64;
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

/** Structure of one top-level block: only known nodes, marks and attributes; safe links; bounded depth. */
export const checkShape = (n: NodeModel, depth = 0, topLevel = true): Result<null, Rejection> => {
  if (depth > MAX_DEPTH) return bad('Document nesting is too deep');
  if (n.kind === 'text') {
    if (topLevel) return bad('Text is not allowed at the top level');
    for (const r of n.runs) {
      if ('__embed' in r.marks) return bad('Embedded objects are not allowed');
      for (const [name, value] of Object.entries(r.marks)) {
        if (!markOk(name, value)) return bad(`Mark "${name}" is not allowed or malformed`);
      }
    }
    return ok(null);
  }
  if (!ALLOWED_NODES.has(n.type)) return bad(`Node "${n.type}" is not allowed`);
  const allowed = NODE_ATTRS[n.type] ?? {};
  for (const [k, v] of Object.entries(n.attrs)) {
    const kind = allowed[k];
    if (kind === undefined) return bad(`Attribute "${k}" is not allowed on "${n.type}"`);
    if (!attrOk(kind, v)) return bad(`Attribute "${k}" has an invalid value`);
    if (k === SECTION_ATTR && !topLevel) return bad('Section ids are only allowed on top-level blocks');
  }
  if (n.type === 'image' && !(typeof n.attrs.fileId === 'string' && UUID.test(n.attrs.fileId))) return bad('Image needs the id of an uploaded file');
  for (const c of n.children) {
    const r = checkShape(c, depth + 1, false);
    if (!r.ok) return r;
  }
  return ok(null);
};
