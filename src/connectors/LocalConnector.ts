/**
 * Local file system connector for Obsidian vaults
 */

import { promises as fs } from 'fs';
import path from 'path';
import { BaseConnector } from './BaseConnector.js';
import type { CreateNoteOptions } from './BaseConnector.js';
import { parseNote } from '../utils/markdown.js';
import { mergeFrontmatter, replaceBody, splitFrontmatter } from '../utils/frontmatter.js';
import { assignBacklinks } from '../utils/links.js';
import { describeError, walkVault, withFileLock } from '../utils/fs.js';
import { normalizeNotePath, resolveVaultPathStrict } from '../utils/paths.js';
import type { Note, SearchOptions, VaultOperationResult, VaultStats, VaultConfig } from '../types/index.js';

interface IndexEntry {
  note: Note;
  size: number;
  mtimeMs: number;
}

const DEFAULT_RESCAN_INTERVAL_MS = 1000;
const READ_CONCURRENCY = 32;

export class LocalConnector extends BaseConnector {
  private readonly root: string;
  private readonly rescanIntervalMs: number;
  private index: Map<string, IndexEntry> = new Map();
  private lastScan = 0;
  private scanning?: Promise<void>;
  private backlinksDirty = true;

  constructor(config: VaultConfig) {
    super(config);
    if (!config.path) {
      throw new Error('Local vault path is required');
    }
    this.root = path.resolve(config.path);
    this.rescanIntervalMs = config.rescanIntervalMs ?? DEFAULT_RESCAN_INTERVAL_MS;
  }

  get vaultPath(): string {
    return this.root;
  }

  invalidate(): void {
    this.lastScan = 0;
  }

  async initialize(): Promise<VaultOperationResult<void>> {
    try {
      // Verify vault path exists
      const stats = await fs.stat(this.root);
      if (!stats.isDirectory()) {
        return {
          success: false,
          error: `Path ${this.config.path} is not a directory`
        };
      }

      // Load all notes into the index
      await this.refresh(true);

      return { success: true };
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      return {
        success: false,
        error: missing
          ? `Failed to initialize local vault: folder not found: ${this.config.path}`
          : `Failed to initialize local vault: ${describeError(error, this.config.path)}`
      };
    }
  }

  async getNote(notePath: string): Promise<VaultOperationResult<Note>> {
    try {
      const relativePath = this.canonicalPath(normalizeNotePath(notePath));
      const note = await this.readNote(relativePath);

      // Backlinks come from every other note, so the index has to be current.
      await this.refresh();
      this.ensureBacklinks();

      return { success: true, data: this.index.get(relativePath)?.note ?? note };
    } catch (error) {
      return {
        success: false,
        error: `Failed to get note: ${describeError(error, notePath)}`
      };
    }
  }

  async getAllNotes(): Promise<VaultOperationResult<Note[]>> {
    try {
      await this.refresh();
      this.ensureBacklinks();

      // Sorted by path, so listings and resource lists come out the same
      // way every time regardless of the order files were discovered in.
      const notes = Array.from(this.index.values(), entry => entry.note).sort((a, b) =>
        a.path < b.path ? -1 : a.path > b.path ? 1 : 0
      );
      return { success: true, data: notes };
    } catch (error) {
      return {
        success: false,
        error: `Failed to get all notes: ${describeError(error)}`
      };
    }
  }

  async searchNotes(options: SearchOptions): Promise<VaultOperationResult<Note[]>> {
    try {
      const allNotes = await this.getAllNotes();
      if (!allNotes.success || !allNotes.data) {
        return allNotes;
      }

      return { success: true, data: this.filterNotes(allNotes.data, options) };
    } catch (error) {
      return {
        success: false,
        error: `Failed to search notes: ${describeError(error)}`
      };
    }
  }

