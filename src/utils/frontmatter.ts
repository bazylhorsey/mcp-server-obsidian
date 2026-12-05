/**
 * YAML frontmatter parsing and serialisation.
 *
 * Frontmatter is data, never code: it is parsed with the YAML 1.2 core schema
 * only. Dates therefore stay the strings the author wrote (`2024-01-15`), the
 * way Obsidian itself treats them, and re-serialising a note does not rewrite
 * them into timestamps.
 */

import { Document, isMap, parseDocument } from 'yaml';
import type { ToStringOptions } from 'yaml';
import { errorMessage } from './errors.js';

export type Frontmatter = Record<string, any>;

export interface SplitNote {
  /** True when the text starts with a `---` delimited block. */
  hasFrontmatter: boolean;
  /** The YAML between the delimiters, without them. */
  yaml: string;
  /** Everything after the closing delimiter line. */
  body: string;
}

export interface ParsedFrontmatter {
  /** Parsed frontmatter; empty when there is none or it is not a mapping. */
  data: Frontmatter;
  /** The note body without the frontmatter block. */
  content: string;
  /** Set when a frontmatter block exists but is not valid YAML. */
  error?: string;
}

// A frontmatter block opens on the very first line and closes on the next line
// that is exactly `---` (or `...`).
const FRONTMATTER_RE = /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

const STRINGIFY_OPTIONS: ToStringOptions = {
  // Never fold long values: folding rewrites text the author did not touch.
  lineWidth: 0,
  // `key:` rather than `key: null`, matching what Obsidian writes.
  nullStr: '',
  flowCollectionPadding: false,
};

/**
 * Split raw note text into its frontmatter block and body.
 */
export function splitFrontmatter(raw: string): SplitNote {
  const match = FRONTMATTER_RE.exec(raw);
  if (!match) {
    return { hasFrontmatter: false, yaml: '', body: raw };
  }

  return {
    hasFrontmatter: true,
    yaml: match[1] ?? '',
    body: raw.slice(match[0].length),
  };
}

function parseYamlMapping(yaml: string): { document: Document; data: Frontmatter; error?: string } {
  const document = parseDocument(yaml, { uniqueKeys: false, prettyErrors: false });

  if (document.errors.length > 0) {
    return { document, data: {}, error: document.errors[0].message };
  }

  let value: unknown;
  try {
    value = document.toJS();
  } catch (error) {
    // e.g. an alias expansion bomb
    return { document, data: {}, error: errorMessage(error) };
  }

  if (value === null || value === undefined) {
    return { document, data: {} };
  }

  if (typeof value !== 'object' || Array.isArray(value)) {
    return { document, data: {}, error: 'Frontmatter is not a YAML mapping' };
  }

  return { document, data: value as Frontmatter };
}

/**
 * Parse a note into frontmatter data and body.
 *
 * Invalid YAML does not throw: the note keeps its body and reports the problem
 * in `error`, so one malformed file cannot hide itself from the vault.
 */
export function parseFrontmatter(raw: string): ParsedFrontmatter {
  const split = splitFrontmatter(raw);
  if (!split.hasFrontmatter) {
    return { data: {}, content: raw };
  }

  const { data, error } = parseYamlMapping(split.yaml);
  return error ? { data, content: split.body, error } : { data, content: split.body };
}

/**
 * Serialise frontmatter data to YAML (without delimiters).
 */
export function stringifyFrontmatter(data: Frontmatter): string {
  const document = new Document(data, { aliasDuplicateObjects: false });
  return document.toString(STRINGIFY_OPTIONS);
}

function joinNote(yaml: string, body: string): string {
  const block = yaml.endsWith('\n') || yaml.length === 0 ? yaml : `${yaml}\n`;
  return `---\n${block}---\n${body}`;
}

/**
 * Build note text from a body and frontmatter data.
 *
 * With no frontmatter the body is returned untouched.
 */
export function composeNote(body: string, data?: Frontmatter): string {
  if (!data || Object.keys(data).length === 0) {
    return body;
  }
  return joinNote(stringifyFrontmatter(data), body);
}

/**
 * Set frontmatter keys on raw note text.
 *
 * Existing keys keep their position, comments and formatting; only the keys in
 * `updates` are touched. A note without frontmatter gains a block.
 */
export function mergeFrontmatter(raw: string, updates: Frontmatter): string {
  if (Object.keys(updates).length === 0) {
    return raw;
  }

  const split = splitFrontmatter(raw);
  const parsed = split.hasFrontmatter ? parseYamlMapping(split.yaml) : undefined;

  // Start from the existing document when it is a usable mapping, so untouched
  // keys are preserved byte for byte. Unusable frontmatter is replaced.
  const document =
    parsed && !parsed.error && isMap(parsed.document.contents)
      ? parsed.document
      : new Document({}, { aliasDuplicateObjects: false });

  for (const [key, value] of Object.entries(updates)) {
    document.set(key, document.createNode(value, { aliasDuplicateObjects: false }));
  }

  return joinNote(document.toString(STRINGIFY_OPTIONS), split.body);
}

/**
 * Replace the body of raw note text, keeping its frontmatter block verbatim.
 */
export function replaceBody(raw: string, body: string): string {
  const split = splitFrontmatter(raw);
  if (!split.hasFrontmatter) {
    return body;
  }
  return raw.slice(0, raw.length - split.body.length) + body;
}
