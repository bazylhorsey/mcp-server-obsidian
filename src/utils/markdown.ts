/**
 * Markdown parsing utilities for Obsidian notes
 */

import { composeNote, parseFrontmatter } from './frontmatter.js';
import type { Note, Link } from '../types/index.js';

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const INLINE_CODE_RE = /(`+)[^\n]*?\1/g;

/**
 * Blank out fenced code blocks and inline code, keeping every character
 * position and line number intact.
 *
 * Links, tags and inline fields that only appear inside code are examples, not
 * part of the note's structure.
 */
export function maskCode(content: string): string {
  const lines = content.split('\n');
  let fence: { char: string; length: number } | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (fence) {
      const closing = new RegExp(`^ {0,3}\\${fence.char}{${fence.length},}[ \\t]*\\r?$`);
      if (closing.test(line)) {
        fence = undefined;
      }
      lines[i] = line.replace(/[^\r]/g, ' ');
      continue;
    }

    const open = FENCE_OPEN_RE.exec(line);
    // A backtick fence cannot have backticks after it: ```code``` on one line
    // is an inline code span.
    const isFence = open !== null && !(open[1][0] === '`' && line.slice(open[0].length).includes('`'));
    if (open && isFence) {
      fence = { char: open[1][0], length: open[1].length };
      lines[i] = line.replace(/[^\r]/g, ' ');
      continue;
    }

    lines[i] = line.replace(INLINE_CODE_RE, (code) => ' '.repeat(code.length));
  }

  return lines.join('\n');
}

interface RawLink {
  index: number;
  embed: boolean;
  target: string;
  subpath?: string;
  text?: string;
  kind: 'wikilink' | 'markdown';
  /** Where the target is written in the content: [targetStart, targetEnd). */
  targetStart: number;
  targetEnd: number;
  /** A Markdown link whose destination is written in <angle brackets>. */
  angle?: boolean;
}

/**
 * Where a link's target is written in a note, so that it can be changed in
 * place. For a Markdown link the range covers the destination up to any `#`,
 * still percent-encoded as written.
 */
export interface LinkSpan {
  kind: 'wikilink' | 'markdown';
  embed: boolean;
  /** The target as a link resolver reads it: decoded, without `#subpath`. */
  target: string;
  start: number;
  end: number;
  /** The destination is written in <angle brackets> and is not encoded. */
  angle: boolean;
}

// [[target#subpath|alias]], optionally prefixed with ! for an embed.
const WIKILINK_RE = /(!?)\[\[([^[\]\n]+?)\]\]/g;
// [text](target "title"), optionally prefixed with ! for an image.
const MARKDOWN_LINK_RE = /(!?)\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+"[^"\n]*")?\s*\)/g;
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

function splitSubpath(linkPath: string): { target: string; subpath?: string } {
  const hash = linkPath.indexOf('#');
  if (hash === -1) {
    return { target: linkPath.trim() };
  }
  const subpath = linkPath.slice(hash + 1).trim();
  return { target: linkPath.slice(0, hash).trim(), ...(subpath ? { subpath } : {}) };
}

