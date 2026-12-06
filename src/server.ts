/**
 * Obsidian MCP Server
 * Provides access to Obsidian vaults through the Model Context Protocol
 */

import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { LocalConnector } from './connectors/LocalConnector.js';
import { RemoteConnector } from './connectors/RemoteConnector.js';
import { BaseConnector } from './connectors/BaseConnector.js';
import { ObsidianAPI } from './api/ObsidianAPI.js';
import { KnowledgeGraphService } from './services/KnowledgeGraph.js';
import { CanvasService } from './services/CanvasService.js';
import { DataviewService } from './services/DataviewService.js';
import { TemplateService } from './services/TemplateService.js';
import { PeriodicNotesService } from './services/PeriodicNotesService.js';
import type { PeriodicNotesOverrides } from './services/PeriodicNotesService.js';
import { parseLocalDate } from './utils/date.js';
import { errorMessage } from './utils/errors.js';
import { encodePath } from './utils/http.js';
import { normalizeNotePath } from './utils/paths.js';
import type { VaultRoot } from './utils/paths.js';
import type { ServerConfig } from './utils/config.js';
import type { DataviewQuery, Note, PeriodicNoteType, PeriodicNotesConfigInput } from './types/index.js';

export interface ServerInfo {
  name: string;
  version: string;
}

const PERIODS = ['daily', 'weekly', 'monthly', 'yearly'] as const;
const PERIOD_NOUN: Record<PeriodicNoteType, string> = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' };

// Tool behaviour hints for clients (which calls are safe to run unprompted).
const READ_ONLY: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
const CREATES: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const CHANGES: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

const vaultArg = z
  .string()
  .optional()
  .describe('Vault name. May be omitted when only one vault is configured; see list_vaults.');

const frontmatterArg = z.record(z.string(), z.unknown());
const variablesArg = z.record(z.string(), z.unknown());

function textResult(value: unknown): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value, null, 2) ?? 'null' }],
  };
}

function errorResult(error: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          error: errorMessage(error),
        }),
      },
    ],
    isError: true,
  };
}

/**
 * Services report failure as `{ success: false, error }`. A failed operation
 * has to reach the client as a tool error, not as a successful result that
 * merely says it failed.
 */
function toToolResult(value: unknown): CallToolResult {
  if (value !== null && typeof value === 'object' && (value as { success?: unknown }).success === false) {
    return errorResult((value as { error?: unknown }).error ?? 'Operation failed');
  }
  return textResult(value);
}

export class ObsidianMCPServer {
  readonly mcp: McpServer;
  private connectors: Map<string, BaseConnector> = new Map();
  private failedVaults: Map<string, { type: string; error: string }> = new Map();
  private obsidianApi?: ObsidianAPI;
  private canvasService: CanvasService;
  private templateService: TemplateService;
  private periodicNotesService: PeriodicNotesService;
  private config: ServerConfig;

  constructor(config: ServerConfig, info: ServerInfo) {
    this.config = config;
    this.mcp = new McpServer({
      name: info.name,
      version: info.version,
    });

    this.canvasService = new CanvasService();
    this.templateService = new TemplateService();
    this.periodicNotesService = new PeriodicNotesService(undefined, this.templateService);

    if (config.obsidianApi && (config.obsidianApi.restApiUrl || config.obsidianApi.vaultName)) {
      this.obsidianApi = new ObsidianAPI(config.obsidianApi);
    }

    this.setupHandlers();
  }

  /**
   * Names of the vaults that are ready for use
   */
  get vaultNames(): string[] {
    return Array.from(this.connectors.keys());
  }

  private setupHandlers(): void {
    this.registerVaultTools();
    this.registerNoteTools();
    this.registerGraphTools();
    this.registerCanvasTools();
    this.registerDataviewTools();
    this.registerTemplateTools();
    this.registerPeriodicNoteTools();
    if (this.obsidianApi) {
      this.registerObsidianTools(this.obsidianApi);
    }
    this.registerResources();
  }

  // Helpers

  private tool<Shape extends z.ZodRawShape>(
    name: string,
    definition: { title: string; description: string; annotations: ToolAnnotations; inputSchema: Shape },
    handler: (args: z.infer<z.ZodObject<Shape>>) => unknown
  ): void {
    this.mcp.registerTool(name, definition, (async (args: z.infer<z.ZodObject<Shape>>) => {
      try {
        return toToolResult(await handler(args));
      } catch (error) {
        return errorResult(error);
      }
    }) as any);
  }

  private getConnector(vault: string | undefined): BaseConnector {
    if (vault === undefined || vault === '') {
      if (this.connectors.size === 1) {
        return this.connectors.values().next().value!;
      }
      if (this.connectors.size === 0) {
        throw new Error('No vault is available. Check the server configuration and its startup log.');
      }
      throw new Error(`Several vaults are configured; pass "vault" (one of: ${this.vaultNames.join(', ')})`);
    }

    const connector = this.connectors.get(vault);
    if (!connector) {
      const failed = this.failedVaults.get(vault);
      if (failed) {
        throw new Error(`Vault "${vault}" could not be opened: ${failed.error}`);
      }
      const available = this.vaultNames.length > 0 ? this.vaultNames.join(', ') : 'none';
      throw new Error(`Vault "${vault}" not found (available: ${available})`);
    }
    return connector;
  }

