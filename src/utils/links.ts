/**
 * Resolving link targets to notes, the way Obsidian does.
 *
 * `[[Plan]]` names a note by its file name wherever it lives; `[[Work/Plan]]`
 * narrows it by folder; a path relative to the linking note works too. When
 * several notes share a name, the one next to the source wins, then the one
 * closest to the vault root.
 */

import type { Link, Note } from '../types/index.js';

function stripMarkdownExtension(value: string): string {
  return value.replace(/\.md$/i, '');
}

function folderOf(notePath: string): string {
  const slash = notePath.lastIndexOf('/');
  return slash === -1 ? '' : notePath.slice(0, slash);
}

function joinPosix(folder: string, relative: string): string | undefined {
  const segments = folder ? folder.split('/') : [];
  for (const segment of relative.split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (segments.length === 0) {
        return undefined;
      }
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.join('/');
}

/**
 * True when a link target names a file that is not a note (an image, a PDF).
 */
export function isAttachmentTarget(target: string): boolean {
  const fileName = target.split('/').pop() ?? '';
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) {
    return false;
  }
  const extension = fileName.slice(dot + 1).toLowerCase();
  return extension !== 'md' && /^[a-z0-9]{1,5}$/.test(extension);
}

export class LinkResolver {
  private readonly byPath = new Map<string, string>();
  private readonly byName = new Map<string, string[]>();
  private readonly byTitle = new Map<string, string>();

  /**
   * `titles: false` resolves the way Obsidian does, by path and file name
   * only, without falling back to a note's title.
   */
  constructor(notes: Iterable<Pick<Note, 'path' | 'title'>>, options: { titles?: boolean } = {}) {
    const titles = options.titles !== false;
    for (const note of notes) {
      const key = stripMarkdownExtension(note.path).toLowerCase();
      this.byPath.set(key, note.path);

      const name = key.split('/').pop() ?? key;
      const sameName = this.byName.get(name);
      if (sameName) {
        sameName.push(note.path);
      } else {
        this.byName.set(name, [note.path]);
      }

      // Titles come from frontmatter and may not be text.
      const title = !titles || note.title === undefined || note.title === null ? '' : String(note.title).toLowerCase();
      if (title && !this.byTitle.has(title)) {
        this.byTitle.set(title, note.path);
      }
    }
  }

  /**
   * Resolve a link target to a note path, or `undefined` when no note matches.
   */
  resolve(target: string, sourcePath?: string): string | undefined {
    const cleaned = stripMarkdownExtension(
      target.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
    );
    if (!cleaned) {
      return sourcePath;
    }

    const wanted = cleaned.toLowerCase();
    const sourceFolder = sourcePath ? folderOf(sourcePath) : '';

    if (wanted.includes('/')) {
      // 1. Full path from the vault root.
      const exact = this.byPath.get(wanted);
      if (exact) {
        return exact;
      }

      // 2. Path relative to the linking note.
      if (sourcePath) {
        const relative = joinPosix(sourceFolder, wanted);
        const fromSource = relative !== undefined ? this.byPath.get(relative.toLowerCase()) : undefined;
        if (fromSource) {
          return fromSource;
        }
      }
    }

    // 3. File name, optionally narrowed by trailing folders.
    const name = wanted.split('/').pop() ?? wanted;
    const candidates = (this.byName.get(name) ?? []).filter((candidate) => {
      const key = stripMarkdownExtension(candidate).toLowerCase();
      return key === wanted || key.endsWith(`/${wanted}`);
    });

    if (candidates.length > 0) {
      return [...candidates].sort((a, b) => {
        const aNear = folderOf(a) === sourceFolder ? 0 : 1;
        const bNear = folderOf(b) === sourceFolder ? 0 : 1;
        return (
          aNear - bNear ||
          a.split('/').length - b.split('/').length ||
          a.localeCompare(b)
        );
      })[0];
    }

    // 4. Title from frontmatter or the first heading, as a last resort.
    return this.byTitle.get(wanted);
  }
}

/**
 * Fill in `backlinks` on every note from the links of all the others.
 */
export function assignBacklinks(notes: Iterable<Note>, resolver?: LinkResolver): void {
  const all = Array.from(notes);
  const linkResolver = resolver ?? new LinkResolver(all);
  const incoming = new Map<string, Link[]>();

  for (const note of all) {
    for (const link of note.links ?? []) {
      const target = linkResolver.resolve(link.target, note.path);
      // A note linking to itself is not a backlink.
      if (!target || target === note.path) {
        continue;
      }
      const list = incoming.get(target);
      if (list) {
        list.push(link);
      } else {
        incoming.set(target, [link]);
      }
    }
  }

  for (const note of all) {
    const links = incoming.get(note.path);
    note.backlinks = links ?? [];
  }
}