function scanLinks(content: string): RawLink[] {
  const masked = maskCode(content);
  const found: RawLink[] = [];
  let match: RegExpExecArray | null;

  WIKILINK_RE.lastIndex = 0;
  while ((match = WIKILINK_RE.exec(masked)) !== null) {
    const inner = match[2];
    const pipe = inner.indexOf('|');
    // Inside tables the pipe is written escaped: [[note\|alias]].
    const linkPath = (pipe === -1 ? inner : inner.slice(0, pipe)).replace(/\\$/, '');
    const alias = pipe === -1 ? undefined : inner.slice(pipe + 1).trim();
    const { target, subpath } = splitSubpath(linkPath);

    // [[#Heading]] points at the note itself; it is not a connection.
    if (!target) {
      continue;
    }

    const targetStart = match.index + match[1].length + 2 + (linkPath.length - linkPath.trimStart().length);
    found.push({
      index: match.index,
      embed: match[1] === '!',
      target,
      ...(subpath ? { subpath } : {}),
      text: alias || linkPath.trim(),
      kind: 'wikilink',
      targetStart,
      targetEnd: targetStart + target.length,
    });
  }

  MARKDOWN_LINK_RE.lastIndex = 0;
  while ((match = MARKDOWN_LINK_RE.exec(masked)) !== null) {
    let destination = match[3];
    const angle = destination.startsWith('<') && destination.endsWith('>');
    if (angle) {
      destination = destination.slice(1, -1);
    }

    // Find the destination as written: after "](" and any spaces.
    let destinationAt = match[0].indexOf('](') + 2;
    while (/\s/.test(match[0][destinationAt])) {
      destinationAt++;
    }
    const rawStart = match.index + destinationAt + (angle ? 1 : 0);
    const rawHash = destination.indexOf('#');
    const rawEnd = rawStart + (rawHash === -1 ? destination.length : rawHash);

    // Web links, mail links and in-page anchors are not vault links.
    if (URL_SCHEME_RE.test(destination) || destination.startsWith('#') || destination.startsWith('//')) {
      continue;
    }

    try {
      destination = decodeURIComponent(destination);
    } catch {
      // Not valid percent-encoding; use the text as written.
    }

    const { target, subpath } = splitSubpath(destination);
    if (!target) {
      continue;
    }

    found.push({
      index: match.index,
      embed: match[1] === '!',
      target,
      ...(subpath ? { subpath } : {}),
      text: match[2].trim() || target,
      kind: 'markdown',
      targetStart: rawStart,
      targetEnd: rawEnd,
      angle,
    });
  }

  return found.sort((a, b) => a.index - b.index);
}

/**
 * Every link and embed in a note body (frontmatter excluded), with where its
 * target is written.
 */
export function findLinkSpans(content: string): LinkSpan[] {
  return scanLinks(content).map((link) => ({
    kind: link.kind,
    embed: link.embed,
    target: link.target,
    start: link.targetStart,
    end: link.targetEnd,
    angle: link.angle === true,
  }));
}

/**
 * Extract internal links from markdown content
 * Matches [[link]], [[link|alias]], [[link#heading]] and relative
 * [text](link.md) patterns. Embeds (![[...]]) are not included.
 */
export function extractInternalLinks(content: string, sourcePath: string): Link[] {
  return scanLinks(content)
    .filter((link) => !link.embed)
    .map((link) => ({
      source: sourcePath,
      target: link.target,
      type: 'internal' as const,
      text: link.text,
      ...(link.subpath ? { subpath: link.subpath } : {}),
    }));
}

/**
 * Extract embed links from markdown content
 * Matches ![[embed]], ![[embed|size]] and ![alt](image.png) patterns
 */
export function extractEmbedLinks(content: string, sourcePath: string): Link[] {
  return scanLinks(content)
    .filter((link) => link.embed)
    .map((link) => ({
      source: sourcePath,
      target: link.target,
      type: 'embed' as const,
      ...(link.subpath ? { subpath: link.subpath } : {}),
    }));
}

// A tag starts at the beginning of a line or after whitespace, so the `#` in
// [[Note#Heading]], in a URL fragment or in `](#anchor)` is never a tag.
// Emoji tags may be several code points joined by ZWJ / variation selectors.
const TAG_START = '[\\p{L}\\p{N}\\p{Extended_Pictographic}_]';
const TAG_REST = '(?:[\\p{L}\\p{N}\\p{M}\\p{Extended_Pictographic}_/-]|\\u200d|\\ufe0f)*';
const TAG_RE = new RegExp(`(?<![^\\s])#(${TAG_START}${TAG_REST})`, 'gu');

function normalizeTag(raw: unknown): string | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const tag = String(raw).trim().replace(/^#+/, '').replace(/\/+$/, '');
  return tag.length > 0 ? tag : undefined;
}

function frontmatterTags(value: unknown): string[] {
  if (value === null || value === undefined) {
    return [];
  }
  // `tags: a, b` and `tags: a b` are both accepted by Obsidian.
  const items = Array.isArray(value) ? value : String(value).split(/[,\s]+/);
  return items.map(normalizeTag).filter((tag): tag is string => tag !== undefined);
}