  /**
   * Canvas, template and periodic-note tools work on files directly and need
   * a vault that is a folder on this machine.
   */
  private getLocalVault(vault: string | undefined): { connector: BaseConnector; root: VaultRoot } {
    const connector = this.getConnector(vault);
    if (connector.type !== 'local' || !connector.vaultPath) {
      throw new Error(`Vault "${connector.name}" is not a local vault`);
    }
    return {
      connector,
      root: { path: connector.vaultPath, allowSymlinkEscape: connector.pathOptions.allowSymlinkEscape },
    };
  }

  private async getNotes(connector: BaseConnector): Promise<Note[]> {
    const notesResult = await connector.getAllNotes();
    if (!notesResult.success || !notesResult.data) {
      throw new Error(notesResult.error || 'Failed to get notes');
    }
    return notesResult.data;
  }

  private async getGraph(connector: BaseConnector): Promise<{ graph: KnowledgeGraphService; notes: Note[] }> {
    const notes = await this.getNotes(connector);
    const graph = new KnowledgeGraphService();
    graph.updateNotes(notes);
    return { graph, notes };
  }

  /**
   * The spelling of `notePath` used by the vault, or an error if there is no
   * such note.
   */
  private requireNote(notes: Note[], notePath: string): string {
    const wanted = normalizeNotePath(notePath).toLowerCase();
    const note = notes.find(candidate => candidate.path.toLowerCase() === wanted);
    if (!note) {
      throw new Error(`Note not found: ${notePath}`);
    }
    return note.path;
  }

  private overridesFor(connector: BaseConnector): PeriodicNotesOverrides {
    const vault = connector.vaultConfig;
    const periodicNotes: PeriodicNotesConfigInput = {};

    for (const period of PERIODS) {
      const merged = { ...this.config.periodicNotes?.[period], ...vault.periodicNotes?.[period] };
      if (Object.keys(merged).length > 0) {
        periodicNotes[period] = merged;
      }
    }

    return {
      periodicNotes,
      templates: { ...this.config.templates, ...vault.templates },
    };
  }

  private parseDate(value: string | undefined): Date | undefined {
    return value === undefined || value === '' ? undefined : parseLocalDate(value);
  }

  // Tools

  private registerVaultTools(): void {
    this.tool(
      'list_vaults',
      {
        title: 'List vaults',
        description:
          'List the vaults this server is configured with: each one\'s name, type (local or remote), whether it is read-only, and whether it opened (with the error if not). Call it first when several vaults are configured: the other tools take one of these names as "vault". Read-only.',
        annotations: READ_ONLY,
        inputSchema: {},
      },
      () => [
        ...Array.from(this.connectors.values(), connector => ({
          name: connector.name,
          type: connector.type,
          readOnly: connector.readOnly,
          status: 'ready',
        })),
        ...Array.from(this.failedVaults.entries(), ([name, failed]) => ({
          name,
          type: failed.type,
          status: 'unavailable',
          error: failed.error,
        })),
      ]
    );

    this.tool(
      'get_vault_stats',
      {
        title: 'Get vault statistics',
        description:
          'Count a vault\'s notes, words and links, how many notes use each tag, and when a note last changed. Use it for an overview of a vault\'s size; use list_tags for just the tag names and analyze_graph for how the notes connect. Read-only; reads every note.',
        annotations: READ_ONLY,
        inputSchema: { vault: vaultArg },
      },
      args => this.getConnector(args.vault).getStats()
    );

    this.tool(
      'list_tags',
      {
        title: 'List tags',
        description:
          'List every tag used in a vault, from #tags in note bodies and the tags frontmatter property, sorted and without counts. Nested tags are listed in full (project/alpha). For how many notes use each tag use get_vault_stats; to find the notes with a tag use search_notes with "tags". Read-only.',
        annotations: READ_ONLY,
        inputSchema: { vault: vaultArg },
      },
      args => this.getConnector(args.vault).listTags()
    );

    this.tool(
      'list_folders',
      {
        title: 'List folders',
        description:
          'List every folder in a vault that contains at least one note, including the folders above it, sorted. Empty folders and hidden ones (.obsidian, .trash) are not listed. To see the notes in a folder use list_notes. Read-only.',
        annotations: READ_ONLY,
        inputSchema: { vault: vaultArg },
      },
      args => this.getConnector(args.vault).listFolders()
    );
  }

