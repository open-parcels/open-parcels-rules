import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { boundedPart, MAX_PART_CHARS } from "../src/mail/parse.ts";
import { grammarFor } from "../src/rules.ts";
import { testRules } from "./helpers/rules.ts";

/*
 * Every regex the engine can run, timed on the inputs that made patterns backtrack for minutes
 * (AU-4-1, AU-4-2, AU-4-7): a run of whitespace, digits, letters or punctuation, alone or after a
 * word of the pattern itself. Data patterns (mail rules, carriers, tracking formats, status
 * tables, delivery-date grammar) are timed on the input as the engine prepares a mail part; the
 * regex literals of the engine's own code are timed on the raw input, since some run before that.
 */

/** Long enough that a quadratic pattern takes far longer than a linear one. */
const RUN_CHARS = 4_000;
/** A linear pattern needs well under a millisecond here; a quadratic one far more than this. */
const BUDGET_MS = 40;
/** Attempts before an input counts as slow: a busy machine may pause any one of them. */
const ATTEMPTS = 3;
/** Thousands of scans; a busy machine needs a while, a quadratic pattern far longer. */
const TEST_TIMEOUT_MS = 300_000;
/** Words taken from a pattern as the label an input starts with. */
const MAX_LABELS = 4;

const RUNS = [" ", "\n", "\t", " \n", "\r\n", " ", "1", "a", "A1", "a ", "1 ", "-", ".", ": "];

interface Named {
  readonly name: string;
  readonly regex: RegExp;
}

/** Every RegExp reachable from `value` (objects, arrays, maps, sets), named by its path. */
function reachableRegexes(value: unknown, path: string, seen: Set<unknown>, out: Named[]): void {
  if (value instanceof RegExp) {
    out.push({ name: path, regex: value });
    return;
  }
  if (typeof value !== "object" || value === null || seen.has(value)) return;
  seen.add(value);
  const entries: Iterable<readonly [unknown, unknown]> =
    value instanceof Map
      ? value.entries()
      : value instanceof Set || Array.isArray(value)
        ? [...value].entries()
        : Object.entries(value);
  for (const [key, child] of entries) {
    reachableRegexes(child, `${path}.${String(key)}`, seen, out);
  }
}

function dataRegexes(): Named[] {
  const rules = testRules();
  const out: Named[] = [];
  const seen = new Set<unknown>();
  reachableRegexes(rules, "rules", seen, out);
  reachableRegexes(grammarFor(rules), "grammar", seen, out);
  return out;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

/** The regex literals written in the engine's source (`src/`). */
function codeRegexes(): Named[] {
  const root = join(import.meta.dirname, "..", "src");
  return sourceFiles(root).flatMap((file) => {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    const found: Named[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isRegularExpressionLiteral(node)) {
        const end = node.text.lastIndexOf("/");
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        found.push({
          name: `${file.slice(root.length + 1)}:${String(line + 1)}`,
          regex: new RegExp(node.text.slice(1, end), node.text.slice(end + 1)),
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  });
}

/** Words of three or more letters in the pattern, escapes and property names left out. */
function labels(regex: RegExp): string[] {
  const plain = regex.source.replace(/\\[pPu]\{[^}]*\}|\\[A-Za-z]/gu, " ");
  return [...new Set(plain.match(/\p{L}{3,}/gu) ?? [])].slice(0, MAX_LABELS);
}

function inputs(regex: RegExp): string[] {
  return ["", ...labels(regex)].flatMap((label) =>
    RUNS.map((run) => `${label}${run.repeat(Math.ceil(RUN_CHARS / run.length))}`),
  );
}

/** Runs the regex over the whole input, every match, as the engine's `matchAll` does. */
function scan(regex: RegExp, input: string): number {
  const global = new RegExp(
    regex.source,
    regex.flags.includes("g") ? regex.flags : `${regex.flags}g`,
  );
  const started = performance.now();
  Array.from(input.matchAll(global));
  return performance.now() - started;
}

function fastest(regex: RegExp, input: string): number {
  let best = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < ATTEMPTS && best >= BUDGET_MS; attempt += 1) {
    best = Math.min(best, scan(regex, input));
  }
  return best;
}

function slowInputs(regexes: readonly Named[], prepare: (input: string) => string): string[] {
  return regexes.flatMap(({ name, regex }) =>
    inputs(regex).flatMap((input) => {
      const ms = fastest(regex, prepare(input));
      return ms < BUDGET_MS
        ? []
        : [
            `${name} /${regex.source}/ on ${JSON.stringify(input.slice(0, 24))}…: ${ms.toFixed(0)} ms`,
          ];
    }),
  );
}

describe("every regex the engine runs stays linear on long runs (AU-4-7)", () => {
  it(
    "finds the patterns it times",
    () => {
      expect(dataRegexes().length).toBeGreaterThan(200);
      expect(codeRegexes().length).toBeGreaterThan(50);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "data patterns, on a mail part as the engine prepares it",
    () => {
      const prepared = (input: string): string => boundedPart(input, MAX_PART_CHARS);
      expect(slowInputs(dataRegexes(), prepared)).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "regex literals of the engine's code, on the raw input",
    () => {
      expect(slowInputs(codeRegexes(), (input) => input)).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );
});
