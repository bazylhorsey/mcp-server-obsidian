/**
 * Service for managing Obsidian Canvas files
 */

import { promises as fs } from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import type {
  CanvasData,
  CanvasNode,
  CanvasEdge,
  CanvasFileNode,
  CanvasTextNode,
  CanvasLinkNode,
  CanvasGroupNode
} from '../types/canvas.js';
import type { VaultOperationResult } from '../types/index.js';
import { describeError, pathExists, walkVault, withFileLock } from '../utils/fs.js';
import { normalizeCanvasPath, resolveInVault, vaultRootPath } from '../utils/paths.js';
import type { VaultRoot } from '../utils/paths.js';

export interface CreateNodeOptions {
  id?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Preset `"1"`-`"6"` or a hex colour such as `"#ff0000"`. */
  color?: string;
}

export interface CreateFileNodeOptions extends CreateNodeOptions {
  file: string;
  subpath?: string;
}

export interface CreateTextNodeOptions extends CreateNodeOptions {
  text: string;
}

export interface CreateLinkNodeOptions extends CreateNodeOptions {
  url: string;
}

export interface CreateGroupNodeOptions extends CreateNodeOptions {
  label?: string;
  background?: string;
  backgroundStyle?: string;
}

export interface CreateEdgeOptions {
  id?: string;
  fromNode: string;
  fromSide?: 'top' | 'right' | 'bottom' | 'left';
  fromEnd?: 'none' | 'arrow';
  toNode: string;
  toSide?: 'top' | 'right' | 'bottom' | 'left';
  toEnd?: 'none' | 'arrow';
  /** Preset `"1"`-`"6"` or a hex colour such as `"#ff0000"`. */
  color?: string;
  label?: string;
}

const COLOR_RE = /^(?:[1-6]|#[0-9a-f]{6})$/i;

function assertColor(color: string | undefined): void {
  if (color !== undefined && !COLOR_RE.test(color)) {
    throw new Error(`Invalid color "${color}": use a preset "1"-"6" or a hex colour like "#ff0000"`);
  }
}

function assertGeometry(options: CreateNodeOptions): void {
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    if (typeof options[key] !== 'number' || !Number.isFinite(options[key])) {
      throw new Error(`Node "${key}" must be a number`);
    }
  }
}