  private registerNoteTools(): void {
    this.tool(
      'get_note',
      {
        title: 'Get note',
        description:
          'Read one note: its Markdown body, parsed frontmatter, title, tags, outgoing links and backlinks (links to it from other notes). Use it when you know the path; find the path first with search_notes or list_notes. Fails if there is no such note. Read-only.',
        annotations: READ_ONLY,
        inputSchema: {
          vault: vaultArg,
          path: z.string().min(1).describe('Path to the note, relative to the vault (".md" may be omitted)'),
        },
      },
      args => this.getConnector(args.vault).getNote(args.path)
    );

    this.tool(
      'list_notes',
      {
        title: 'List notes',
        description:
          'List the notes in a vault, or in one folder and the folders below it, with each note\'s path, title and last-modified time, sorted by path and without content. Use it to see what exists or to page through a large vault with limit and offset; "total" is the number of notes before paging. To find notes by text or tag use search_notes; to read one use get_note. Read-only.',
        annotations: READ_ONLY,
        inputSchema: {
          vault: vaultArg,
          folder: z.string().optional().describe('Only notes inside this folder, e.g. "Projects" (default: the whole vault)'),
          limit: z.number().int().positive().max(1000).optional().describe('Maximum number of notes to return (default: 200)'),
          offset: z.number().int().nonnegative().optional().describe('Number of notes to skip, for paging (default: 0)'),
        },
      },
      async args => {
        let notes = await this.getNotes(this.getConnector(args.vault));
        const folder = (args.folder ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (folder) {
          const prefix = `${folder.toLowerCase()}/`;
          notes = notes.filter(note => note.path.toLowerCase().startsWith(prefix));
        }
        const offset = args.offset ?? 0;
        const page = notes.slice(offset, offset + (args.limit ?? 200));
        return {
          total: notes.length,
          offset,
          notes: page.map(note => ({ path: note.path, title: note.title, modified: note.modifiedAt })),
        };
      }
    );

    this.tool(
      'search_notes',
      {
        title: 'Search notes',
        description:
          'Find notes whose title, path or content contains the query, as a case-insensitive substring (not a regex or fuzzy match), optionally only notes with one of the given tags or inside a folder. Returns whole notes including content, so set "limit" on a large vault. To filter by frontmatter values use dataview_query; to list notes without content use list_notes. Read-only.',
        annotations: READ_ONLY,
        inputSchema: {
          vault: vaultArg,
          query: z.string().describe('Search query (an empty string matches every note)'),
          tags: z.array(z.string()).optional().describe('Only notes with at least one of these tags'),
          folder: z.string().optional().describe('Only notes inside this folder'),
          limit: z.number().int().positive().optional().describe('Maximum number of results'),
        },
      },
      args =>
        this.getConnector(args.vault).searchNotes({
          query: args.query,
          tags: args.tags,
          folder: args.folder,
          limit: args.limit,
          includeContent: true,
        })
    );

    this.tool(
      'create_note',
      {
        title: 'Create note',
        description:
          'Create a Markdown note at a path, creating any missing folders. Frontmatter can be passed as an object or written in content as a --- block. Fails if a note is already there unless "overwrite" is true, which replaces that note entirely. Returns the new note. To start from a template use create_from_template; to change a note use update_note.',
        annotations: CREATES,
        inputSchema: {
          vault: vaultArg,
          path: z.string().min(1).describe('Path for the new note, relative to the vault'),
          content: z.string().describe('Note content (Markdown)'),
          frontmatter: frontmatterArg.optional().describe('Frontmatter metadata'),
          overwrite: z.boolean().optional().describe('Replace an existing note instead of failing (default: false)'),
        },
      },
      args =>
        this.getConnector(args.vault).createNote(args.path, args.content, args.frontmatter, {
          overwrite: args.overwrite === true,
        })
    );

    this.tool(
      'update_note',
      {
        title: 'Update note',
        description:
          'Replace the body of an existing note. The note keeps its frontmatter unless "frontmatter" is given, which replaces it, or the new content starts with its own --- block. Fails if there is no such note (use create_note). Returns the updated note. To rename or move a note use move_note.',
        annotations: CHANGES,
        inputSchema: {
          vault: vaultArg,
          path: z.string().min(1).describe('Path to the note'),
          content: z.string().describe('New content (Markdown)'),
          frontmatter: frontmatterArg.optional().describe('New frontmatter, replacing the existing frontmatter'),
        },
      },
      args => this.getConnector(args.vault).updateNote(args.path, args.content, args.frontmatter)
    );

    this.tool(
      'move_note',
      {
        title: 'Move or rename note',
        description:
          'Move or rename a note, creating any missing folders, and rewrite the links to it so they keep working: wikilinks, Markdown links and embeds in every note, and file cards on canvases in local vaults. Fails if a note is already at the new path. Returns the old and new path and the notes and canvases that were changed. Pass updateLinks: false to move the file alone.',
        annotations: CHANGES,
        inputSchema: {
          vault: vaultArg,
          from: z.string().min(1).describe('Current path of the note'),
          to: z.string().min(1).describe('New path, e.g. "Archive/Plan.md" (".md" may be omitted)'),
          updateLinks: z
            .boolean()
            .optional()
            .describe('Rewrite links to the note in other notes and canvases (default: true)'),
        },
      },
      async args => {
        const connector = this.getConnector(args.vault);
        const updateLinks = args.updateLinks !== false;
        const moved = await connector.moveNote(args.from, args.to, { updateLinks });
        if (!moved.success || !moved.data) {
          return moved;
        }

        let updatedCanvases: string[] = [];
        if (updateLinks && connector.type === 'local' && connector.vaultPath) {
          const root = { path: connector.vaultPath, allowSymlinkEscape: connector.pathOptions.allowSymlinkEscape };
          const result = await this.canvasService.renameFileReferences(root, moved.data.from, moved.data.to);
          if (!result.success) {
            throw new Error(`The note moved, but its canvas cards were not updated: ${result.error}`);
          }
          updatedCanvases = result.data ?? [];
        }

        return { ...moved.data, updatedCanvases };
      }
    );

    this.tool(
      'delete_note',
      {
        title: 'Delete note',
        description:
          'Permanently delete one note. The file is removed, not moved to Obsidian\'s trash, so this cannot be undone; links to it in other notes are left pointing at nothing. Fails if there is no such note. To keep the note under another path use move_note.',
        annotations: CHANGES,
        inputSchema: {
          vault: vaultArg,
          path: z.string().min(1).describe('Path to the note'),
        },
      },
      args => this.getConnector(args.vault).deleteNote(args.path)
    );
  }

  private registerGraphTools(): void {
    this.tool(
      'get_knowledge_graph',
      {
        title: 'Get knowledge graph',
        description:
          'Return a vault\'s whole graph as nodes and edges: notes, tags, folders, link targets that do not exist yet (unresolved) and linked attachments, joined by link, embed, tag and folder edges. The output grows with the vault; for a summary use analyze_graph, for one note\'s neighbourhood get_related_notes. Read-only.',
        annotations: READ_ONLY,
        inputSchema: { vault: vaultArg },
      },
      async args => (await this.getGraph(this.getConnector(args.vault))).graph.buildGraph()
    );

    this.tool(
      'get_related_notes',
      {
        title: 'Get related notes',
        description:
          'List the notes connected to one note by links in either direction, up to maxDepth links away (default 2), nearest first. Returns whole notes. Use it to gather the context around a note; use suggest_links for notes that are not linked yet but may belong together, find_path for how two given notes connect. Read-only.',
        annotations: READ_ONLY,
        inputSchema: {
          vault: vaultArg,
          path: z.string().min(1).describe('Path to the note'),
          maxDepth: z.number().int().positive().optional().describe('Maximum link depth (default: 2)'),
        },
      },
      async args => {
        const { graph, notes } = await this.getGraph(this.getConnector(args.vault));
        return graph.getRelatedNotes(this.requireNote(notes, args.path), args.maxDepth ?? 2);
      }
    );

    this.tool(
      'analyze_graph',
      {
        title: 'Analyze knowledge graph',
        description:
          'Summarise how a vault\'s notes connect: how many notes and links there are, the 10 most connected notes (hubs), orphan notes with no links in or out, and clusters of notes linked to each other, largest first. Use it to find central notes or gaps; get_knowledge_graph returns the raw graph instead. Read-only.',
        annotations: READ_ONLY,
        inputSchema: { vault: vaultArg },
      },
      async args => (await this.getGraph(this.getConnector(args.vault))).graph.analyzeGraph()
    );

    this.tool(
      'suggest_links',
      {
        title: 'Suggest links',
        description:
          'Suggest notes that a note does not link to yet but probably relates to, scored by shared tags, shared words in titles and being in the same folder. Returns up to "limit" {path, score} pairs, best first; it changes nothing. For notes that are already linked use get_related_notes. Read-only.',
        annotations: READ_ONLY,
        inputSchema: {
          vault: vaultArg,
          path: z.string().min(1).describe('Path to the note'),
          limit: z.number().int().positive().optional().describe('Maximum suggestions (default: 5)'),
        },
      },
      async args => {
        const { graph, notes } = await this.getGraph(this.getConnector(args.vault));
        return graph.suggestRelatedNotes(this.requireNote(notes, args.path), args.limit ?? 5);
      }
    );

    this.tool(
      'find_path',
      {
        title: 'Find path between notes',
        description:
          'Find the shortest chain of links leading from one note to another. Returns {found, path}, where path lists the note paths from start to end, or is null when no chain exists. Links are followed forwards only unless followBacklinks is true, which treats them as two-way. Read-only.',
        annotations: READ_ONLY,
        inputSchema: {
          vault: vaultArg,
          from: z.string().min(1).describe('Path of the note to start from'),
          to: z.string().min(1).describe('Path of the note to reach'),
          followBacklinks: z
            .boolean()
            .optional()
            .describe('Also follow links backwards, treating links as two-way (default: false)'),
        },
      },
      async args => {
        const { graph, notes } = await this.getGraph(this.getConnector(args.vault));
        const path = graph.findPath(this.requireNote(notes, args.from), this.requireNote(notes, args.to), {
          followBacklinks: args.followBacklinks === true,
        });
        return { found: path !== null, path };
      }
    );
  }

  private registerCanvasTools(): void {
    const canvasPathArg = z.string().min(1).describe('Path to canvas file (".canvas" may be omitted)');
    const colorArg = z.string().optional().describe('Color: preset "1"-"6" or hex such as "#ff0000"');
    const sideArg = z.enum(['top', 'right', 'bottom', 'left']);

    this.tool(
      'get_canvas',
      {
        title: 'Get canvas',
        description:
          'Read a canvas (.canvas file): every card with its ID, type (file, text, link or group), position, size and color, and every edge between cards. Use the IDs with add_canvas_edge, delete_canvas_node and delete_canvas_edge; find canvases with list_canvas_files. Read-only; local vaults only.',
        annotations: READ_ONLY,
        inputSchema: { vault: vaultArg, path: canvasPathArg },
      },
      args => this.canvasService.readCanvas(this.getLocalVault(args.vault).root, args.path)
    );

    this.tool(
      'create_canvas',
      {
        title: 'Create canvas',
        description:
          'Create an empty canvas file (".canvas" is added if missing), creating any missing folders. Fails if a canvas is already there. Then add cards with add_canvas_node and connect them with add_canvas_edge. Local vaults only.',
        annotations: CREATES,
        inputSchema: { vault: vaultArg, path: z.string().min(1).describe('Path for new canvas') },
      },
      args => {
        const { connector, root } = this.getLocalVault(args.vault);
        connector.assertWritable();
        return this.canvasService.createCanvas(root, args.path);
      }
    );

    this.tool(
      'add_canvas_node',
      {
        title: 'Add canvas node',
        description:
          'Add a card to an existing canvas: a file card showing a vault note or file ("file", optional "subpath"), a text card ("text", Markdown), a link card ("url") or a group box ("label"). x and y are the top-left corner in canvas pixels. Returns the new node with its generated ID, for add_canvas_edge. Local vaults only.',
        annotations: CREATES,
        inputSchema: {
          vault: vaultArg,
          canvasPath: canvasPathArg,
          nodeType: z.enum(['file', 'text', 'link', 'group']).describe('Type of node'),
          x: z.number().describe('X coordinate'),
          y: z.number().describe('Y coordinate'),
          width: z.number().positive().describe('Node width'),
          height: z.number().positive().describe('Node height'),
          file: z.string().optional().describe('File path (for file nodes)'),
          subpath: z.string().optional().describe('Heading or block inside the file, e.g. "#Heading" (for file nodes)'),
          text: z.string().optional().describe('Text content (for text nodes)'),
          url: z.string().optional().describe('URL (for link nodes)'),
          label: z.string().optional().describe('Label (for group nodes)'),
          color: colorArg,
        },
      },
      args => {
        const { connector, root } = this.getLocalVault(args.vault);
        connector.assertWritable();

        const commonOpts = {
          x: args.x,
          y: args.y,
          width: args.width,
          height: args.height,
          color: args.color,
        };

        switch (args.nodeType) {
          case 'file':
            return this.canvasService.addFileNode(root, args.canvasPath, {
              ...commonOpts,
              file: args.file as string,
              subpath: args.subpath,
            });
          case 'text':
            return this.canvasService.addTextNode(root, args.canvasPath, {
              ...commonOpts,
              text: args.text as string,
            });
          case 'link':
            return this.canvasService.addLinkNode(root, args.canvasPath, {
              ...commonOpts,
              url: args.url as string,
            });
          case 'group':
            return this.canvasService.addGroupNode(root, args.canvasPath, {
              ...commonOpts,
              label: args.label,
            });
        }
      }
    );

    this.tool(
      'add_canvas_edge',
      {
        title: 'Add canvas edge',
        description:
          'Connect two cards on a canvas with an arrow from fromNode to toNode, optionally labelled and colored. Both nodes must already exist; their IDs come from get_canvas or add_canvas_node. Returns the new edge with its ID. Local vaults only.',
        annotations: CREATES,
        inputSchema: {
          vault: vaultArg,
          canvasPath: canvasPathArg,
          fromNode: z.string().min(1).describe('Source node ID'),
          toNode: z.string().min(1).describe('Target node ID'),
          fromSide: sideArg.optional().describe('Side of the source node the edge leaves from (default: right)'),
          toSide: sideArg.optional().describe('Side of the target node the edge arrives at (default: left)'),
          label: z.string().optional().describe('Edge label'),
          color: colorArg,
        },
      },
      args => {
        const { connector, root } = this.getLocalVault(args.vault);
        connector.assertWritable();
        return this.canvasService.addEdge(root, args.canvasPath, {
          fromNode: args.fromNode,
          toNode: args.toNode,
          fromSide: args.fromSide,
          toSide: args.toSide,
          label: args.label,
          color: args.color,
        });
      }
    );

    this.tool(
      'delete_canvas_node',
      {
        title: 'Delete canvas node',
        description:
          'Remove a card from a canvas together with every edge attached to it. The note or file a file card shows is not touched. Fails if the canvas has no node with that ID (see get_canvas). Local vaults only.',
        annotations: CHANGES,
        inputSchema: {
          vault: vaultArg,
          canvasPath: canvasPathArg,
          nodeId: z.string().min(1).describe('ID of the node to delete'),
        },
      },
      args => {
        const { connector, root } = this.getLocalVault(args.vault);
        connector.assertWritable();
        return this.canvasService.deleteNode(root, args.canvasPath, args.nodeId);
      }
    );

    this.tool(
      'delete_canvas_edge',
      {
        title: 'Delete canvas edge',
        description:
          'Remove one connection (edge) from a canvas; the cards it joined stay where they are. Edge IDs come from get_canvas or add_canvas_edge. Fails if the canvas has no edge with that ID. To remove a card and all its edges use delete_canvas_node. Local vaults only.',
        annotations: CHANGES,
        inputSchema: {
          vault: vaultArg,
          canvasPath: canvasPathArg,
          edgeId: z.string().min(1).describe('ID of the edge to delete'),
        },
      },
      args => {
        const { connector, root } = this.getLocalVault(args.vault);
        connector.assertWritable();
        return this.canvasService.deleteEdge(root, args.canvasPath, args.edgeId);
      }
    );

    this.tool(
      'list_canvas_files',
      {
        title: 'List canvas files',
        description:
          'List the path of every canvas (.canvas file) in a vault, skipping hidden folders. Read one with get_canvas. Read-only; local vaults only.',
        annotations: READ_ONLY,
        inputSchema: { vault: vaultArg },
      },
      args => this.canvasService.listCanvasFiles(this.getLocalVault(args.vault).root)
    );
  }

  private registerDataviewTools(): void {
    this.tool(
      'dataview_query',
      {
        title: 'Dataview query',
        description:
          'Query notes like a database by their metadata: frontmatter properties, inline fields (key:: value) and file properties (path, title, tags, created, modified). Filter with "from" (folders or #tags) and "where", then sort, group and pick fields. Returns the matching notes with the selected fields and totalCount, or groups when groupBy is set. This is the server\'s own engine: it needs no Dataview plugin and does not take DQL text. For text search use search_notes. Read-only.',
        annotations: READ_ONLY,
        inputSchema: {
          vault: vaultArg,
          from: z
            .union([z.string(), z.array(z.string())])
            .optional()
            .describe('Source filter: a folder path or a #tag, or a list of them (any may match)'),
          where: z
            .array(
              z.object({
                field: z.string().min(1).describe('Field name; use dots for nested values'),
                operator: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'startsWith', 'endsWith', 'exists']),
                value: z
                  .union([z.string(), z.number(), z.boolean(), z.null()])
                  .optional()
                  .describe(
                    'Value to compare with (not needed for "exists"). Dates are YYYY-MM-DD in the server\'s time zone; compared with a time such as "modified", a date means that whole day'
                  ),
              })
            )
            .optional()
            .describe('Filter conditions (all must match)'),
          sort: z
            .array(
              z.object({
                field: z.string().min(1),
                direction: z.enum(['asc', 'desc']).optional().describe('Default: asc'),
              })
            )
            .optional()
            .describe('Sort order'),
          groupBy: z.string().optional().describe('Field to group by'),
          select: z.array(z.string()).optional().describe('Fields to select (path and title are always included)'),
          limit: z.number().int().positive().optional().describe('Maximum results (or groups, when grouping)'),
        },
      },
      async args => {
        const notes = await this.getNotes(this.getConnector(args.vault));
        const dataview = new DataviewService();
        dataview.updateNotes(notes);

        const query: DataviewQuery = {};
        if (args.from) query.from = args.from;
        if (args.where) query.where = args.where;
        if (args.sort) query.sort = args.sort.map(sort => ({ field: sort.field, direction: sort.direction ?? 'asc' }));
        if (args.groupBy) query.groupBy = args.groupBy;
        if (args.select) query.select = args.select;
        if (args.limit) query.limit = args.limit;

        return dataview.executeQuery(query);
      }
    );

