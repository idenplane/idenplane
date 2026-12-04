/**
 * A small regular-expression engine whose running time is linear in the
 * text, whatever the pattern: Thompson's construction, run as a set of NFA
 * states (as RE2 does). Nothing backtracks, so a pattern such as `(a+)+b`
 * or `a*a*a*b` cannot stall the event loop (ReDoS), and no timeout is
 * needed. Used where an administrator's pattern runs on text someone else
 * controls: identity provider claims.
 *
 * A pattern always matches the whole value (as Java's `Pattern.matches`,
 * which Keycloak uses). The syntax is a subset of JavaScript's:
 * - literals, `.` (any character but a line break), `\d \D \w \W \s \S`,
 *   `\t \n \r \f \v`, and `\` before any punctuation;
 * - classes `[a-z0-9_]`, `[^,]`, with the escapes above;
 * - groups `( )` and `(?: )`, alternation `|`;
 * - quantifiers `* + ?` and `{n}`, `{n,}`, `{n,m}` (n, m ≤ 100), each
 *   optionally lazy (`*?`: the same, since only whether it matches counts);
 * - `^` at the start and `$` at the end, which change nothing.
 * Backreferences, lookarounds, named groups, word boundaries, flags and
 * `\u`/`\x`/`\p` escapes are refused with a message saying so.
 *
 * Limits: the pattern is at most {@link MAX_LINEAR_PATTERN_LENGTH}
 * characters and compiles to at most {@link MAX_LINEAR_STATES} states, so
 * one value costs at most its length × that many steps.
 */

export const MAX_LINEAR_PATTERN_LENGTH = 256;
export const MAX_LINEAR_STATES = 256;
const MAX_REPEAT = 100;

type CharTest = (c: number) => boolean;

type Node =
  | { kind: 'char'; test: CharTest }
  | { kind: 'empty' }
  | { kind: 'seq'; items: Node[] }
  | { kind: 'alt'; options: Node[] }
  | { kind: 'repeat'; node: Node; min: number; max: number };

class PatternError extends Error {}

const DIGIT: CharTest = (c) => c >= 48 && c <= 57;
const WORD: CharTest = (c) =>
  DIGIT(c) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
/** JavaScript's `\s`. */
const SPACE: CharTest = (c) =>
  (c >= 9 && c <= 13) ||
  c === 32 ||
  c === 0xa0 ||
  c === 0x1680 ||
  (c >= 0x2000 && c <= 0x200a) ||
  c === 0x2028 ||
  c === 0x2029 ||
  c === 0x202f ||
  c === 0x205f ||
  c === 0x3000 ||
  c === 0xfeff;
const LINE_BREAK: CharTest = (c) =>
  c === 10 || c === 13 || c === 0x2028 || c === 0x2029;
const not =
  (t: CharTest): CharTest =>
  (c) =>
    !t(c);

const CONTROL_ESCAPES: Record<string, number> = {
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
};
const CLASS_ESCAPES: Record<string, CharTest> = {
  d: DIGIT,
  D: not(DIGIT),
  w: WORD,
  W: not(WORD),
  s: SPACE,
  S: not(SPACE),
};

const QUANTIFIER = /^\{(\d+)(,(\d*))?\}/;

class Parser {
  private i = 0;

  constructor(private readonly src: string) {}

  parse(): Node {
    const node = this.alternation();
    if (this.i < this.src.length) {
      throw new PatternError(`unmatched ")" at position ${this.i}`);
    }
    return node;
  }

  private alternation(): Node {
    const options = [this.sequence()];
    while (this.src[this.i] === '|') {
      this.i++;
      options.push(this.sequence());
    }
    return options.length === 1 ? options[0] : { kind: 'alt', options };
  }

  private sequence(): Node {
    const items: Node[] = [];
    while (
      this.i < this.src.length &&
      this.src[this.i] !== '|' &&
      this.src[this.i] !== ')'
    ) {
      items.push(this.repeat());
    }
    return { kind: 'seq', items };
  }

  private repeat(): Node {
    const anchor = this.src[this.i] === '^' || this.src[this.i] === '$';
    let node = this.atom();
    let quantified = false;
    for (;;) {
      const ch = this.src[this.i];
      let min: number;
      let max: number;
      if (ch === '*' || ch === '+' || ch === '?') {
        this.i++;
        min = ch === '+' ? 1 : 0;
        max = ch === '?' ? 1 : Infinity;
      } else if (ch === '{' && QUANTIFIER.test(this.src.slice(this.i))) {
        const m = QUANTIFIER.exec(this.src.slice(this.i))!;
        this.i += m[0].length;
        min = Number(m[1]);
        max = m[2] === undefined ? min : m[3] === '' ? Infinity : Number(m[3]);
        if (min > MAX_REPEAT || (max !== Infinity && max > MAX_REPEAT)) {
          throw new PatternError(`a repetition count is above ${MAX_REPEAT}`);
        }
        if (max < min) {
          throw new PatternError('a repetition range is out of order');
        }
      } else {
        return node;
      }
      if (quantified || anchor) {
        throw new PatternError('nothing to repeat');
      }
      quantified = true;
      if (this.src[this.i] === '?') this.i++; // lazy: same result
      node = { kind: 'repeat', node, min, max };
    }
  }

