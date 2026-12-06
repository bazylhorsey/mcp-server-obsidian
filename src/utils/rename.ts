/**
 * Keeping links intact when a note moves.
 *
 * A link is left alone when it still reaches the same note after the move.
 * Otherwise its target is rewritten, in the shortest form that resolves to
 * the right note: the file name when that is unambiguous, else the full path
 * (wikilinks); a path relative to the linking note, else the full path
 * (Markdown links). Heading and block references, aliases and link text are
 * kept as they are.
 */

import path from 'path';
import { splitFrontmatter } from './frontmatter.js';
import { LinkResolver } from './links.js';
import { findLinkSpans } from './markdown.js';
import type { LinkSpan } from './markdown.js';

export interface NoteRef {
  path: string;
  title: string;
}

export interface MovePlan {
  from: string;
  to: string;
  /** Resolves links as they are before the move. */
  before: LinkResolver;
  /** Resolves links as they will be after the move. */
  after: LinkResolver;
}

export function planMove(notes: NoteRef[], from: string, to: string): MovePlan {
  return {
    from,
    to,
    // Obsidian finds a link's note by path and file name, never by title: a
    // link that only reaches the note through its title breaks on a rename.
    before: new LinkResolver(notes, { titles: false }),
    after: new LinkResolver(
      notes.map(note => (note.path === from ? { path: to, title: note.title } : note)),
      { titles: false }
    ),
  };
}

function movedPath(plan: MovePlan, notePath: string): string {
  return notePath === plan.from ? plan.to : notePath;
}

/**
 * True when a link written in `sourcePath` would reach a different note after
 * the move than the one it reaches now.
 */
export function linkBreaks(plan: MovePlan, target: string, sourcePath: string): boolean {
  const now = plan.before.resolve(target, sourcePath);
  if (!now) {
    // A link to nothing stays a link to nothing.
    return false;
  }
  return plan.after.resolve(target, movedPath(plan, sourcePath)) !== movedPath(plan, now);
}

function withoutMarkdownExtension(notePath: string): string {
  return notePath.replace(/\.md$/i, '');
}

function folderOf(notePath: string): string {
  const slash = notePath.lastIndexOf('/');
  return slash === -1 ? '' : notePath.slice(0, slash);
}

function encodeDestination(destination: string): string {
  // Parentheses would end the link early.
  return destination
    .split('/')
    .map(segment => encodeURIComponent(segment).replace(/\(/g, '%28').replace(/\)/g, '%29'))
    .join('/');
}

/**
 * Targets to try for a link that has to reach `wanted`, shortest first.
 */
function candidateTargets(span: LinkSpan, wanted: string, sourcePath: string): string[] {
  const keepsExtension = /\.md$/i.test(span.target);
  const spell = (notePath: string) => (keepsExtension ? notePath : withoutMarkdownExtension(notePath));

  if (span.kind === 'wikilink') {
    const name = wanted.split('/').pop() ?? wanted;
    return [spell(name), spell(wanted)];
  }

  const relative = path.posix.relative(folderOf(sourcePath), wanted);
  return [spell(relative), spell(wanted)];
}

/**
 * Rewrite the links in one note so that they survive the move.
 *
 * `sourcePath` is the note's path before the move. Returns the new text and
 * how many links changed; the text is unchanged when the count is 0.
 */
export function rewriteLinks(plan: MovePlan, raw: string, sourcePath: string): { text: string; count: number } {
  const { body } = splitFrontmatter(raw);
  const offset = raw.length - body.length;
  const newSource = movedPath(plan, sourcePath);

  const edits: Array<{ start: number; end: number; text: string }> = [];

  for (const span of findLinkSpans(body)) {
    if (!linkBreaks(plan, span.target, sourcePath)) {
      continue;
    }

    const wanted = movedPath(plan, plan.before.resolve(span.target, sourcePath)!);
    const replacement = candidateTargets(span, wanted, newSource).find(
      candidate => plan.after.resolve(candidate, newSource) === wanted
    );
    if (replacement === undefined) {
      continue;
    }

    edits.push({
      start: offset + span.start,
      end: offset + span.end,
      text: span.kind === 'markdown' && !span.angle ? encodeDestination(replacement) : replacement,
    });
  }

  let text = raw;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  }

  return { text, count: edits.length };
}
