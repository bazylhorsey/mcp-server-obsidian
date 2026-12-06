/**
 * Remote vault connector via HTTP/REST API
 * Connects to a self-hosted sync server that implements the small REST
 * contract described in docs/VAULT_TYPES.md.
 */

import { BaseConnector } from './BaseConnector.js';
import type { CreateNoteOptions } from './BaseConnector.js';
import { parseNote } from '../utils/markdown.js';
import { mergeFrontmatter, replaceBody, splitFrontmatter } from '../utils/frontmatter.js';
import { assignBacklinks } from '../utils/links.js';
import { errorMessage } from '../utils/errors.js';
import { HttpClient, HttpError, encodePath } from '../utils/http.js';
import { normalizeNotePath, resolveVaultPath } from '../utils/paths.js';
import type { Note, SearchOptions, VaultOperationResult, VaultStats, VaultConfig } from '../types/index.js';

function describe(error: unknown): string {
  return errorMessage(error);
}

export class RemoteConnector extends BaseConnector {
  private client: HttpClient;
  private notesCache: Map<string, Note> = new Map();
  private syncInterval?: NodeJS.Timeout;
  private synced = false;

  constructor(config: VaultConfig) {
    super(config);

    if (!config.url) {
      throw new Error('Remote vault URL is required');
    }

    this.client = new HttpClient({
      baseUrl: config.url,
      apiKey: config.apiKey,
      timeoutMs: 10000
    });
  }

