/**
 * Dataview-style query service for notes
 */

import type { Note } from '../types/index.js';
import type {
  DataviewQuery,
  QueryFilter,
  QuerySort,
  DataviewResult,
  GroupedDataviewResult,
  QueryExecutionResult,
  NoteMetadata,
  InlineField
} from '../types/dataview.js';
import { isDate, parseLocalDate } from '../utils/date.js';
import { maskCode } from '../utils/markdown.js';

// Keys that must never be followed or assigned through a dotted field path.
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

const DATE_LIKE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const NUMBER_LIKE_RE = /^-?\d+(?:\.\d+)?$/;

// `Key:: value` on a line of its own, optionally a list item, optionally bold.
const LINE_FIELD_RE = /^\s*(?:[-*+]\s+(?:\[.\]\s+)?)?(?:\*\*|__)?([^\s:[\]()*_`][^:[\]()`]*?)(?:\*\*|__)?::(.*)$/;
// `[key:: value]` or `(key:: value)` anywhere in a line.
const BRACKET_FIELD_RE = /[[(]([^\s:[\]()][^:[\]()]*?)::[ \t]*([^\])]*?)[\])]/g;

type Comparable =
  | { kind: 'number'; value: number }
  | { kind: 'boolean'; value: number }
  // `dayOnly` marks a calendar day (`2024-06-01`) as opposed to a point in time.
  | { kind: 'date'; value: number; dayOnly: boolean }
  | { kind: 'string'; value: string };

/**
 * Local midnight of a `YYYY-MM-DD` day, or `undefined` if there is no such day.
 */
function localDayStart(text: string): number | undefined {
  try {
    return parseLocalDate(text).getTime();
  } catch {
    return undefined;
  }
}

/**
 * Local midnight of the calendar day that a point in time falls on.
 */
function startOfLocalDay(time: number): number {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function toComparable(value: unknown): Comparable | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  if (isDate(value)) {
    const time = value.getTime();
    return Number.isNaN(time) ? undefined : { kind: 'date', value: time, dayOnly: false };
  }
  if (typeof value === 'number') {
    return Number.isNaN(value) ? undefined : { kind: 'number', value };
  }
  if (typeof value === 'boolean') {
    return { kind: 'boolean', value: value ? 1 : 0 };
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (DATE_LIKE_RE.test(text)) {
      // Like everywhere else, a date without a time is that calendar day in
      // the server's time zone, and so is a time without a UTC offset.
      const dayOnly = text.length === 10;
      const time = dayOnly ? localDayStart(text) : Date.parse(text.replace(' ', 'T'));
      if (time !== undefined && !Number.isNaN(time)) {
        return { kind: 'date', value: time, dayOnly };
      }
    }
    return { kind: 'string', value };
  }
  return undefined;
}

/**
 * Order two metadata values, converting between the types a query can mix:
 * `rating > "3"` compares numbers, `due < "2024-06-01"` compares dates.
 * Returns `undefined` when the two cannot be ordered.
 *
 * With `wholeDays`, when only one of the two dates has a time of day, just
 * the days are compared: `modified = "2024-06-01"` matches any time on 1 June
 * and `modified <= "2024-06-01"` includes that day. Filters use this. Sorting
 * does not, because it needs one consistent order: there a day is its first
 * moment.
 */
function compareValues(left: unknown, right: unknown, wholeDays = false): number | undefined {
  const a = toComparable(left);
  const b = toComparable(right);
  if (!a || !b) {
    return undefined;
  }

  if (a.kind === 'date' && b.kind === 'date') {
    if (wholeDays && a.dayOnly !== b.dayOnly) {
      return startOfLocalDay(a.value) - startOfLocalDay(b.value);
    }
    return a.value - b.value;
  }

  if (a.kind === b.kind) {
    if (a.kind === 'string' && b.kind === 'string') {
      return a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
    }
    return (a.value as number) - (b.value as number);
  }

  // One side is text typed into a query; read it as the other side's type.
  let typed: Comparable;
  let text: string;
  let direction: 1 | -1;
  if (b.kind === 'string') {
    typed = a;
    text = b.value;
    direction = 1;
  } else if (a.kind === 'string') {
    typed = b;
    text = a.value;
    direction = -1;
  } else {
    return undefined;
  }

  const raw = text.trim();
  let converted: number | undefined;
  if (typed.kind === 'number' && NUMBER_LIKE_RE.test(raw)) {
    converted = parseFloat(raw);
  } else if (typed.kind === 'boolean' && /^(true|false)$/i.test(raw)) {
    converted = raw.toLowerCase() === 'true' ? 1 : 0;
  }
  if (converted === undefined || typed.kind === 'string') {
    return undefined;
  }

  return (typed.value - converted) * direction;
}