  async createNote(notePath: string, content: string, frontmatter?: Record<string, any>, options: CreateNoteOptions = {}): Promise<VaultOperationResult<Note>> {
    try {
      this.assertWritable();

      const relativePath = this.canonicalPath(normalizeNotePath(notePath));
      const fullPath = await resolveVaultPathStrict(this.root, relativePath, this.pathOptions);

      // Frontmatter given separately is merged over any block in `content`.
      const text = frontmatter ? mergeFrontmatter(content, frontmatter) : content;

      // Ensure directory exists
      await fs.mkdir(path.dirname(fullPath), { recursive: true });

      try {
        // 'wx' fails if the file exists: creating a note must never silently
        // replace one that is already there.
        await fs.writeFile(fullPath, text, { encoding: 'utf-8', flag: options.overwrite ? 'w' : 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new Error(`Note already exists: ${relativePath} (use update_note to change it)`, { cause: error });
        }
        throw error;
      }

      // Parse the note to get full structure
      return await this.getNote(relativePath);
    } catch (error) {
      return {
        success: false,
        error: `Failed to create note: ${describeError(error, notePath)}`
      };
    }
  }

  async updateNote(notePath: string, content: string, frontmatter?: Record<string, any>): Promise<VaultOperationResult<Note>> {
    try {
      this.assertWritable();

      const relativePath = this.canonicalPath(normalizeNotePath(notePath));
      const fullPath = await resolveVaultPathStrict(this.root, relativePath, this.pathOptions);

      await withFileLock(fullPath, async () => {
        let existing: string;
        try {
          existing = await fs.readFile(fullPath, 'utf-8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            throw new Error(`Note not found: ${relativePath} (use create_note to create it)`, { cause: error });
          }
          throw error;
        }

        let text: string;
        if (frontmatter !== undefined) {
          // Frontmatter given explicitly replaces what the note had.
          text = mergeFrontmatter(content, frontmatter);
        } else if (splitFrontmatter(content).hasFrontmatter) {
          // The new content is a complete note with its own frontmatter.
          text = content;
        } else {
          // Body only: keep the existing frontmatter block exactly as it is.
          text = replaceBody(existing, content);
        }

        await fs.writeFile(fullPath, text, 'utf-8');
      });

      // Parse the note to get full structure
      return await this.getNote(relativePath);
    } catch (error) {
      return {
        success: false,
        error: `Failed to update note: ${describeError(error, notePath)}`
      };
    }
  }

  async deleteNote(notePath: string): Promise<VaultOperationResult<void>> {
    try {
      this.assertWritable();

      const relativePath = this.canonicalPath(normalizeNotePath(notePath));
      const fullPath = await resolveVaultPathStrict(this.root, relativePath, this.pathOptions);

      await fs.unlink(fullPath);
      if (this.index.delete(relativePath)) {
        this.backlinksDirty = true;
      }

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: `Failed to delete note: ${describeError(error, notePath)}`
      };
    }
  }

  protected async readRaw(notePath: string): Promise<string> {
    return fs.readFile(await resolveVaultPathStrict(this.root, notePath, this.pathOptions), 'utf-8');
  }

  protected async writeRaw(notePath: string, text: string): Promise<void> {
    const fullPath = await resolveVaultPathStrict(this.root, notePath, this.pathOptions);
    await withFileLock(fullPath, () => fs.writeFile(fullPath, text, 'utf-8'));
  }