function assertText(value: unknown, what: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${what} is required`);
  }
}

export class CanvasService {
  /**
   * Read and parse a canvas file
   */
  async readCanvas(vaultPath: VaultRoot, canvasPath: string): Promise<VaultOperationResult<CanvasData>> {
    try {
      const fullPath = await this.resolve(vaultPath, canvasPath);
      const data = await this.load(fullPath);

      return { success: true, data };
    } catch (error) {
      return {
        success: false,
        error: `Failed to read canvas: ${describeError(error, canvasPath)}`
      };
    }
  }

  /**
   * Write canvas data to file
   */
  async writeCanvas(
    vaultPath: VaultRoot,
    canvasPath: string,
    data: CanvasData
  ): Promise<VaultOperationResult<void>> {
    try {
      const fullPath = await this.resolve(vaultPath, canvasPath);
      await withFileLock(fullPath, () => this.save(fullPath, data));

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: `Failed to write canvas: ${describeError(error, canvasPath)}`
      };
    }
  }

  /**
   * Create a new empty canvas. Fails if the canvas already exists.
   */
  async createCanvas(vaultPath: VaultRoot, canvasPath: string): Promise<VaultOperationResult<CanvasData>> {
    try {
      const fullPath = await this.resolve(vaultPath, canvasPath);
      const emptyCanvas: CanvasData = {
        nodes: [],
        edges: []
      };

      await withFileLock(fullPath, async () => {
        if (await pathExists(fullPath)) {
          throw new Error(`Canvas already exists: ${normalizeCanvasPath(canvasPath)}`);
        }
        await this.save(fullPath, emptyCanvas);
      });

      return { success: true, data: emptyCanvas };
    } catch (error) {
      return {
        success: false,
        error: `Failed to create canvas: ${describeError(error, canvasPath)}`
      };
    }
  }

  /**
   * Add a file node to canvas
   */
  async addFileNode(
    vaultPath: VaultRoot,
    canvasPath: string,
    options: CreateFileNodeOptions
  ): Promise<VaultOperationResult<CanvasFileNode>> {
    return this.addNode(vaultPath, canvasPath, options, () => {
      assertText(options.file, 'File path (file)');
      return {
        id: options.id || this.generateId(),
        type: 'file',
        file: options.file,
        subpath: options.subpath,
        x: options.x,
        y: options.y,
        width: options.width,
        height: options.height,
        color: options.color
      };
    });
  }

  /**
   * Add a text node to canvas
   */
  async addTextNode(
    vaultPath: VaultRoot,
    canvasPath: string,
    options: CreateTextNodeOptions
  ): Promise<VaultOperationResult<CanvasTextNode>> {
    return this.addNode(vaultPath, canvasPath, options, () => {
      if (typeof options.text !== 'string') {
        throw new Error('Text content (text) is required');
      }
      return {
        id: options.id || this.generateId(),
        type: 'text',
        text: options.text,
        x: options.x,
        y: options.y,
        width: options.width,
        height: options.height,
        color: options.color
      };
    });
  }

  /**
   * Add a link node to canvas
   */
  async addLinkNode(
    vaultPath: VaultRoot,
    canvasPath: string,
    options: CreateLinkNodeOptions
  ): Promise<VaultOperationResult<CanvasLinkNode>> {
    return this.addNode(vaultPath, canvasPath, options, () => {
      assertText(options.url, 'URL (url)');
      return {
        id: options.id || this.generateId(),
        type: 'link',
        url: options.url,
        x: options.x,
        y: options.y,
        width: options.width,
        height: options.height,
        color: options.color
      };
    });
  }

  /**
   * Add a group node to canvas
   */
  async addGroupNode(
    vaultPath: VaultRoot,
    canvasPath: string,
    options: CreateGroupNodeOptions
  ): Promise<VaultOperationResult<CanvasGroupNode>> {
    return this.addNode(vaultPath, canvasPath, options, () => ({
      id: options.id || this.generateId(),
      type: 'group',
      label: options.label,
      background: options.background,
      backgroundStyle: options.backgroundStyle,
      x: options.x,
      y: options.y,
      width: options.width,
      height: options.height,
      color: options.color
    }));
  }

  /**
   * Add an edge to canvas
   */
  async addEdge(
    vaultPath: VaultRoot,
    canvasPath: string,
    options: CreateEdgeOptions
  ): Promise<VaultOperationResult<CanvasEdge>> {
    try {
      const edge = await this.mutate(vaultPath, canvasPath, (data) => {
        assertColor(options.color);

        // An edge to a node that is not on the canvas cannot be drawn.
        for (const nodeId of [options.fromNode, options.toNode]) {
          if (!data.nodes.some(node => node.id === nodeId)) {
            throw new Error(`Node not found in canvas: ${nodeId}`);
          }
        }
        if (options.id && data.edges.some(existing => existing.id === options.id)) {
          throw new Error(`Edge id already in use: ${options.id}`);
        }

        const created: CanvasEdge = {
          id: options.id || this.generateId(),
          fromNode: options.fromNode,
          fromSide: options.fromSide || 'right',
          fromEnd: options.fromEnd,
          toNode: options.toNode,
          toSide: options.toSide || 'left',
          toEnd: options.toEnd || 'arrow',
          color: options.color,
          label: options.label
        };

        data.edges.push(created);
        return created;
      });

      return { success: true, data: edge };
    } catch (error) {
      return {
        success: false,
        error: `Failed to add canvas edge: ${describeError(error, canvasPath)}`
      };
    }
  }

  /**
   * Delete a node from canvas, together with the edges attached to it
   */
  async deleteNode(
    vaultPath: VaultRoot,
    canvasPath: string,
    nodeId: string
  ): Promise<VaultOperationResult<void>> {
    try {
      await this.mutate(vaultPath, canvasPath, (data) => {
        if (!data.nodes.some(node => node.id === nodeId)) {
          throw new Error(`Node not found in canvas: ${nodeId}`);
        }

        // Remove node
        data.nodes = data.nodes.filter(n => n.id !== nodeId);

        // Remove edges connected to this node
        data.edges = data.edges.filter(
          e => e.fromNode !== nodeId && e.toNode !== nodeId
        );
      });

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: `Failed to delete canvas node: ${describeError(error, canvasPath)}`
      };
    }
  }

  /**
   * Delete an edge from canvas
   */
  async deleteEdge(
    vaultPath: VaultRoot,
    canvasPath: string,
    edgeId: string
  ): Promise<VaultOperationResult<void>> {
    try {
      await this.mutate(vaultPath, canvasPath, (data) => {
        if (!data.edges.some(edge => edge.id === edgeId)) {
          throw new Error(`Edge not found in canvas: ${edgeId}`);
        }

        data.edges = data.edges.filter(e => e.id !== edgeId);
      });

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: `Failed to delete canvas edge: ${describeError(error, canvasPath)}`
      };
    }
  }

  /**
   * Get canvas as a graph structure
   */
  async getCanvasGraph(
    vaultPath: VaultRoot,
    canvasPath: string
  ): Promise<VaultOperationResult<{ nodes: CanvasNode[]; edges: CanvasEdge[] }>> {
    const canvasResult = await this.readCanvas(vaultPath, canvasPath);
    if (!canvasResult.success || !canvasResult.data) {
      return { success: false, error: canvasResult.error };
    }

    return {
      success: true,
      data: {
        nodes: canvasResult.data.nodes,
        edges: canvasResult.data.edges
      }
    };
  }

  /**
   * Point file cards that show `from` at `to` instead, in every canvas.
   * Returns the canvases that changed.
   */
  async renameFileReferences(vaultPath: VaultRoot, from: string, to: string): Promise<VaultOperationResult<string[]>> {
    try {
      const canvases = await this.listCanvasFiles(vaultPath);
      if (!canvases.success || !canvases.data) {
        throw new Error(canvases.error ?? 'Failed to list canvases');
      }

      const wanted = from.toLowerCase();
      const changed: string[] = [];
      for (const canvasPath of canvases.data) {
        const fullPath = await this.resolve(vaultPath, canvasPath);
        const updated = await withFileLock(fullPath, async () => {
          let data: CanvasData;
          try {
            data = await this.load(fullPath);
          } catch {
            // A canvas that cannot be read is not one this move can fix.
            return false;
          }
          let count = 0;
          for (const node of data.nodes) {
            if (node.type === 'file' && typeof node.file === 'string' && node.file.toLowerCase() === wanted) {
              node.file = to;
              count++;
            }
          }
          if (count > 0) {
            await this.save(fullPath, data);
          }
          return count > 0;
        });
        if (updated) {
          changed.push(canvasPath);
        }
      }

      return { success: true, data: changed };
    } catch (error) {
      return {
        success: false,
        error: `Failed to update canvases: ${describeError(error)}`
      };
    }
  }

  /**
   * List all canvas files in vault
   */
  async listCanvasFiles(vaultPath: VaultRoot): Promise<VaultOperationResult<string[]>> {
    try {
      const files = await walkVault(vaultRootPath(vaultPath), {
        extensions: ['.canvas'],
        allowSymlinkEscape: typeof vaultPath === 'string' ? false : vaultPath.allowSymlinkEscape
      });

      return { success: true, data: files.map(file => file.relativePath) };
    } catch (error) {
      return {
        success: false,
        error: `Failed to list canvas files: ${describeError(error)}`
      };
    }
  }

  // Private helper methods

  private resolve(vaultPath: VaultRoot, canvasPath: string): Promise<string> {
    return resolveInVault(vaultPath, normalizeCanvasPath(canvasPath));
  }

  private async load(fullPath: string): Promise<CanvasData> {
    const content = await fs.readFile(fullPath, 'utf-8');

    // Obsidian creates a new canvas as an empty file or `{}`.
    const parsed: unknown = content.trim().length === 0 ? {} : JSON.parse(content);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Canvas file does not contain a JSON object');
    }

    const data = parsed as Partial<CanvasData>;
    return {
      ...data,
      nodes: Array.isArray(data.nodes) ? data.nodes : [],
      edges: Array.isArray(data.edges) ? data.edges : []
    };
  }

  private async save(fullPath: string, data: CanvasData): Promise<void> {
    // Ensure directory exists
    await fs.mkdir(path.dirname(fullPath), { recursive: true });

    // Tab-indented JSON, the way Obsidian writes canvases itself
    await fs.writeFile(fullPath, JSON.stringify(data, null, '\t'), 'utf-8');
  }

  /**
   * Read a canvas, change it and write it back as one step.
   *
   * Several tool calls against the same canvas are common (a client adding
   * five nodes at once); without the lock each would start from the same
   * file and all but the last would be lost.
   */
  private async mutate<T>(
    vaultPath: VaultRoot,
    canvasPath: string,
    change: (data: CanvasData) => T
  ): Promise<T> {
    const fullPath = await this.resolve(vaultPath, canvasPath);

    return withFileLock(fullPath, async () => {
      const data = await this.load(fullPath);
      const result = change(data);
      await this.save(fullPath, data);
      return result;
    });
  }

  private async addNode<N extends CanvasNode>(
    vaultPath: VaultRoot,
    canvasPath: string,
    options: CreateNodeOptions,
    build: () => N
  ): Promise<VaultOperationResult<N>> {
    try {
      const node = await this.mutate(vaultPath, canvasPath, (data) => {
        assertGeometry(options);
        assertColor(options.color);
        if (options.id && data.nodes.some(existing => existing.id === options.id)) {
          throw new Error(`Node id already in use: ${options.id}`);
        }

        const created = build();
        data.nodes.push(created);
        return created;
      });

      return { success: true, data: node };
    } catch (error) {
      return {
        success: false,
        error: `Failed to add canvas node: ${describeError(error, canvasPath)}`
      };
    }
  }

  /**
   * Generate a unique ID
   */
  private generateId(): string {
    return randomBytes(8).toString('hex');
  }
}