function valuesEqual(left: unknown, right: unknown, wholeDays = false): boolean {
  if (left === right) {
    return true;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => valuesEqual(item, right[index], wholeDays))
    );
  }
  return compareValues(left, right, wholeDays) === 0;
}

function normalizeTag(tag: string): string {
  return tag.trim().replace(/^#+/, '').replace(/\/+$/, '').toLowerCase();
}

export class DataviewService {
  private notes: Note[] = [];

  /**
   * Update the notes collection
   */
  updateNotes(notes: Note[]): void {
    this.notes = notes;
  }

  /**
   * Execute a Dataview query
   */
  async executeQuery(query: DataviewQuery): Promise<QueryExecutionResult> {
    let results = this.notes.map(note => this.noteToDataviewResult(note));

    // Apply FROM clause (source filtering)
    if (query.from && query.from.length > 0) {
      results = this.applyFromFilter(results, query.from);
    }

    // Apply WHERE clause (filters)
    if (query.where && query.where.length > 0) {
      results = this.applyFilters(results, query.where);
    }

    // Apply SORT
    if (query.sort && query.sort.length > 0) {
      results = this.applySorting(results, query.sort);
    }

    const totalCount = results.length;
    const select = query.select && query.select.length > 0 ? query.select : undefined;

    // Apply GROUP BY. Grouping reads the full rows, so it has to happen
    // before field selection narrows them.
    if (query.groupBy) {
      let grouped = this.applyGrouping(results, query.groupBy);

      if (query.limit && query.limit > 0) {
        grouped = grouped.slice(0, query.limit);
      }
      if (select) {
        grouped = grouped.map(group => ({
          group: group.group,
          items: this.applyFieldSelection(group.items, select)
        }));
      }

      return {
        results: grouped,
        totalCount,
        grouped: true
      };
    }

    // Apply LIMIT
    if (query.limit && query.limit > 0) {
      results = results.slice(0, query.limit);
    }

    // Apply field selection
    if (select) {
      results = this.applyFieldSelection(results, select);
    }

    return {
      results,
      totalCount,
      grouped: false
    };
  }

  /**
   * Get metadata for a specific note
   */
  getMetadata(notePath: string): NoteMetadata | null {
    const wanted = notePath.toLowerCase();
    const note =
      this.notes.find(n => n.path === notePath) ??
      this.notes.find(n => n.path.toLowerCase() === wanted);
    if (!note) return null;

    return this.extractMetadata(note);
  }

  /**
   * Extract all metadata from a note
   */
  extractMetadata(note: Note): NoteMetadata {
    const metadata: NoteMetadata = {
      path: note.path,
      title: note.title,
    };

    // Add all frontmatter fields
    if (note.frontmatter) {
      for (const [key, value] of Object.entries(note.frontmatter)) {
        if (!UNSAFE_KEYS.has(key)) {
          metadata[key] = value;
        }
      }
    }

    // Extract inline fields. Frontmatter wins when both define a key.
    const inlineFields = this.extractInlineFields(note.content);
    for (const field of inlineFields) {
      if (UNSAFE_KEYS.has(field.key)) continue;
      if (metadata[field.key] === undefined || metadata[field.key] === null) {
        metadata[field.key] = this.parseFieldValue(field.value);
      }
    }

    // File properties are facts about the note, not something its
    // frontmatter gets to redefine: a `path:` or `tags: "a b"` key must not
    // break filters that rely on them.
    metadata.path = note.path;
    metadata.title = note.title;
    metadata.created = note.createdAt;
    metadata.modified = note.modifiedAt;
    metadata.tags = note.tags;
    metadata.aliases = this.toStringList(note.frontmatter?.aliases ?? note.frontmatter?.alias);

    return metadata;
  }

  /**
   * Extract inline fields from content (key:: value pattern)
   */
  extractInlineFields(content: string): InlineField[] {
    const fields: InlineField[] = [];
    const lines = maskCode(content).split('\n');

    lines.forEach((line, index) => {
      // Key:: value on its own line
      const whole = LINE_FIELD_RE.exec(line);
      if (whole && whole[2].trim().length > 0) {
        fields.push({
          key: whole[1].trim(),
          value: whole[2].trim(),
          line: index + 1
        });
        return;
      }

      // [key:: value] and (key:: value) inside a sentence
      let match: RegExpExecArray | null;
      BRACKET_FIELD_RE.lastIndex = 0;
      while ((match = BRACKET_FIELD_RE.exec(line)) !== null) {
        const value = match[2].trim();
        if (value.length > 0) {
          fields.push({
            key: match[1].trim(),
            value,
            line: index + 1
          });
        }
      }
    });

    return fields;
  }

  /**
   * Get all unique values for a metadata field
   */
  getUniqueValues(field: string): any[] {
    const values = new Map<string, any>();

    const add = (value: any) => {
      if (value === undefined || value === null) return;
      // Dates and objects are distinct instances; compare what they contain.
      const key = isDate(value) ? `date:${value.toISOString()}` : `${typeof value}:${JSON.stringify(value)}`;
      if (!values.has(key)) {
        values.set(key, value);
      }
    };

    for (const note of this.notes) {
      const metadata = this.extractMetadata(note);
      const value = this.getNestedValue(metadata, field);

      if (Array.isArray(value)) {
        value.forEach(add);
      } else {
        add(value);
      }
    }

    return Array.from(values.values()).sort((a, b) => compareValues(a, b) ?? String(a).localeCompare(String(b)));
  }

  /**
   * Get notes grouped by a field
   */
  groupNotesByField(field: string): Map<string, Note[]> {
    const groups = new Map<string, Note[]>();

    for (const note of this.notes) {
      const metadata = this.extractMetadata(note);
      const value = this.getNestedValue(metadata, field);

      const key = this.groupKey(value);

      if (!groups.has(key)) {
        groups.set(key, []);
      }
      groups.get(key)!.push(note);
    }

    return groups;
  }

  // Private helper methods

  private noteToDataviewResult(note: Note): DataviewResult {
    // One flat row per note: path, title and every metadata field.
    return this.extractMetadata(note) as DataviewResult;
  }

  private toStringList(value: unknown): string[] | undefined {
    if (value === undefined || value === null) return undefined;
    const items = Array.isArray(value) ? value : [value];
    const list = items.filter(item => item !== null && item !== undefined).map(item => String(item));
    return list.length > 0 ? list : undefined;
  }

  private groupKey(value: unknown): string {
    if (value === undefined || value === null) return '(none)';
    if (isDate(value)) return value.toISOString();
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  }

  private applyFromFilter(results: DataviewResult[], from: string | string[]): DataviewResult[] {
    const sources = (Array.isArray(from) ? from : [from])
      .map(source => String(source).trim())
      .filter(source => source.length > 0);

    if (sources.length === 0) {
      return results;
    }

    return results.filter(result => {
      const path = result.path.toLowerCase();
      const tags = (result.tags ?? []).map((tag: string) => tag.toLowerCase());

      return sources.some(source => {
        if (source.startsWith('#')) {
          // Tag filter: the tag itself or anything nested under it
          const tag = normalizeTag(source);
          return tags.some((noteTag: string) => noteTag === tag || noteTag.startsWith(`${tag}/`));
        }

        // Folder (or single note) filter, with or without quotes
        const unquoted = source.startsWith('"') && source.endsWith('"') && source.length >= 2 ? source.slice(1, -1) : source;
        const folder = unquoted.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
        if (!folder) {
          return true;
        }

        return path.startsWith(`${folder}/`) || path === folder || path === `${folder}.md`;
      });
    });
  }

  private applyFilters(results: DataviewResult[], filters: QueryFilter[]): DataviewResult[] {
    return results.filter(result => {
      return filters.every(filter => this.evaluateFilter(result, filter));
    });
  }

  private evaluateFilter(result: DataviewResult, filter: QueryFilter): boolean {
    const value = this.getNestedValue(result, filter.field);

    switch (filter.operator) {
      case 'exists':
        return value !== undefined && value !== null;

      // In filters a date without a time stands for the whole day.
      case 'eq':
        return valuesEqual(value, filter.value, true);

      case 'neq':
        return !valuesEqual(value, filter.value, true);

      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte': {
        const order = compareValues(value, filter.value, true);
        if (order === undefined) return false;
        if (filter.operator === 'gt') return order > 0;
        if (filter.operator === 'gte') return order >= 0;
        if (filter.operator === 'lt') return order < 0;
        return order <= 0;
      }

      case 'contains':
        if (typeof value === 'string') {
          return value.includes(String(filter.value));
        }
        if (Array.isArray(value)) {
          return value.some(item => valuesEqual(item, filter.value, true));
        }
        return false;

      case 'startsWith':
        return typeof value === 'string' && value.startsWith(String(filter.value));

      case 'endsWith':
        return typeof value === 'string' && value.endsWith(String(filter.value));

      default:
        return false;
    }
  }

  private applySorting(results: DataviewResult[], sorts: QuerySort[]): DataviewResult[] {
    // Sort a copy, keeping the original order for ties.
    return results
      .map((result, index) => ({ result, index }))
      .sort((a, b) => {
        for (const sort of sorts) {
          const aVal = this.getNestedValue(a.result, sort.field);
          const bVal = this.getNestedValue(b.result, sort.field);
          const aMissing = aVal === undefined || aVal === null;
          const bMissing = bVal === undefined || bVal === null;

          // Notes without the field go last, whichever way the rest is sorted.
          if (aMissing || bMissing) {
            if (aMissing && bMissing) continue;
            return aMissing ? 1 : -1;
          }

          const comparison = compareValues(aVal, bVal) ?? String(aVal).localeCompare(String(bVal));
          if (comparison !== 0) {
            return sort.direction === 'desc' ? -comparison : comparison;
          }
        }
        return a.index - b.index;
      })
      .map(entry => entry.result);
  }

  private applyFieldSelection(results: DataviewResult[], fields: string[]): DataviewResult[] {
    return results.map(result => {
      const selected = {
        path: result.path,
        title: result.title
      } as DataviewResult;

      for (const field of fields) {
        const value = this.getNestedValue(result, field);
        if (value !== undefined) {
          this.setNestedValue(selected, field, value);
        }
      }

      return selected;
    });
  }

  private applyGrouping(results: DataviewResult[], groupByField: string): GroupedDataviewResult[] {
    const groups = new Map<string, DataviewResult[]>();

    for (const result of results) {
      const key = this.groupKey(this.getNestedValue(result, groupByField));

      if (!groups.has(key)) {
        groups.set(key, []);
      }
      groups.get(key)!.push(result);
    }

    return Array.from(groups.entries()).map(([group, items]) => ({
      group,
      items
    }));
  }

  private fieldKeys(path: string): string[] {
    const keys = String(path).split('.').filter(key => key.length > 0);
    // Rows used to carry a nested copy under `metadata`; `metadata.status`
    // still reads the same field.
    if (keys.length > 1 && keys[0] === 'metadata') {
      keys.shift();
    }
    return keys;
  }

  private getNestedValue(obj: any, path: string): any {
    let value = obj;

    for (const key of this.fieldKeys(path)) {
      if (value === undefined || value === null || typeof value !== 'object') return undefined;
      // Own properties only: `constructor` or `__proto__` name no field.
      if (UNSAFE_KEYS.has(key) || !Object.hasOwn(value, key)) return undefined;
      value = value[key];
    }

    return value;
  }

  private setNestedValue(obj: any, path: string, value: any): void {
    const keys = this.fieldKeys(path);
    if (keys.length === 0 || keys.some(key => UNSAFE_KEYS.has(key))) {
      return;
    }

    const lastKey = keys.pop()!;
    let current = obj;

    for (const key of keys) {
      if (!Object.hasOwn(current, key) || current[key] === null || typeof current[key] !== 'object') {
        current[key] = {};
      }
      current = current[key];
    }

    current[lastKey] = value;
  }

  private parseFieldValue(value: string): any {
    // Try to parse as number
    if (NUMBER_LIKE_RE.test(value)) {
      return parseFloat(value);
    }

    // Try to parse as boolean
    if (value.toLowerCase() === 'true') return true;
    if (value.toLowerCase() === 'false') return false;

    // Try to parse as array
    if (value.startsWith('[') && value.endsWith(']')) {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }

    // Dates stay the text that was written, like frontmatter dates; the
    // comparison operators understand them either way.
    return value;
  }
}
