import vm from 'node:vm';

import { isPlainObject, isString } from '../shared/guards.js';

const WORKFLOW_SCRIPT_MAX_LENGTH = 100_000;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_PHASES = 20;
const MAX_PHASE_TITLE_LENGTH = 80;
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const META_DECLARATION = /^export\s+const\s+meta\s*=\s*/;
const IDENTIFIER_START = /[$_\p{ID_Start}]/u;
const IDENTIFIER_PART = /[$\u200c\u200d\p{ID_Continue}]/u;
const LINE_TERMINATOR = /[\r\n\u2028\u2029]/;
const HEX_DIGIT = /^[0-9a-fA-F]$/;
const CONTINUATION_AFTER_META = /^[([.`+\-*/%&|^?!<>:=]/;

export class WorkflowScriptError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WorkflowScriptError';
  }
}

const staticMetaError = () => new WorkflowScriptError('meta must be a plain object literal with static values and fixed keys');

const skipBlank = (source, index) => {
  let position = index;
  while (position < source.length) {
    if (/\s/.test(source[position])) {
      position += 1;
    } else if (source.startsWith('//', position)) {
      while (position < source.length && !LINE_TERMINATOR.test(source[position])) position += 1;
    } else if (source.startsWith('/*', position)) {
      const end = source.indexOf('*/', position + 2);
      if (end === -1) throw new WorkflowScriptError('The script has an unclosed comment');
      position = end + 2;
    } else {
      break;
    }
  }
  return position;
};

const parseEscape = (source, index, allowLineContinuation) => {
  if (index >= source.length) throw staticMetaError();
  const ch = source[index];
  if (ch === '\r') {
    if (!allowLineContinuation) throw staticMetaError();
    return { value: '', next: source[index + 1] === '\n' ? index + 2 : index + 1 };
  }
  if (ch === '\n' || ch === '\u2028' || ch === '\u2029') {
    if (!allowLineContinuation) throw staticMetaError();
    return { value: '', next: index + 1 };
  }
  switch (ch) {
    case 'n': return { value: '\n', next: index + 1 };
    case 'r': return { value: '\r', next: index + 1 };
    case 't': return { value: '\t', next: index + 1 };
    case 'b': return { value: '\b', next: index + 1 };
    case 'f': return { value: '\f', next: index + 1 };
    case 'v': return { value: '\v', next: index + 1 };
    case '0': {
      const following = source[index + 1];
      if (following !== undefined && /[0-9]/.test(following)) throw staticMetaError();
      return { value: '\0', next: index + 1 };
    }
    case 'x': {
      const hex = source.slice(index + 1, index + 3);
      if (hex.length !== 2 || !/^[0-9a-fA-F]{2}$/.test(hex)) throw staticMetaError();
      return { value: String.fromCharCode(Number.parseInt(hex, 16)), next: index + 3 };
    }
    case 'u': {
      if (source[index + 1] === '{') {
        const close = source.indexOf('}', index + 2);
        if (close === -1) throw staticMetaError();
        const hex = source.slice(index + 2, close);
        if (!/^[0-9a-fA-F]+$/.test(hex)) throw staticMetaError();
        const codePoint = Number.parseInt(hex, 16);
        if (codePoint > 0x10ffff) throw staticMetaError();
        return { value: String.fromCodePoint(codePoint), next: close + 1 };
      }
      const hex = source.slice(index + 1, index + 5);
      if (hex.length !== 4 || !/^[0-9a-fA-F]{4}$/.test(hex)) throw staticMetaError();
      return { value: String.fromCharCode(Number.parseInt(hex, 16)), next: index + 5 };
    }
    default:
      if (/[1-9]/.test(ch)) throw staticMetaError();
      return { value: ch, next: index + 1 };
  }
};

const parseQuotedString = (source, start) => {
  const quote = source[start];
  let position = start + 1;
  let value = '';
  while (position < source.length) {
    const ch = source[position];
    if (ch === quote) return { value, next: position + 1 };
    if (ch === '\r' || ch === '\n') throw staticMetaError();
    if (ch === '\\') {
      const escaped = parseEscape(source, position + 1, true);
      value += escaped.value;
      position = escaped.next;
      continue;
    }
    value += ch;
    position += 1;
  }
  throw staticMetaError();
};

const parseTemplateLiteral = (source, start) => {
  let position = start + 1;
  let value = '';
  while (position < source.length) {
    const ch = source[position];
    if (ch === '`') return { value, next: position + 1 };
    if (ch === '$' && source[position + 1] === '{') throw staticMetaError();
    if (ch === '\\') {
      const escaped = parseEscape(source, position + 1, true);
      value += escaped.value;
      position = escaped.next;
      continue;
    }
    if (ch === '\r') {
      value += '\n';
      position += source[position + 1] === '\n' ? 2 : 1;
      continue;
    }
    value += ch;
    position += 1;
  }
  throw staticMetaError();
};

const parseIdentifier = (source, start) => {
  const first = source[start];
  if (!first || !IDENTIFIER_START.test(first)) return null;
  let position = start + 1;
  while (position < source.length && IDENTIFIER_PART.test(source[position])) position += 1;
  return { name: source.slice(start, position), next: position };
};

const parseNumberLiteral = (source, start) => {
  let position = start;
  if (source[position] === '0' && position + 1 < source.length) {
    const prefix = source[position + 1];
    if (prefix === 'x' || prefix === 'X') {
      position += 2;
      const digitsStart = position;
      while (position < source.length && HEX_DIGIT.test(source[position])) position += 1;
      if (position === digitsStart) throw staticMetaError();
      return { value: Number.parseInt(source.slice(digitsStart, position), 16), next: position };
    }
    if (prefix === 'b' || prefix === 'B') {
      position += 2;
      const digitsStart = position;
      while (position < source.length && (source[position] === '0' || source[position] === '1')) position += 1;
      if (position === digitsStart) throw staticMetaError();
      return { value: Number.parseInt(source.slice(digitsStart, position), 2), next: position };
    }
    if (prefix === 'o' || prefix === 'O') {
      position += 2;
      const digitsStart = position;
      while (position < source.length && /[0-7]/.test(source[position])) position += 1;
      if (position === digitsStart) throw staticMetaError();
      return { value: Number.parseInt(source.slice(digitsStart, position), 8), next: position };
    }
  }
  const match = /^(?:(?:0|[1-9][0-9]*)(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/.exec(source.slice(start));
  if (!match) throw staticMetaError();
  const next = start + match[0].length;
  if (next < source.length && IDENTIFIER_START.test(source[next])) throw staticMetaError();
  const parsed = Number(match[0]);
  return { value: Number.isFinite(parsed) ? parsed || 0 : null, next };
};

const parseStaticMetaObject = (source, start) => {
  const parseValue = (index) => {
    const position = skipBlank(source, index);
    if (position >= source.length) throw staticMetaError();
    const ch = source[position];
    if (ch === '{') return parseObject(position);
    if (ch === '[') return parseArray(position);
    if (ch === '"' || ch === "'") return parseQuotedString(source, position);
    if (ch === '`') return parseTemplateLiteral(source, position);
    if (ch === '+' || ch === '-') {
      const sign = ch === '-' ? -1 : 1;
      const operandStart = skipBlank(source, position + 1);
      const digit = source[operandStart];
      if (!digit || !/[0-9.]/.test(digit)) throw staticMetaError();
      const num = parseNumberLiteral(source, operandStart);
      const signed = num.value === null ? null : (sign * num.value) || 0;
      return { value: signed, next: num.next };
    }
    if (/[0-9.]/.test(ch)) return parseNumberLiteral(source, position);
    const ident = parseIdentifier(source, position);
    if (ident) {
      if (ident.name === 'true') return { value: true, next: ident.next };
      if (ident.name === 'false') return { value: false, next: ident.next };
      if (ident.name === 'null') return { value: null, next: ident.next };
      if (ident.name === 'undefined') return { value: undefined, next: ident.next };
    }
    throw staticMetaError();
  };

  const parseArray = (index) => {
    let position = skipBlank(source, index + 1);
    const items = [];
    while (position < source.length) {
      if (source[position] === ']') return { value: items, next: position + 1 };
      if (source[position] === ',') {
        items.push(null);
        position = skipBlank(source, position + 1);
        continue;
      }
      const item = parseValue(position);
      items.push(item.value === undefined ? null : item.value);
      position = skipBlank(source, item.next);
      if (source[position] === ',') {
        position = skipBlank(source, position + 1);
      } else if (source[position] === ']') {
        return { value: items, next: position + 1 };
      } else {
        throw staticMetaError();
      }
    }
    throw staticMetaError();
  };

  const parseObject = (index) => {
    let position = skipBlank(source, index + 1);
    const entries = new Map();
    while (position < source.length) {
      if (source[position] === '}') return { value: Object.fromEntries(entries), next: position + 1 };
      let key;
      const ch = source[position];
      if (ch === '"' || ch === "'") {
        const parsedKey = parseQuotedString(source, position);
        key = parsedKey.value;
        position = parsedKey.next;
      } else if (/[0-9.]/.test(ch)) {
        const parsedKey = parseNumberLiteral(source, position);
        if (parsedKey.value === null) throw staticMetaError();
        key = String(parsedKey.value);
        position = parsedKey.next;
      } else {
        const ident = parseIdentifier(source, position);
        if (!ident) throw staticMetaError();
        key = ident.name;
        position = ident.next;
      }
      position = skipBlank(source, position);
      if (source[position] !== ':') throw staticMetaError();
      const parsedValue = parseValue(position + 1);
      if (key !== '__proto__') {
        if (parsedValue.value === undefined) entries.delete(key);
        else entries.set(key, parsedValue.value);
      }
      position = skipBlank(source, parsedValue.next);
      if (source[position] === ',') {
        position = skipBlank(source, position + 1);
      } else if (source[position] === '}') {
        return { value: Object.fromEntries(entries), next: position + 1 };
      } else {
        throw staticMetaError();
      }
    }
    throw staticMetaError();
  };

  return parseObject(start);
};

const readMeta = (value) => {
  if (!isPlainObject(value)) throw new WorkflowScriptError('meta must be a plain object literal');
  const name = isString(value.name) ? value.name.trim() : '';
  if (!NAME_PATTERN.test(name)) {
    throw new WorkflowScriptError('meta.name is required: lowercase letters, digits and dashes, at most 64 characters, such as audit-routes');
  }
  const description = isString(value.description) ? value.description.trim() : '';
  if (!description) throw new WorkflowScriptError('meta.description is required: one sentence on what the workflow does');
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw new WorkflowScriptError(`meta.description is ${description.length} characters; the limit is ${MAX_DESCRIPTION_LENGTH}`);
  }
  const phases = value.phases === undefined ? [] : value.phases;
  if (!Array.isArray(phases) || phases.length > MAX_PHASES
    || !phases.every((phase) => isString(phase) && phase.trim() && phase.trim().length <= MAX_PHASE_TITLE_LENGTH)) {
    throw new WorkflowScriptError(`meta.phases, when given, is a list of at most ${MAX_PHASES} titles of at most ${MAX_PHASE_TITLE_LENGTH} characters`);
  }
  return { name, description, phases: phases.map((phase) => phase.trim()) };
};

/** The body as the sandbox runs it: an async function, so it can await and return. */
export const wrapWorkflowBody = (body) => `(async () => {\n${body}\n})()`;

/**
 * Splits a workflow script into its `meta` and the body the sandbox runs, and
 * checks that the body compiles. Throws WorkflowScriptError with a message
 * written for the agent that wrote the script.
 */
export const parseWorkflowScript = (source) => {
  if (!isString(source) || !source.trim()) {
    throw new WorkflowScriptError('script is required: export const meta = { name, description, phases } followed by the body');
  }
  if (source.length > WORKFLOW_SCRIPT_MAX_LENGTH) {
    throw new WorkflowScriptError(`script is ${source.length} characters; the limit is ${WORKFLOW_SCRIPT_MAX_LENGTH}`);
  }
  const start = skipBlank(source, 0);
  const declaration = META_DECLARATION.exec(source.slice(start));
  if (!declaration) throw new WorkflowScriptError('The script must start with export const meta = { name, description, phases }');
  const literalStart = skipBlank(source, start + declaration[0].length);
  if (source[literalStart] !== '{') throw new WorkflowScriptError('meta must be a plain object literal');
  const parsedMeta = parseStaticMetaObject(source, literalStart);
  let bodyStart = skipBlank(source, parsedMeta.next);
  if (source[bodyStart] === ';') {
    bodyStart += 1;
  } else if (bodyStart < source.length && CONTINUATION_AFTER_META.test(source.slice(bodyStart))) {
    throw staticMetaError();
  }
  const meta = readMeta(parsedMeta.value);
  const body = source.slice(bodyStart);
  if (/^\s*import\s[\s\S]*?from\s/m.test(body)) {
    throw new WorkflowScriptError('A workflow cannot import modules; the body is plain JavaScript with agent(), parallel(), pipeline(), phase(), log() and args');
  }
  try {
    new vm.Script(wrapWorkflowBody(body), { filename: `${meta.name}.workflow.js` });
  } catch (error) {
    throw new WorkflowScriptError(`The script does not compile: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (const title of findPhaseCalls(body)) {
    if (meta.phases.length > 0 && !meta.phases.includes(title)) {
      throw new WorkflowScriptError(`phase("${title}") is not listed in meta.phases; list every phase title exactly as phase() spells it`);
    }
  }
  return { meta, body };
};

/** Literal phase("...") titles in the body, for the plan the user approves. */
const findPhaseCalls = (body) => {
  const titles = [];
  for (const match of body.matchAll(/\bphase\(\s*(["'`])((?:(?!\1).)+)\1\s*\)/g)) {
    if (!titles.includes(match[2])) titles.push(match[2]);
  }
  return titles;
};

/** The phases the user is shown before a run: meta's list, else the literal phase() calls. */
export const plannedPhases = ({ meta, body }) => (meta.phases.length > 0 ? meta.phases : findPhaseCalls(body));
