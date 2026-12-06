/**
 * Base connector interface for vault connections
 * All vault connectors (local, remote) must implement this interface
 */

import type { Note, SearchOptions, VaultOperationResult, VaultStats, VaultConfig } from '../types/index.js';
import type { VaultPathOptions } from '../utils/paths.js';
import { normalizeNotePath } from '../utils/paths.js';
import { countWords } from '../utils/markdown.js';
import { errorMessage } from '../utils/errors.js';
import { linkBreaks, planMove, rewriteLinks } from '../utils/rename.js';

export interface CreateNoteOptions {
  /** Replace the note if it already exists instead of failing. */
  overwrite?: boolean;
}

export interface MoveNoteOptions {
  /** Rewrite links in other notes so they still reach the note (default: true). */
  updateLinks?: boolean;
}

export interface MoveNoteResult {
  from: string;
  to: string;
  /** Notes whose links were rewritten, by their path after the move. */
  updatedNotes: Array<{ path: string; links: number }>;
}

export abstract class BaseConnector {
  protected config: VaultConfig;

  constructor(config: VaultConfig) {
    this.config = config;
  }

  /**
   * Vault name, as used in tool arguments
   */
  get name(): string {
    return this.config.name;
  }

  /**
   * Vault type
   */
  get type(): VaultConfig['type'] {
    return this.config.type;
  }

  /**
   * Get vault path (for local vaults)
   */
  get vaultPath(): string | undefined {
    return this.config.path;
  }

  /**
   * True when the vault refuses every change
   */
  get readOnly(): boolean {
    return this.config.readOnly === true;
  }

  /**
   * How paths inside this vault may be resolved
   */
  get pathOptions(): VaultPathOptions {
    return { allowSymlinkEscape: this.config.allowSymlinksOutsideVault === true };
  }

  /**
   * The vault's configuration
   */
  get vaultConfig(): Readonly<VaultConfig> {
    return this.config;
  }

  /**
   * Throw unless the vault accepts changes
   */
  assertWritable(): void {
    if (this.readOnly) {
      throw new Error(`Vault "${this.config.name}" is read-only`);
    }
  }

  /**
   * Tell the connector that vault files were changed without going through
   * it, so its next answer has to be checked against the vault again.
   */
  invalidate(): void {
    // Nothing is cached by default.
  }

  /**
   * Initialize the connector
   */
  abstract initialize(): Promise<VaultOperationResult<void>>;

  /**
   * Get a note by its path
   */
  abstract getNote(path: string): Promise<VaultOperationResult<Note>>;

  /**
   * Get all notes in the vault
   */
  abstract getAllNotes(): Promise<VaultOperationResult<Note[]>>;

  /**
   * Search for notes
   */
  abstract searchNotes(options: SearchOptions): Promise<VaultOperationResult<Note[]>>;

  /**
   * Create a new note. Fails if the note exists unless `overwrite` is set.
   */
  abstract createNote(path: string, content: string, frontmatter?: Record<string, any>, options?: CreateNoteOptions): Promise<VaultOperationResult<Note>>;

  /**
   * Update an existing note. When `frontmatter` is omitted the note keeps the
   * frontmatter it has.
   */
  abstract updateNote(path: string, content: string, frontmatter?: Record<string, any>): Promise<VaultOperationResult<Note>>;

  /**
   * Delete a note
   */
  abstract deleteNote(path: string): Promise<VaultOperationResult<void>>;

  /**
   * Move or rename a note. Fails if another note is already at `to`. Unless
   * told otherwise, links that would stop reaching the note are rewritten in
   * every note that has them, the moved note included.
   */
  async moveNote(from: string, to: string, options: MoveNoteOptions = {}): Promise<VaultOperationResult<MoveNoteResult>> {
    try {
      this.assertWritable();

      const all = await this.getAllNotes();
      if (!all.success || !all.data) {
        throw new Error(all.error ?? 'Failed to read the vault');
      }
      const notes = all.data;

      const source = notes.find(note => note.path.toLowerCase() === normalizeNotePath(from).toLowerCase());
      if (!source) {
        throw new Error(`Note not found: ${normalizeNotePath(from)}`);
      }
      const fromPath = source.path;
      const toPath = normalizeNotePath(to);
      if (toPath === fromPath) {
        throw new Error(`The note is already at ${toPath}`);
      }
      const clash = notes.find(note => note.path.toLowerCase() === toPath.toLowerCase());
      if (clash && clash.path !== fromPath) {
        throw new Error(`A note already exists at ${clash.path}`);
      }

      // Work out every change before touching anything.
      const rewrites: Array<{ path: string; text: string; links: number }> = [];
      if (options.updateLinks !== false) {
        const plan = planMove(notes, fromPath, toPath);
        for (const note of notes) {
          const affected =
            note.path === fromPath || (note.links ?? []).some(link => linkBreaks(plan, link.target, note.path));
          if (!affected) {
            continue;
          }
          const { text, count } = rewriteLinks(plan, await this.readRaw(note.path), note.path);
          if (count > 0) {
            rewrites.push({ path: note.path === fromPath ? toPath : note.path, text, links: count });
          }
        }
      }

      await this.renameFile(fromPath, toPath);
      for (const rewrite of rewrites) {
        await this.writeRaw(rewrite.path, rewrite.text);
      }
      this.invalidate();

      return {
        success: true,
        data: {
          from: fromPath,
          to: toPath,
          updatedNotes: rewrites.map(rewrite => ({ path: rewrite.path, links: rewrite.links })),
        },
      };
    } catch (error) {
      return { success: false, error: `Failed to move note: ${errorMessage(error)}` };
    }
  }