  private atom(): Node {
    const src = this.src;
    const ch = src[this.i];
    switch (ch) {
      case '(': {
        if (src.startsWith('(?:', this.i)) {
          this.i += 3;
        } else if (src[this.i + 1] === '?') {
          throw new PatternError(
            'lookarounds, named groups and flags are not supported',
          );
        } else {
          this.i++;
        }
        const node = this.alternation();
        if (src[this.i] !== ')') throw new PatternError('missing ")"');
        this.i++;
        return node;
      }
      case '[':
        return { kind: 'char', test: this.charClass() };
      case '.':
        this.i++;
        return { kind: 'char', test: not(LINE_BREAK) };
      case '\\': {
        const escape = this.escape(false);
        return {
          kind: 'char',
          test:
            typeof escape === 'number' ? (c: number) => c === escape : escape,
        };
      }
      case '^':
        if (this.i !== 0) {
          throw new PatternError('"^" is only accepted at the start');
        }
        this.i++;
        return { kind: 'empty' };
      case '$':
        if (this.i !== src.length - 1) {
          throw new PatternError('"$" is only accepted at the end');
        }
        this.i++;
        return { kind: 'empty' };
      case '*':
      case '+':
      case '?':
        throw new PatternError('nothing to repeat');
      case '{':
        if (QUANTIFIER.test(src.slice(this.i))) {
          throw new PatternError('nothing to repeat');
        }
        break;
    }
    const code = src.codePointAt(this.i)!;
    this.i += code > 0xffff ? 2 : 1;
    return { kind: 'char', test: (c) => c === code };
  }

  /** After a `\`: a single character's code, or a class's test. */
  private escape(inClass: boolean): number | CharTest {
    this.i++;
    const ch = this.src[this.i];
    if (ch === undefined) throw new PatternError('"\\" at the end');
    this.i++;
    if (Object.hasOwn(CLASS_ESCAPES, ch)) return CLASS_ESCAPES[ch];
    if (Object.hasOwn(CONTROL_ESCAPES, ch)) return CONTROL_ESCAPES[ch];
    if (/[A-Za-z0-9]/.test(ch)) {
      throw new PatternError(
        `"\\${ch}" is not supported${inClass ? ' in a class' : ''}`,
      );
    }
    return ch.codePointAt(0)!;
  }

  private charClass(): CharTest {
    const src = this.src;
    this.i++; // [
    const negate = src[this.i] === '^';
    if (negate) this.i++;
    const tests: CharTest[] = [];
    while (src[this.i] !== ']') {
      if (this.i >= src.length) throw new PatternError('missing "]"');
      const low = this.classAtom();
      if (
        typeof low === 'number' &&
        src[this.i] === '-' &&
        src[this.i + 1] !== ']' &&
        this.i + 1 < src.length
      ) {
        this.i++; // -
        const high = this.classAtom();
        if (typeof high !== 'number') {
          throw new PatternError('a class range must end in a character');
        }
        if (high < low) {
          throw new PatternError('a class range is out of order');
        }
        tests.push((c) => c >= low && c <= high);
      } else if (typeof low === 'number') {
        tests.push((c) => c === low);
      } else {
        tests.push(low);
      }
    }
    this.i++; // ]
    return (c) => negate !== tests.some((t) => t(c));
  }

  private classAtom(): number | CharTest {
    if (this.src[this.i] === '\\') return this.escape(true);
    const code = this.src.codePointAt(this.i)!;
    this.i += code > 0xffff ? 2 : 1;
    return code;
  }
}

/** A compiled NFA: `c` reads a character, `s` splits, `e` is empty. */
interface State {
  k: 'c' | 's' | 'e' | 'm';
  t?: CharTest;
  o: number;
  o2: number;
}

type Hole = [state: number, slot: 'o' | 'o2'];

interface Fragment {
  start: number;
  holes: Hole[];
}

class Compiler {
  readonly states: State[] = [];

  private add(state: State): number {
    if (this.states.length >= MAX_LINEAR_STATES) {
      throw new PatternError(
        'the regular expression is too complex (use fewer or smaller repetitions)',
      );
    }
    this.states.push(state);
    return this.states.length - 1;
  }