  protected async renameFile(from: string, to: string): Promise<void> {
    const fromPath = await resolveVaultPathStrict(this.root, from, this.pathOptions);
    const toPath = await resolveVaultPathStrict(this.root, to, this.pathOptions);

    // rename() replaces whatever is at the destination; it must be free, or
    // be this very file under another letter case.
    try {
      const [existing, source] = await Promise.all([fs.lstat(toPath), fs.lstat(fromPath)]);
      if (existing.ino !== source.ino || existing.dev !== source.dev) {
        throw new Error(`A file already exists at ${to}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    await fs.mkdir(path.dirname(toPath), { recursive: true });
    await fs.rename(fromPath, toPath);
    if (this.index.delete(from)) {
      this.backlinksDirty = true;
    }
  }

  async getStats(): Promise<VaultOperationResult<VaultStats>> {
    try {
      const allNotes = await this.getAllNotes();
      if (!allNotes.success || !allNotes.data) {
        return { success: false, error: 'Failed to get notes for stats' };
      }

      return { success: true, data: this.computeStats(allNotes.data) };
    } catch (error) {
      return {
        success: false,
        error: `Failed to get stats: ${describeError(error)}`
      };
    }
  }

  async listFolders(): Promise<VaultOperationResult<string[]>> {
    try {
      const notes = await this.getAllNotes();
      if (!notes.success || !notes.data) {
        return { success: false, error: notes.error ?? 'Failed to list folders' };
      }

      return { success: true, data: this.collectFolders(notes.data) };
    } catch (error) {
      return {
        success: false,
        error: `Failed to list folders: ${describeError(error)}`
      };
    }
  }

  async listTags(): Promise<VaultOperationResult<string[]>> {
    try {
      const notes = await this.getAllNotes();
      if (!notes.success || !notes.data) {
        return { success: false, error: notes.error ?? 'Failed to list tags' };
      }

      return { success: true, data: this.collectTags(notes.data) };
    } catch (error) {
      return {
        success: false,
        error: `Failed to list tags: ${describeError(error)}`
      };
    }
  }

  async close(): Promise<void> {
    await this.scanning?.catch(() => undefined);
    this.index.clear();
    this.backlinksDirty = true;
    this.lastScan = 0;
  }

  // Private helper methods

  /**
   * Bring the index in line with the vault folder.
   *
   * Obsidian and sync tools change files behind the server's back, so the
   * folder itself is the source of truth: every file's size and modification
   * time is compared with what was indexed, and only files that differ are
   * read again. Checks are spaced `rescanIntervalMs` apart; the server's own
   * writes update the index directly and never wait for one.
   */
  private refresh(force = false): Promise<void> {
    if (this.scanning) {
      return this.scanning;
    }
    if (!force && Date.now() - this.lastScan < this.rescanIntervalMs) {
      return Promise.resolve();
    }

    this.scanning = this.scan().finally(() => {
      this.scanning = undefined;
      this.lastScan = Date.now();
    });
    return this.scanning;
  }

  private async scan(): Promise<void> {
    const files = await walkVault(this.root, {
      extensions: ['.md'],
      allowSymlinkEscape: this.pathOptions.allowSymlinkEscape
    });

    const present = new Set<string>();
    const stale = files.filter(file => {
      present.add(file.relativePath);
      const entry = this.index.get(file.relativePath);
      return !entry || entry.size !== file.size || entry.mtimeMs !== file.mtime.getTime();
    });

    for (let offset = 0; offset < stale.length; offset += READ_CONCURRENCY) {
      await Promise.all(
        stale.slice(offset, offset + READ_CONCURRENCY).map(async file => {
          try {
            const content = await fs.readFile(file.absolutePath, 'utf-8');
            this.index.set(file.relativePath, {
              note: parseNote(file.relativePath, content, file),
              size: file.size,
              mtimeMs: file.mtime.getTime()
            });
            this.backlinksDirty = true;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
              console.error(`Failed to read note ${file.relativePath}: ${describeError(error)}`);
            }
            present.delete(file.relativePath);
          }
        })
      );
    }

    for (const relativePath of this.index.keys()) {
      if (!present.has(relativePath)) {
        this.index.delete(relativePath);
        this.backlinksDirty = true;
      }
    }
  }

  /**
   * Read one note from disk and put it in the index.
   */
  private async readNote(relativePath: string): Promise<Note> {
    const fullPath = await resolveVaultPathStrict(this.root, relativePath, this.pathOptions);

    let content: string;
    let stats;
    try {
      content = await fs.readFile(fullPath, 'utf-8');
      stats = await fs.stat(fullPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        // The note is gone; make sure the index agrees.
        if (this.index.delete(relativePath)) {
          this.backlinksDirty = true;
        }
        throw new Error(`Note not found: ${relativePath}`, { cause: error });
      }
      throw error;
    }

    const note = parseNote(relativePath, content, stats);
    const entry = this.index.get(relativePath);
    if (!entry || entry.size !== stats.size || entry.mtimeMs !== stats.mtime.getTime()) {
      this.index.set(relativePath, { note, size: stats.size, mtimeMs: stats.mtime.getTime() });
      this.backlinksDirty = true;
      return note;
    }

    return entry.note;
  }

  /**
   * Map a path onto the spelling the vault already uses for that note.
   *
   * Vaults usually live on case-insensitive file systems, where `notes/Plan.md`
   * and `Notes/plan.md` are one file; treating them as two would index the
   * same note twice.
   */
  private canonicalPath(relativePath: string): string {
    if (this.index.has(relativePath)) {
      return relativePath;
    }

    const wanted = relativePath.toLowerCase();
    for (const key of this.index.keys()) {
      if (key.toLowerCase() === wanted) {
        return key;
      }
    }

    return relativePath;
  }

  private ensureBacklinks(): void {
    if (!this.backlinksDirty) {
      return;
    }
    assignBacklinks(Array.from(this.index.values(), entry => entry.note));
    this.backlinksDirty = false;
  }
}