  async initialize(): Promise<VaultOperationResult<void>> {
    try {
      // Test connection
      await this.client.get('/');

      // Initial sync
      await this.syncVault();

      // Setup periodic sync if configured
      if (this.config.syncInterval && this.config.syncInterval > 0) {
        this.syncInterval = setInterval(() => {
          this.syncVault().catch(err => console.error('Sync error:', describe(err)));
        }, this.config.syncInterval);
        // A sync timer must not keep the process alive once the client is gone.
        this.syncInterval.unref();
      }

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: `Failed to initialize remote vault: ${describe(error)}`
      };
    }
  }

  async getNote(notePath: string): Promise<VaultOperationResult<Note>> {
    try {
      const path = this.normalizePath(notePath);

      // The server is the source of truth; the cache only answers when the
      // server cannot be reached.
      let note: Note;
      try {
        note = await this.fetchNote(path);
      } catch (error) {
        const cached = this.notesCache.get(path);
        if (cached && !(error instanceof HttpError)) {
          return { success: true, data: cached };
        }
        if (error instanceof HttpError && error.status === 404) {
          this.notesCache.delete(path);
          throw new Error(`Note not found: ${path}`, { cause: error });
        }
        throw error;
      }

      this.notesCache.set(path, note);
      this.refreshBacklinks();

      return { success: true, data: note };
    } catch (error) {
      return {
        success: false,
        error: `Failed to get note: ${describe(error)}`
      };
    }
  }

  async getAllNotes(): Promise<VaultOperationResult<Note[]>> {
    try {
      if (!this.synced) {
        await this.syncVault();
      }

      return { success: true, data: Array.from(this.notesCache.values()) };
    } catch (error) {
      return {
        success: false,
        error: `Failed to get all notes: ${describe(error)}`
      };
    }
  }

  async searchNotes(options: SearchOptions): Promise<VaultOperationResult<Note[]>> {
    try {
      // Try server-side search first
      try {
        const response = await this.client.post('/search', options);
        if (Array.isArray(response.data?.notes)) {
          return { success: true, data: response.data.notes };
        }
      } catch {
        // Fall back to client-side search
      }

      // Client-side search fallback
      const allNotes = await this.getAllNotes();
      if (!allNotes.success || !allNotes.data) {
        return allNotes;
      }

      return { success: true, data: this.filterNotes(allNotes.data, options) };
    } catch (error) {
      return {
        success: false,
        error: `Failed to search notes: ${describe(error)}`
      };
    }
  }

  async createNote(notePath: string, content: string, frontmatter?: Record<string, any>, options: CreateNoteOptions = {}): Promise<VaultOperationResult<Note>> {
    try {
      this.assertWritable();
      const path = this.normalizePath(notePath);

      if (!options.overwrite && (await this.exists(path))) {
        throw new Error(`Note already exists: ${path} (use update_note to change it)`);
      }

      const serialized = frontmatter ? mergeFrontmatter(content, frontmatter) : content;

      await this.client.post(`/vault/${encodePath(path)}`, {
        content: serialized
      });

      this.notesCache.delete(path);
      return await this.getNote(path);
    } catch (error) {
      return {
        success: false,
        error: `Failed to create note: ${describe(error)}`
      };
    }
  }

  async updateNote(notePath: string, content: string, frontmatter?: Record<string, any>): Promise<VaultOperationResult<Note>> {
    try {
      this.assertWritable();
      const path = this.normalizePath(notePath);

      let serialized: string;
      if (frontmatter !== undefined) {
        serialized = mergeFrontmatter(content, frontmatter);
      } else if (splitFrontmatter(content).hasFrontmatter) {
        serialized = content;
      } else {
        // Body only: keep the frontmatter the note already has.
        let existing: string;
        try {
          existing = await this.fetchRaw(path);
        } catch (error) {
          if (error instanceof HttpError && error.status === 404) {
            throw new Error(`Note not found: ${path} (use create_note to create it)`, { cause: error });
          }
          throw error;
        }
        serialized = replaceBody(existing, content);
      }

      await this.client.put(`/vault/${encodePath(path)}`, {
        content: serialized
      });

      // Clear cache and refetch
      this.notesCache.delete(path);
      return await this.getNote(path);
    } catch (error) {
      return {
        success: false,
        error: `Failed to update note: ${describe(error)}`
      };
    }
  }

  async deleteNote(notePath: string): Promise<VaultOperationResult<void>> {
    try {
      this.assertWritable();
      const path = this.normalizePath(notePath);

      await this.client.delete(`/vault/${encodePath(path)}`);
      this.notesCache.delete(path);
      this.refreshBacklinks();

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: `Failed to delete note: ${describe(error)}`
      };
    }
  }

  protected readRaw(notePath: string): Promise<string> {
    return this.fetchRaw(this.normalizePath(notePath));
  }

  protected async writeRaw(notePath: string, text: string): Promise<void> {
    const path = this.normalizePath(notePath);
    await this.client.put(`/vault/${encodePath(path)}`, { content: text });
    this.notesCache.delete(path);
  }

  protected async renameFile(from: string, to: string): Promise<void> {
    const fromPath = this.normalizePath(from);
    const toPath = this.normalizePath(to);
    if (fromPath.toLowerCase() === toPath.toLowerCase()) {
      // The server may treat both spellings as one file: writing the new one
      // and deleting the old one could delete the note.
      throw new Error('A remote vault cannot change only the letter case of a note path');
    }
    if (await this.exists(toPath)) {
      throw new Error(`A note already exists at ${toPath}`);
    }

    await this.client.post(`/vault/${encodePath(toPath)}`, { content: await this.fetchRaw(fromPath) });
    await this.client.delete(`/vault/${encodePath(fromPath)}`);
    this.notesCache.delete(fromPath);
    this.notesCache.delete(toPath);
  }

  invalidate(): void {
    // Several notes changed at once; read the vault again on the next request.
    this.synced = false;
  }

  async getStats(): Promise<VaultOperationResult<VaultStats>> {
    try {
      // Try server-side stats first
      try {
        const response = await this.client.get('/stats');
        if (response.data && typeof response.data === 'object' && typeof response.data.noteCount === 'number') {
          return { success: true, data: response.data };
        }
      } catch {
        // Fall back to client-side calculation
      }

      // Client-side stats calculation
      const allNotes = await this.getAllNotes();
      if (!allNotes.success || !allNotes.data) {
        return { success: false, error: 'Failed to get notes for stats' };
      }

      return { success: true, data: this.computeStats(allNotes.data) };
    } catch (error) {
      return {
        success: false,
        error: `Failed to get stats: ${describe(error)}`
      };
    }
  }

  async listFolders(): Promise<VaultOperationResult<string[]>> {
    try {
      const response = await this.client.get('/folders');
      if (Array.isArray(response.data)) {
        return { success: true, data: response.data };
      }
    } catch {
      // Fall through to extracting from notes
    }

    const notes = await this.getAllNotes();
    if (!notes.success || !notes.data) {
      return { success: false, error: 'Failed to list folders' };
    }

    return { success: true, data: this.collectFolders(notes.data) };
  }

  async listTags(): Promise<VaultOperationResult<string[]>> {
    try {
      const response = await this.client.get('/tags');
      if (Array.isArray(response.data)) {
        return { success: true, data: response.data };
      }
    } catch {
      // Fall through to extracting from notes
    }

    const notes = await this.getAllNotes();
    if (!notes.success || !notes.data) {
      return { success: false, error: 'Failed to list tags' };
    }

    return { success: true, data: this.collectTags(notes.data) };
  }

  async close(): Promise<void> {
    if (this.syncInterval) {
      clearInterval(this.syncInterval);
      this.syncInterval = undefined;
    }
    this.notesCache.clear();
    this.synced = false;
  }

  // Private helper methods

  private normalizePath(notePath: string): string {
    const path = normalizeNotePath(notePath);
    // Same rules as a local vault: no absolute paths, no `..` segments.
    resolveVaultPath('/', path);
    return path;
  }

  private async fetchRaw(path: string): Promise<string> {
    const response = await this.client.get(`/vault/${encodePath(path)}`);
    const data = response.data;

    if (typeof data === 'string') {
      return data;
    }
    if (data && typeof data === 'object' && typeof data.content === 'string') {
      return data.content;
    }
    return '';
  }

  private async fetchNote(path: string): Promise<Note> {
    return parseNote(path, await this.fetchRaw(path));
  }

  private async exists(path: string): Promise<boolean> {
    try {
      await this.client.get(`/vault/${encodePath(path)}`);
      return true;
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        return false;
      }
      throw error;
    }
  }

  private refreshBacklinks(): void {
    assignBacklinks(this.notesCache.values());
  }

  private async syncVault(): Promise<void> {
    const response = await this.client.get('/vault');
    const notes = Array.isArray(response.data) ? response.data : response.data?.notes;

    if (!Array.isArray(notes)) {
      throw new Error('Unexpected response from GET /vault: expected an array of notes or { "notes": [...] }');
    }

    const fresh = new Map<string, Note>();

    for (const noteData of notes) {
      try {
        const rawPath = noteData?.path ?? noteData?.name;
        if (typeof rawPath !== 'string' || rawPath.length === 0) {
          continue;
        }

        // An empty note is still a note.
        const content = typeof noteData.content === 'string' ? noteData.content : '';
        const path = this.normalizePath(rawPath);
        fresh.set(path, parseNote(path, content));
      } catch (error) {
        console.error('Failed to parse note:', describe(error));
      }
    }

    this.notesCache = fresh;
    this.synced = true;
    this.refreshBacklinks();
  }
}