  /**
   * The note's file as it is stored, frontmatter included
   */
  protected abstract readRaw(path: string): Promise<string>;

  /**
   * Replace the note's file with `text`
   */
  protected abstract writeRaw(path: string, text: string): Promise<void>;

  /**
   * Move a note's file. `to` is free, or differs from `from` only in case.
   */
  protected abstract renameFile(from: string, to: string): Promise<void>;

  /**
   * Get vault statistics
   */
  abstract getStats(): Promise<VaultOperationResult<VaultStats>>;

  /**
   * List all folders in the vault
   */
  abstract listFolders(): Promise<VaultOperationResult<string[]>>;

  /**
   * List all tags used in the vault
   */
  abstract listTags(): Promise<VaultOperationResult<string[]>>;

  /**
   * Close the connector and cleanup resources
   */
  abstract close(): Promise<void>;

  // Shared helpers

  /**
   * Apply folder, tag, query and limit filters to a set of notes
   */
  protected filterNotes(notes: Note[], options: SearchOptions): Note[] {
    let results = notes;

    // Filter by folder: a whole path segment, so "Proj" does not match "Projects/"
    const folder = (options.folder ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (folder) {
      const prefix = `${folder.toLowerCase()}/`;
      results = results.filter(note => note.path.toLowerCase().startsWith(prefix));
    }

    // Filter by tags: any of them; a tag also matches its nested tags
    const wanted = (options.tags ?? [])
      .map(tag => String(tag).trim().replace(/^#+/, '').replace(/\/+$/, '').toLowerCase())
      .filter(tag => tag.length > 0);
    if (wanted.length > 0) {
      results = results.filter(note => {
        const noteTags = (note.tags ?? []).map(tag => tag.toLowerCase());
        return wanted.some(tag => noteTags.some(noteTag => noteTag === tag || noteTag.startsWith(`${tag}/`)));
      });
    }

    // Search in title, path and content
    if (options.query) {
      const query = options.query.toLowerCase();
      results = results.filter(note => {
        const inTitle = String(note.title).toLowerCase().includes(query);
        const inPath = note.path.toLowerCase().includes(query);
        const inContent = options.includeContent === true && note.content.toLowerCase().includes(query);
        return inTitle || inPath || inContent;
      });
    }

    // Apply limit
    if (options.limit && options.limit > 0) {
      results = results.slice(0, options.limit);
    }

    return results;
  }

  /**
   * Compute vault statistics from a set of notes
   */
  protected computeStats(notes: Note[]): VaultStats {
    // No prototype: a tag may be called "constructor".
    const tags: Record<string, number> = Object.create(null);
    let totalWords = 0;
    let totalLinks = 0;
    let lastModified: Date | undefined;

    for (const note of notes) {
      totalWords += countWords(note.content);
      totalLinks += note.links?.length ?? 0;

      for (const tag of note.tags ?? []) {
        tags[tag] = (tags[tag] ?? 0) + 1;
      }

      if (note.modifiedAt && (!lastModified || note.modifiedAt > lastModified)) {
        lastModified = note.modifiedAt;
      }
    }

    return {
      noteCount: notes.length,
      totalWords,
      totalLinks,
      tags,
      lastModified
    };
  }

  /**
   * Every folder that contains a note, including the folders above it
   */
  protected collectFolders(notes: Note[]): string[] {
    const folders = new Set<string>();

    for (const note of notes) {
      const segments = note.path.split('/').slice(0, -1);
      for (let depth = 1; depth <= segments.length; depth++) {
        folders.add(segments.slice(0, depth).join('/'));
      }
    }

    return Array.from(folders).sort();
  }

  /**
   * Every tag used by a set of notes
   */
  protected collectTags(notes: Note[]): string[] {
    const tags = new Set<string>();
    for (const note of notes) {
      for (const tag of note.tags ?? []) {
        tags.add(tag);
      }
    }
    return Array.from(tags).sort();
  }
}
