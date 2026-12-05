/**
 * Core types for the Obsidian MCP server
 */

/**
 * Represents an Obsidian note with metadata
 */
export interface Note {
  path: string;
  title: string;
  content: string;
  frontmatter?: Record<string, any>;
  tags?: string[];
  links?: Link[];
  backlinks?: Link[];
  createdAt?: Date;
  modifiedAt?: Date;
  /** Set when the note has a frontmatter block that is not valid YAML. */
  frontmatterError?: string;
}

/**
 * Represents a link between notes
 */
export interface Link {
  source: string;
  target: string;
  type: 'internal' | 'embed' | 'external';
  text?: string;
  /** Heading or block reference after `#`, e.g. `Heading` in [[Note#Heading]]. */
  subpath?: string;
}

/**
 * Configuration for a vault
 */
export interface VaultConfig {
  name: string;
  type: 'local' | 'remote';
  path?: string;
  url?: string;
  apiKey?: string;
  syncInterval?: number;
  /** Refuse every tool that would create, change or delete something. */
  readOnly?: boolean;
  /**
   * Local vaults: follow symbolic links that lead outside the vault folder.
   * Off by default.
   */
  allowSymlinksOutsideVault?: boolean;
  /**
   * Local vaults: minimum time between checks of the vault folder for
   * changes made by other programs, in milliseconds. Defaults to 1000.
   */
  rescanIntervalMs?: number;
  /** Per-vault override of the top-level `periodicNotes` settings. */
  periodicNotes?: PeriodicNotesConfigInput;
  /** Per-vault override of the top-level `templates` settings. */
  templates?: TemplatesConfigInput;
}

/**
 * Search options for notes
 */
export interface SearchOptions {
  query: string;
  tags?: string[];
  folder?: string;
  limit?: number;
  includeContent?: boolean;
}

/**
 * Knowledge graph node
 */
export interface GraphNode {
  id: string;
  title: string;
  /**
   * `unresolved` is a link target that does not exist (yet); `attachment` is
   * a linked or embedded file that is not a note.
   */
  type: 'note' | 'tag' | 'folder' | 'unresolved' | 'attachment';
  metadata?: Record<string, any>;
}

/**
 * Knowledge graph edge
 */
export interface GraphEdge {
  source: string;
  target: string;
  type: string;
  weight?: number;
}

/**
 * Complete knowledge graph
 */
export interface KnowledgeGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/**
 * Result of a vault operation
 */
export interface VaultOperationResult<T = any> {
  success: boolean;
  data?: T;
  error?: string;
}

/**
 * Statistics about a vault
 */
export interface VaultStats {
  noteCount: number;
  totalWords: number;
  totalLinks: number;
  /** Tag -> number of notes using it. A plain object so that it survives JSON. */
  tags: Record<string, number>;
  lastModified?: Date;
}

import type { PeriodicNotesConfigInput } from './periodic.js';
import type { TemplatesConfigInput } from './template.js';

// Re-export canvas types
export * from './canvas.js';

// Re-export dataview types
export * from './dataview.js';

// Re-export template types
export * from './template.js';

// Re-export periodic notes types
export * from './periodic.js';