    this.tool(
      'get_note_metadata',
      {
        title: 'Get note metadata',
        description:
          'Get one note\'s metadata without its body: frontmatter properties, inline fields (key:: value), tags, aliases, and file properties such as created and modified. These are the fields dataview_query filters on. Fails if there is no such note. Read-only.',
        annotations: READ_ONLY,
        inputSchema: {
          vault: vaultArg,
          path: z.string().min(1).describe('Note path'),
        },
      },
      async args => {
        const notes = await this.getNotes(this.getConnector(args.vault));
        const dataview = new DataviewService();
        dataview.updateNotes(notes);

        const metadata = dataview.getMetadata(this.requireNote(notes, args.path));
        if (!metadata) {
          throw new Error(`Note not found: ${args.path}`);
        }
        return metadata;
      }
    );

    this.tool(
      'get_unique_values',
      {
        title: 'Get unique values',
        description:
          'List the distinct values one metadata field has across all notes, from frontmatter or inline fields (key:: value); values inside lists are counted one by one. Use it before a dataview_query to see what to filter on, such as every status in use. Use dots for nested fields. Read-only.',
        annotations: READ_ONLY,
        inputSchema: {
          vault: vaultArg,
          field: z.string().min(1).describe('Metadata field name'),
        },
      },
      async args => {
        const notes = await this.getNotes(this.getConnector(args.vault));
        const dataview = new DataviewService();
        dataview.updateNotes(notes);
        return dataview.getUniqueValues(args.field);
      }
    );
  }

  private registerTemplateTools(): void {
    this.tool(
      'list_templates',
      {
        title: 'List templates',
        description:
          'List the templates in the vault\'s templates folder (the server\'s setting, else Obsidian\'s Templates plugin setting, else "Templates"), with each one\'s path, content, tags and any variables it declares in templateVariables. Preview one with render_template; make a note from one with create_from_template. Read-only; local vaults only.',
        annotations: READ_ONLY,
        inputSchema: { vault: vaultArg },
      },
      args => {
        const { connector, root } = this.getLocalVault(args.vault);
        return this.templateService.listTemplates(root, this.overridesFor(connector).templates);
      }
    );

    this.tool(
      'render_template',
      {
        title: 'Render template',
        description:
          'Fill in a template and return the text without writing anything: built-in variables such as {{date}}, {{time}} and {{title}}, the variables you pass, and {{name|default}} defaults for the rest. targetPath sets {{title}} and the other file variables. Use it to preview; create_from_template writes the result as a note. Read-only; local vaults only.',
        annotations: READ_ONLY,
        inputSchema: {
          vault: vaultArg,
          templatePath: z.string().min(1).describe('Path to template file'),
          variables: variablesArg.optional().describe('Template variables'),
          frontmatter: frontmatterArg.optional().describe('Additional frontmatter'),
          targetPath: z.string().optional().describe('Target note path (for context)'),
        },
      },
      args => {
        const { connector, root } = this.getLocalVault(args.vault);
        return this.templateService.renderTemplate(root, args.templatePath, {
          variables: args.variables,
          frontmatter: args.frontmatter,
          targetPath: args.targetPath,
          settings: this.overridesFor(connector).templates,
        });
      }
    );

    this.tool(
      'create_from_template',
      {
        title: 'Create note from template',
        description:
          'Create a new note from a template, filling in built-in variables like {{date}} and {{title}} and the ones you pass, and merging in any extra frontmatter. templatePath may be a bare name from the templates folder. Fails if a note is already at targetPath. Returns the new note\'s path. Local vaults only.',
        annotations: CREATES,
        inputSchema: {
          vault: vaultArg,
          templatePath: z.string().min(1).describe('Path to template file'),
          targetPath: z.string().min(1).describe('Path for new note'),
          variables: variablesArg.optional().describe('Template variables'),
          frontmatter: frontmatterArg.optional().describe('Additional frontmatter'),
        },
      },
      async args => {
        const { connector, root } = this.getLocalVault(args.vault);
        connector.assertWritable();

        const result = await this.templateService.createFromTemplate(root, args.templatePath, args.targetPath, {
          variables: args.variables,
          frontmatter: args.frontmatter,
          settings: this.overridesFor(connector).templates,
        });
        connector.invalidate();
        return result;
      }
    );
  }

  private registerPeriodicNoteTools(): void {
    const createTools: Array<{ type: PeriodicNoteType; date: string }> = [
      { type: 'daily', date: 'Date (YYYY-MM-DD), defaults to today' },
      { type: 'weekly', date: 'Date in the week (YYYY-MM-DD), defaults to this week' },
      { type: 'monthly', date: 'Date in the month (YYYY-MM-DD), defaults to this month' },
      { type: 'yearly', date: 'Date in the year (YYYY-MM-DD), defaults to this year' },
    ];

    for (const { type, date } of createTools) {
      this.tool(
        `create_${type}_note`,
        {
          title: `Create ${type} note`,
          description: `Create the ${type} note for the ${PERIOD_NOUN[type]} containing a date (default: the current one), using the folder, file name format and template configured for ${type} notes. If the note already exists it is left unchanged and returned, so this is also the way to get its path. Returns the note's path; read it with get_note. Local vaults only.`,
          annotations: CREATES,
          inputSchema: {
            vault: vaultArg,
            date: z.string().optional().describe(date),
            variables: variablesArg.optional().describe('Additional template variables'),
          },
        },
        async args => {
          const { connector, root } = this.getLocalVault(args.vault);
          connector.assertWritable();

          const result = await this.periodicNotesService.createPeriodicNote(
            root,
            type,
            this.parseDate(args.date),
            args.variables,
            this.overridesFor(connector)
          );
          connector.invalidate();
          return result;
        }
      );
    }

    this.tool(
      'get_periodic_note_info',
      {
        title: 'Get periodic note info',
        description:
          'Work out the daily, weekly, monthly or yearly note for a date: its path, title, the period\'s start date, and whether it exists yet. Creates nothing; use create_daily_note and the like for that. Read-only; local vaults only.',
        annotations: READ_ONLY,
        inputSchema: {
          vault: vaultArg,
          type: z.enum(PERIODS).describe('Note type'),
          date: z.string().optional().describe('Date (YYYY-MM-DD), defaults to today'),
        },
      },
      args => {
        const { connector, root } = this.getLocalVault(args.vault);
        return this.periodicNotesService.getPeriodicNoteInfo(
          root,
          args.type,
          this.parseDate(args.date),
          this.overridesFor(connector)
        );
      }
    );

    this.tool(
      'list_periodic_notes',
      {
        title: 'List periodic notes',
        description:
          'List the existing periodic notes of one type (daily, weekly, monthly or yearly), newest first, each with its date, path and title, optionally only those between startDate and endDate. Read a note with get_note. Read-only; local vaults only.',
        annotations: READ_ONLY,
        inputSchema: {
          vault: vaultArg,
          type: z.enum(PERIODS).describe('Note type'),
          startDate: z.string().optional().describe('Start date (YYYY-MM-DD), inclusive'),
          endDate: z.string().optional().describe('End date (YYYY-MM-DD), inclusive'),
        },
      },
      args => {
        const { connector, root } = this.getLocalVault(args.vault);
        return this.periodicNotesService.listPeriodicNotes(
          root,
          args.type,
          this.parseDate(args.startDate),
          this.parseDate(args.endDate),
          this.overridesFor(connector)
        );
      }
    );
  }

  /**
   * Tools that drive the Obsidian app itself. Only offered when the
   * `obsidianApi` section is configured.
   */
  private registerObsidianTools(api: ObsidianAPI): void {
    // The app is outside the vault folder: these reach beyond the files.
    const APP_READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
    const APP_ACTION: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

    this.tool(
      'open_in_obsidian',
      {
        title: 'Open note in Obsidian',
        description:
          'Open a note in the running Obsidian app. Without the Local REST API this returns an obsidian:// link to open instead.',
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
        inputSchema: {
          path: z.string().min(1).describe('Path to the note, relative to the vault'),
          newLeaf: z.boolean().optional().describe('Open in a new tab (default: false)'),
        },
      },
      args => api.openNote(args.path, { newLeaf: args.newLeaf === true })
    );

    if (!api.hasRestApi) {
      return;
    }

    this.tool(
      'get_active_note',
      {
        title: 'Get active note',
        description:
          'Get the note open in the focused pane of the running Obsidian app, with its path and content. Use it to work on whatever the user is looking at. Needs Obsidian open with the Local REST API plugin. Read-only.',
        annotations: APP_READ,
        inputSchema: {},
      },
      () => api.getActiveFile()
    );

    this.tool(
      'list_obsidian_commands',
      {
        title: 'List Obsidian commands',
        description:
          'List the commands in the running Obsidian app\'s command palette, from core and community plugins, each with its ID and name. Pass an ID to execute_obsidian_command. Needs Obsidian open with the Local REST API plugin. Read-only.',
        annotations: APP_READ,
        inputSchema: {},
      },
      () => api.listCommands()
    );

    this.tool(
      'execute_obsidian_command',
      {
        title: 'Execute Obsidian command',
        description:
          'Run a command in the Obsidian app, as if chosen from the command palette. Use list_obsidian_commands for the ids.',
        annotations: APP_ACTION,
        inputSchema: {
          commandId: z.string().min(1).describe('Command id, e.g. "app:open-settings"'),
        },
      },
      args => api.executeCommand(args.commandId)
    );
  }

  // Resources

  private noteUri(vaultName: string, notePath: string): string {
    // Vault names and paths may contain spaces and other characters that are
    // not valid in a URI as they are.
    return `obsidian://${encodeURIComponent(vaultName)}/${encodePath(notePath)}`;
  }

  private registerResources(): void {
    const template = new ResourceTemplate('obsidian://{vault}/{+path}', {
      list: async () => {
        const resources = [];

        for (const [vaultName, connector] of this.connectors.entries()) {
          const notesResult = await connector.getAllNotes();
          if (notesResult.success && notesResult.data) {
            for (const note of notesResult.data) {
              resources.push({
                uri: this.noteUri(vaultName, note.path),
                name: String(note.title),
                mimeType: 'text/markdown',
                description: `Note from ${vaultName} vault`,
              });
            }
          }
        }

        return { resources };
      },
    });

    this.mcp.registerResource(
      'note',
      template,
      {
        title: 'Vault note',
        description: 'A note in one of the configured vaults',
        mimeType: 'text/markdown',
      },
      async (uri, variables) => {
        let vaultName: string;
        let notePath: string;
        try {
          vaultName = decodeURIComponent(String(variables.vault));
          notePath = String(variables.path)
            .split('/')
            .map(segment => decodeURIComponent(segment))
            .join('/');
        } catch {
          throw new Error('Invalid resource URI');
        }

        const result = await this.getConnector(vaultName).getNote(notePath);

        if (!result.success || !result.data) {
          throw new Error(result.error || 'Failed to read note');
        }

        return {
          contents: [
            {
              uri: uri.toString(),
              mimeType: 'text/markdown',
              text: result.data.content,
            },
          ],
        };
      }
    );
  }

  // Lifecycle

  async initialize(): Promise<void> {
    // Initialize connectors for each vault
    for (const vaultConfig of this.config.vaults) {
      let connector: BaseConnector;

      try {
        if (vaultConfig.type === 'local') {
          connector = new LocalConnector(vaultConfig);
        } else if (vaultConfig.type === 'remote') {
          connector = new RemoteConnector(vaultConfig);
        } else {
          throw new Error(`Unknown vault type: ${String((vaultConfig as { type?: unknown }).type)}`);
        }

        const result = await connector.initialize();
        if (!result.success) {
          throw new Error(result.error ?? 'Initialization failed');
        }
      } catch (error) {
        const message = errorMessage(error);
        this.failedVaults.set(vaultConfig.name, { type: vaultConfig.type, error: message });
        console.error(`Failed to initialize vault ${vaultConfig.name}: ${message}`);
        continue;
      }

      this.connectors.set(vaultConfig.name, connector);
      console.error(
        `Initialized ${vaultConfig.type} vault: ${vaultConfig.name}${connector.readOnly ? ' (read-only)' : ''}`
      );
    }

    // Check the Obsidian API if configured
    if (this.obsidianApi?.hasRestApi) {
      const available = await this.obsidianApi.isAvailable();
      if (available) {
        console.error('Obsidian API connected');
      } else {
        console.error('Obsidian API not available (is Obsidian running with the Local REST API plugin enabled?)');
      }
    }

    console.error(`Server initialized with ${this.connectors.size} vault(s)`);
  }

  async connect(transport: Transport): Promise<void> {
    await this.mcp.connect(transport);
  }

  async shutdown(): Promise<void> {
    for (const connector of this.connectors.values()) {
      await connector.close();
    }
    this.connectors.clear();

    if (this.obsidianApi) {
      this.obsidianApi.close();
    }

    await this.mcp.close();
  }
}
