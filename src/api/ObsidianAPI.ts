/**
 * Obsidian API integration layer
 * Controls the running Obsidian app through the "Local REST API" community
 * plugin (https://github.com/coddingtonbear/obsidian-local-rest-api), with the
 * Obsidian URI protocol as a fallback for opening notes.
 */

import type { VaultOperationResult } from '../types/index.js';
import { errorMessage } from '../utils/errors.js';
import { HttpClient, HttpError, encodePath } from '../utils/http.js';
import { normalizeVaultRelativePath, resolveVaultPath } from '../utils/paths.js';

export interface ObsidianAPIConfig {
  /**
   * Base URL of the Local REST API plugin, e.g. `http://127.0.0.1:27123`
   * (plain HTTP, has to be enabled in the plugin) or `https://127.0.0.1:27124`.
   */
  restApiUrl?: string;
  apiKey?: string;
  vaultName?: string;
}

export interface OpenNoteOptions {
  newLeaf?: boolean;
}

export interface ObsidianCommand {
  id: string;
  name: string;
}

export interface CommandResult {
  success: boolean;
  result?: any;
  error?: string;
}

function describe(error: unknown): string {
  if (error instanceof HttpError) {
    // The plugin answers errors with { message, errorCode }.
    try {
      const body = JSON.parse(error.body);
      if (body && typeof body.message === 'string') {
        return `${error.message}: ${body.message}`;
      }
    } catch {
      // Not JSON; the status line is all there is.
    }
  }
  return errorMessage(error);
}

/**
 * Integration with Obsidian's advanced features
 */
export class ObsidianAPI {
  private client?: HttpClient;
  private config: ObsidianAPIConfig;

  constructor(config: ObsidianAPIConfig = {}) {
    this.config = config;

    if (config.restApiUrl) {
      this.client = new HttpClient({
        baseUrl: config.restApiUrl,
        apiKey: config.apiKey,
        timeoutMs: 5000
      });
    }
  }

  /**
   * True when the REST API is configured (as opposed to URI-only operation)
   */
  get hasRestApi(): boolean {
    return this.client !== undefined;
  }

  /**
   * Check if Obsidian REST API is available
   */
  async isAvailable(): Promise<boolean> {
    if (!this.client) {
      return false;
    }

    try {
      await this.client.get('/');
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Open a note in Obsidian
   */
  async openNote(path: string, options: OpenNoteOptions = {}): Promise<VaultOperationResult<string | void>> {
    try {
      const file = normalizeVaultRelativePath(path);
      // Same rules as any vault path: relative, no `..` segments.
      resolveVaultPath('/', file);

      if (this.client) {
        // Use REST API
        await this.client.post(`/open/${encodePath(file)}`, undefined, {
          query: { newLeaf: options.newLeaf ? 'true' : undefined }
        });
        return { success: true };
      } else if (this.config.vaultName) {
        // Use URI protocol
        const uri = this.buildObsidianURI('open', {
          vault: this.config.vaultName,
          file,
          newpane: options.newLeaf ? 'true' : undefined
        });

        // A Node.js process cannot follow a URI itself; the client application
        // (or the user) opens it.
        return {
          success: true,
          data: uri
        };
      }

      return {
        success: false,
        error: 'No Obsidian API connection configured'
      };
    } catch (error) {
      return {
        success: false,
        error: `Failed to open note: ${describe(error)}`
      };
    }
  }

  /**
   * Execute an Obsidian command
   */
  async executeCommand(commandId: string): Promise<CommandResult> {
    try {
      if (!this.client) {
        return {
          success: false,
          error: 'REST API not configured'
        };
      }
      if (typeof commandId !== 'string' || commandId.trim().length === 0) {
        return {
          success: false,
          error: 'Command id is required'
        };
      }

      const response = await this.client.post(`/commands/${encodeURIComponent(commandId.trim())}/`);

      return {
        success: true,
        result: response.data
      };
    } catch (error) {
      return {
        success: false,
        error: `Failed to execute command: ${describe(error)}`
      };
    }
  }

  /**
   * Get active file in Obsidian
   */
  async getActiveFile(): Promise<VaultOperationResult<any>> {
    try {
      if (!this.client) {
        return {
          success: false,
          error: 'REST API not configured'
        };
      }

      // The note+json representation carries the path along with the content.
      const response = await this.client.get('/active/', {
        accept: 'application/vnd.olrapi.note+json'
      });
      return {
        success: true,
        data: response.data
      };
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        return { success: false, error: 'No file is active in Obsidian' };
      }
      return {
        success: false,
        error: `Failed to get active file: ${describe(error)}`
      };
    }
  }

  /**
   * Get list of available commands
   */
  async listCommands(): Promise<VaultOperationResult<ObsidianCommand[]>> {
    try {
      if (!this.client) {
        return {
          success: false,
          error: 'REST API not configured'
        };
      }

      const response = await this.client.get('/commands/');
      const commands = Array.isArray(response.data) ? response.data : response.data?.commands;
      return {
        success: true,
        data: Array.isArray(commands) ? commands : []
      };
    } catch (error) {
      return {
        success: false,
        error: `Failed to list commands: ${describe(error)}`
      };
    }
  }

  /**
   * Build an Obsidian URI
   */
  private buildObsidianURI(action: string, params: Record<string, string | undefined>): string {
    const cleanParams = Object.entries(params)
      .filter(([_, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${encodeURIComponent(value!)}`)
      .join('&');

    return `obsidian://${action}?${cleanParams}`;
  }

  /**
   * Close the API connection
   */
  close(): void {
    // Clean up resources if needed
  }
}