  patch(holes: Hole[], target: number): void {
    for (const [state, slot] of holes) this.states[state][slot] = target;
  }

  compile(node: Node): Fragment {
    switch (node.kind) {
      case 'char': {
        const s = this.add({ k: 'c', t: node.test, o: -1, o2: -1 });
        return { start: s, holes: [[s, 'o']] };
      }
      case 'empty': {
        const s = this.add({ k: 'e', o: -1, o2: -1 });
        return { start: s, holes: [[s, 'o']] };
      }
      case 'seq': {
        if (node.items.length === 0) return this.compile({ kind: 'empty' });
        let frag = this.compile(node.items[0]);
        for (const item of node.items.slice(1)) {
          const next = this.compile(item);
          this.patch(frag.holes, next.start);
          frag = { start: frag.start, holes: next.holes };
        }
        return frag;
      }
      case 'alt': {
        const frags = node.options.map((o) => this.compile(o));
        let start = frags[frags.length - 1].start;
        for (let k = frags.length - 2; k >= 0; k--) {
          start = this.add({ k: 's', o: frags[k].start, o2: start });
        }
        return { start, holes: frags.flatMap((f) => f.holes) };
      }
      case 'repeat': {
        // `x{2,4}` is `xx` then `x?x?`; `x{2,}` is `xx` then `x*`.
        const parts: Fragment[] = [];
        for (let k = 0; k < node.min; k++) parts.push(this.compile(node.node));
        if (node.max === Infinity) {
          const body = this.compile(node.node);
          const s = this.add({ k: 's', o: body.start, o2: -1 });
          this.patch(body.holes, s);
          parts.push({ start: s, holes: [[s, 'o2']] });
        } else {
          for (let k = node.min; k < node.max; k++) {
            const body = this.compile(node.node);
            const s = this.add({ k: 's', o: body.start, o2: -1 });
            parts.push({ start: s, holes: [...body.holes, [s, 'o2']] });
          }
        }
        if (parts.length === 0) return this.compile({ kind: 'empty' });
        let frag = parts[0];
        for (const next of parts.slice(1)) {
          this.patch(frag.holes, next.start);
          frag = { start: frag.start, holes: next.holes };
        }
        return frag;
      }
    }
  }
}

/** A compiled pattern: whether a value matches it in full. */
export type LinearRegex = (value: string) => boolean;

/** Compiles `pattern`, or says why it is not accepted. */
export function compileLinearRegex(
  pattern: string,
): { ok: true; test: LinearRegex } | { ok: false; error: string } {
  if (pattern.length > MAX_LINEAR_PATTERN_LENGTH) {
    return {
      ok: false,
      error: `the regular expression is longer than ${MAX_LINEAR_PATTERN_LENGTH} characters`,
    };
  }
  let states: State[];
  let start: number;
  try {
    const compiler = new Compiler();
    const frag = compiler.compile(new Parser(pattern).parse());
    states = compiler.states;
    // The match state is not counted against the limit.
    states.push({ k: 'm', o: -1, o2: -1 });
    compiler.patch(frag.holes, states.length - 1);
    start = frag.start;
  } catch (err) {
    if (err instanceof PatternError) {
      return { ok: false, error: `invalid regular expression: ${err.message}` };
    }
    throw err;
  }

  const marks = new Int32Array(states.length);
  let generation = 0;
  const addClosure = (list: number[], from: number) => {
    const stack = [from];
    while (stack.length > 0) {
      const s = stack.pop()!;
      if (s < 0 || marks[s] === generation) continue;
      marks[s] = generation;
      const state = states[s];
      if (state.k === 's') stack.push(state.o2, state.o);
      else if (state.k === 'e') stack.push(state.o);
      else list.push(s);
    }
  };

  const test: LinearRegex = (value) => {
    if (generation > 1_000_000_000) {
      marks.fill(0);
      generation = 0;
    }
    generation++;
    let current: number[] = [];
    addClosure(current, start);
    for (const ch of value) {
      if (current.length === 0) return false;
      const code = ch.codePointAt(0)!;
      generation++;
      const next: number[] = [];
      for (const s of current) {
        const state = states[s];
        if (state.k === 'c' && state.t!(code)) addClosure(next, state.o);
      }
      current = next;
    }
    return current.some((s) => states[s].k === 'm');
  };
  return { ok: true, test };
}

/** Why `pattern` is not accepted, or null. */
export function linearRegexProblem(pattern: string): string | null {
  const compiled = compileLinearRegex(pattern);
  return compiled.ok ? null : compiled.error;
}