/**
 * Extract tags from markdown content
 * Matches #tag patterns (including nested tags like #tag/subtag) outside of
 * code, plus the `tags`/`tag` frontmatter keys.
 */
export function extractTags(content: string, frontmatter?: Record<string, any>): string[] {
  const tags = new Set<string>();

  // Extract from frontmatter
  for (const tag of frontmatterTags(frontmatter?.tags)) {
    tags.add(tag);
  }
  for (const tag of frontmatterTags(frontmatter?.tag)) {
    tags.add(tag);
  }

  // Extract from content
  const masked = maskCode(content);
  let match: RegExpExecArray | null;
  TAG_RE.lastIndex = 0;
  while ((match = TAG_RE.exec(masked)) !== null) {
    const tag = normalizeTag(match[1]);
    // Obsidian requires at least one non-numeric character: #2024 is not a tag.
    if (tag && /\D/.test(tag)) {
      tags.add(tag);
    }
  }

  return Array.from(tags);
}

/**
 * Title a note gets from its file name alone.
 */
export function titleFromPath(notePath: string): string {
  const fileName = notePath.split('/').pop() ?? '';
  return fileName.replace(/\.md$/i, '') || 'Untitled';
}

function frontmatterTitle(frontmatter: Record<string, any>): string | undefined {
  const value = frontmatter.title;
  // `title: 2024` parses as a number; a title is always text.
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    const title = String(value).trim();
    return title.length > 0 ? title : undefined;
  }
  return undefined;
}

/**
 * Parse markdown note with frontmatter
 */
export function parseNote(path: string, rawContent: string, stats?: { mtime?: Date; birthtime?: Date }): Note {
  const { data: frontmatter, content, error } = parseFrontmatter(rawContent);

  // Extract title from frontmatter, then first heading, then file name
  let title = frontmatterTitle(frontmatter);
  if (!title) {
    const firstHeadingMatch = maskCode(content).match(/^#[ \t]+(.+?)[ \t]*#*[ \t]*\r?$/m);
    title = firstHeadingMatch?.[1].trim() || titleFromPath(path);
  }

  const links = [
    ...extractInternalLinks(content, path),
    ...extractEmbedLinks(content, path)
  ];

  const tags = extractTags(content, frontmatter);

  return {
    path,
    title,
    content,
    frontmatter: Object.keys(frontmatter).length > 0 ? frontmatter : undefined,
    tags: tags.length > 0 ? tags : undefined,
    links: links.length > 0 ? links : undefined,
    modifiedAt: stats?.mtime,
    createdAt: stats?.birthtime,
    ...(error ? { frontmatterError: error } : {})
  };
}

/**
 * Parse markdown with frontmatter
 * Returns frontmatter, content, and tags
 */
export function parseMarkdown(rawContent: string): {
  frontmatter?: Record<string, any>;
  content: string;
  tags: string[];
} {
  const { data: frontmatter, content } = parseFrontmatter(rawContent);
  const tags = extractTags(content, frontmatter);

  return {
    frontmatter: Object.keys(frontmatter).length > 0 ? frontmatter : undefined,
    content,
    tags
  };
}

/**
 * Convert a note back to markdown with frontmatter
 */
export function serializeNote(note: Note): string {
  return composeNote(note.content, note.frontmatter);
}

/**
 * Extract all words from content for statistics
 */
export function countWords(content: string): number {
  // Remove frontmatter, code blocks, and other non-prose content
  const cleaned = content
    .replace(/^---[\s\S]*?---/, '') // Remove frontmatter
    .replace(/```[\s\S]*?```/g, '') // Remove code blocks
    .replace(/`[^`]+`/g, '') // Remove inline code
    .replace(/\[\[([^\]]+)\]\]/g, '$1') // Convert links to text
    .replace(/[#*_~`]/g, ''); // Remove markdown syntax

  const words = cleaned.trim().split(/\s+/).filter(word => word.length > 0);
  return words.length;
}
