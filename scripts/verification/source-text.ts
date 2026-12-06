// Source scanning for the verification gate.
//
// The gate must never accept a declaration that does not execute. A commented
// out test is still text, a string that contains test source is not a test, and
// `test.skip`/`test.todo`/`{ skip: true }` declare an intention not to run.
// Pure functions: no filesystem access.

/** One `test(...)` declaration found in a source text. */
export interface TestDeclaration {
  name: string;
  skipped: boolean;
}

interface Scanned {
  /** `1` for a character that runs; `0` for comment, string, template and regex text. */
  code: Uint8Array;
  /** The same length as the input, with comments replaced by spaces. */
  commentFree: string;
}

// A `/` after these tokens starts a regex literal, not a division. Without this
// distinction an apostrophe inside a regex such as `/that day's one/` opens a
// phantom string and every later declaration reads as text.
//
// This is a heuristic, not a parser. It is right where an expression can start
// and wrong in two known places: a statement-position regex after `)` or a new
// line (`if (ok) /it's fine/.test(x)`), and JSX closing text such as `</span>`,
// which the `>` entry reads as a regex start inside a template. Both only mask
// characters as non-code, never manufacture a declaration, so a missed test is
// reported by `test-index.ts --check` as removed rather than silently accepted.
const REGEX_AFTER_CHAR: Record<string, true> = {
  "(": true,
  ",": true,
  "=": true,
  ":": true,
  "[": true,
  "!": true,
  "&": true,
  "|": true,
  "?": true,
  "{": true,
  "}": true,
  ";": true,
  "+": true,
  "-": true,
  "*": true,
  "%": true,
  "<": true,
  ">": true,
  "~": true,
  "^": true,
};
const REGEX_AFTER_WORD: Record<string, true> = {
  return: true,
  typeof: true,
  instanceof: true,
  in: true,
  of: true,
  case: true,
  delete: true,
  void: true,
  new: true,
  do: true,
  else: true,
  yield: true,
  await: true,
  throw: true,
};

function startsRegex(previous: string): boolean {
  const tail = previous.replace(/\s+$/, "");
  if (!tail) return true;
  const last = tail[tail.length - 1];
  if (REGEX_AFTER_CHAR[last]) return true;
  const word = /([A-Za-z_$][\w$]*)$/.exec(tail);
  return word ? REGEX_AFTER_WORD[word[1]] === true : false;
}

/**
 * The closing `/` of a regex literal that starts at `start`, or -1 when the
 * literal does not close on this line (then the slash is a division).
 */
function regexEnd(text: string, start: number): number {
  let inClass = false;
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\n") return -1;
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) return index;
  }
  return -1;
}

function scan(text: string): Scanned {
  const code = new Uint8Array(text.length);
  const commentFree: string[] = [];
  let index = 0;
  let tail = "";
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") {
        commentFree.push(" ");
        index += 1;
      }
      continue;
    }
    if (char === "/" && next === "*") {
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) {
        commentFree.push(text[index] === "\n" ? "\n" : " ");
        index += 1;
      }
      commentFree.push("  ");
      index += 2;
      continue;
    }
    if (char === "/" && startsRegex(tail)) {
      const end = regexEnd(text, index);
      if (end !== -1) {
        while (index <= end) {
          commentFree.push(text[index]);
          code[index] = 0;
          index += 1;
        }
        while (index < text.length && /[a-z]/.test(text[index])) {
          commentFree.push(text[index]);
          code[index] = 0;
          index += 1;
        }
        // A regex ends an expression, so a following slash divides.
        tail = "/";
        continue;
      }
    }
    if (char === '"' || char === "'" || char === "`") {
      const quote = char;
      commentFree.push(char);
      code[index] = 0;
      index += 1;
      while (index < text.length) {
        const inner = text[index];
        commentFree.push(inner);
        code[index] = 0;
        index += 1;
        if (inner === "\\") {
          if (index < text.length) {
            commentFree.push(text[index]);
            code[index] = 0;
            index += 1;
          }
          continue;
        }
        if (inner === quote) break;
      }
      tail = quote;
      continue;
    }
    code[index] = 1;
    commentFree.push(char);
    tail = (tail + char).slice(-32);
    index += 1;
  }
  return { code, commentFree: commentFree.join("") };
}

/**
 * Replaces comments with spaces while keeping strings and line structure.
 *
 * @param text TypeScript source
 * @returns the source without comments
 */
export function stripComments(text: string): string {
  return scan(text).commentFree;
}

const DECLARATION =
  /\btest\s*(?:\.\s*(skip|todo|only))?\s*\(\s*(["'])((?:\\.|(?!\2)[^\\])*)\2\s*(?:,\s*\{([^}]*)\})?/g;

/**
 * @param text TypeScript source
 * @returns every `test(...)` declaration that runs, with its declared skip state
 */
export function testDeclarations(text: string): TestDeclaration[] {
  const { code, commentFree } = scan(text);
  let suiteSkipped = false;
  for (const match of commentFree.matchAll(/\bdescribe\s*\.\s*(?:skip|todo)\s*\(/g)) {
    if (code[match.index ?? 0] === 1) {
      suiteSkipped = true;
      break;
    }
  }
  if (!suiteSkipped) {
    for (const match of commentFree.matchAll(
      /\bdescribe\s*\(\s*(["'])[^"'\n]*\1\s*,\s*\{[^}]*\b(?:skip|todo)\s*:\s*true/g,
    )) {
      if (code[match.index ?? 0] === 1) {
        suiteSkipped = true;
        break;
      }
    }
  }
  // A body-level `t.skip()` runs part of a test and stops. The declaration
  // cannot be attributed statically, so the whole file stops being evidence.
  if (!suiteSkipped) {
    for (const match of commentFree.matchAll(/\bt\s*\.\s*(?:skip|todo)\s*\(/g)) {
      if (code[match.index ?? 0] === 1) {
        suiteSkipped = true;
        break;
      }
    }
  }
  const out: TestDeclaration[] = [];
  for (const match of text.matchAll(DECLARATION)) {
    // A declaration inside a string or comment is text about a test, not a test.
    if (code[match.index ?? 0] !== 1) continue;
    const name = match[3].trim();
    if (!name || name.includes("${")) continue;
    const modifier = match[1] ?? "";
    const options = match[4] ?? "";
    const skipped =
      suiteSkipped ||
      modifier === "skip" ||
      modifier === "todo" ||
      /\b(?:skip|todo)\s*:\s*true\b/.test(options);
    out.push({ name, skipped });
  }
  return out;
}

/**
 * Counts dispatch-shaped references to a command type outside of comments.
 *
 * @param input.source joined UI source
 * @param input.command command type name
 * @returns references found outside comments
 */
export function commandReferences(source: string, command: string): number {
  const text = stripComments(source);
  const literal = text.split(`type: "${command}"`).length - 1;
  const port = text.split(`commands.${command}(`).length - 1;
  return literal + port;
}
