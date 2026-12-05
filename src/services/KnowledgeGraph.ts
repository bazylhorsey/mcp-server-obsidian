/**
 * Knowledge graph service for analyzing note relationships
 */

import type { Note, KnowledgeGraph, GraphNode, GraphEdge } from '../types/index.js';
import { LinkResolver, isAttachmentTarget } from '../utils/links.js';
import { countWords } from '../utils/markdown.js';

export interface GraphAnalysis {
  totalNodes: number;
  totalEdges: number;
  /** Distinct note-to-note connections. */
  totalLinks: number;
  mostConnectedNodes: Array<{ id: string; connections: number }>;
  orphanNotes: string[];
  /** Groups of notes connected to each other, largest first. */
  clusters?: Array<string[]>;
}

export interface FindPathOptions {
  /** Also walk links backwards, so a path exists whenever two notes are connected at all. */
  followBacklinks?: boolean;
}

export class KnowledgeGraphService {
  private notes: Map<string, Note> = new Map();
  private resolver: LinkResolver = new LinkResolver([]);
  /** note path -> note paths it links to */
  private outgoing: Map<string, Set<string>> = new Map();
  /** note path -> note paths linking to it */
  private incoming: Map<string, Set<string>> = new Map();

  /**
   * Update the knowledge graph with new notes
   */
  updateNotes(notes: Note[]): void {
    this.notes.clear();
    this.outgoing.clear();
    this.incoming.clear();

    for (const note of notes) {
      this.notes.set(note.path, note);
      this.outgoing.set(note.path, new Set());
      this.incoming.set(note.path, new Set());
    }

    this.resolver = new LinkResolver(notes);

    // Connections are derived from the links themselves, so they are correct
    // whether or not the connector filled in `backlinks`.
    for (const note of notes) {
      for (const link of note.links ?? []) {
        const target = this.resolver.resolve(link.target, note.path);
        if (target && target !== note.path && this.notes.has(target)) {
          this.outgoing.get(note.path)!.add(target);
          this.incoming.get(target)!.add(note.path);
        }
      }
    }
  }

  /**
   * Build a complete knowledge graph
   */
  buildGraph(): KnowledgeGraph {
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const tagNodes = new Map<string, GraphNode>();
    const folderNodes = new Map<string, GraphNode>();
    const danglingNodes = new Map<string, GraphNode>();
    const linkEdges = new Map<string, GraphEdge>();

    // Create note nodes
    for (const note of this.notes.values()) {
      nodes.push({
        id: note.path,
        title: note.title,
        type: 'note',
        metadata: {
          tags: note.tags,
          wordCount: countWords(note.content),
          linkCount: note.links?.length || 0
        }
      });

      // Create edges for note links
      if (note.links) {
        for (const link of note.links) {
          let target = this.resolver.resolve(link.target, note.path);

          if (!target) {
            // The link points at something that is not a note in this vault.
            // Give it a node of its own so no edge is left hanging.
            const attachment = isAttachmentTarget(link.target);
            target = attachment ? link.target : this.resolveNotePath(link.target);
            if (!danglingNodes.has(target)) {
              const danglingNode: GraphNode = {
                id: target,
                title: target.split('/').pop()?.replace(/\.md$/i, '') ?? target,
                type: attachment ? 'attachment' : 'unresolved'
              };
              danglingNodes.set(target, danglingNode);
              nodes.push(danglingNode);
            }
          }

          // Repeated links between the same two notes are one, heavier edge
          const key = `${note.path}\u0000${target}\u0000${link.type}`;
          const existing = linkEdges.get(key);
          if (existing) {
            existing.weight = (existing.weight ?? 1) + 1;
          } else {
            const edge: GraphEdge = {
              source: note.path,
              target,
              type: link.type,
              weight: 1
            };
            linkEdges.set(key, edge);
            edges.push(edge);
          }
        }
      }

      // Create tag nodes and edges
      if (note.tags) {
        for (const tag of note.tags) {
          if (!tagNodes.has(tag)) {
            const tagNode: GraphNode = {
              id: `tag:${tag}`,
              title: tag,
              type: 'tag'
            };
            tagNodes.set(tag, tagNode);
            nodes.push(tagNode);
          }

          edges.push({
            source: note.path,
            target: `tag:${tag}`,
            type: 'tagged-with',
            weight: 1
          });
        }
      }

      // Create folder nodes and edges
      const folder = this.getFolder(note.path);
      if (folder && folder !== '.') {
        if (!folderNodes.has(folder)) {
          const folderNode: GraphNode = {
            id: `folder:${folder}`,
            title: folder,
            type: 'folder'
          };
          folderNodes.set(folder, folderNode);
          nodes.push(folderNode);
        }

        edges.push({
          source: note.path,
          target: `folder:${folder}`,
          type: 'in-folder',
          weight: 1
        });
      }
    }

    return { nodes, edges };
  }

  /**
   * Get notes related to a specific note
   */
  getRelatedNotes(notePath: string, maxDepth: number = 2): Note[] {
    const start = this.findNotePath(notePath);
    if (!start) return [];

    // Breadth-first, so every note is reached by its shortest route and
    // nothing within `maxDepth` is missed.
    const depths = new Map<string, number>([[start, 0]]);
    const queue: string[] = [start];

    for (let head = 0; head < queue.length; head++) {
      const current = queue[head];
      const depth = depths.get(current)!;
      if (depth >= maxDepth) continue;

      // Follow outgoing links and backlinks
      for (const neighbour of this.neighbours(current)) {
        if (!depths.has(neighbour)) {
          depths.set(neighbour, depth + 1);
          queue.push(neighbour);
        }
      }
    }

    return queue
      .slice(1)
      .map(path => this.notes.get(path))
      .filter((note): note is Note => note !== undefined);
  }

  /**
   * Find the shortest path between two notes
   */
  findPath(fromPath: string, toPath: string, options: FindPathOptions = {}): string[] | null {
    const from = this.findNotePath(fromPath);
    const to = this.findNotePath(toPath);
    if (!from || !to) return null;
    if (from === to) return [from];

    const previous = new Map<string, string>();
    const visited = new Set<string>([from]);
    const queue: string[] = [from];

    for (let head = 0; head < queue.length; head++) {
      const current = queue[head];
      const next = options.followBacklinks ? this.neighbours(current) : this.outgoing.get(current) ?? [];

      // Add linked notes to queue
      for (const target of next) {
        if (visited.has(target)) continue;
        visited.add(target);
        previous.set(target, current);

        if (target === to) {
          const route: string[] = [to];
          for (let step = previous.get(to); step !== undefined; step = previous.get(step)) {
            route.unshift(step);
          }
          return route;
        }

        queue.push(target);
      }
    }

    return null;
  }

  /**
   * Analyze the knowledge graph
   */
  analyzeGraph(): GraphAnalysis {
    const connectionCounts = new Map<string, number>();
    const orphans: string[] = [];
    let totalLinks = 0;

    for (const note of this.notes.values()) {
      const outgoing = this.outgoing.get(note.path)?.size ?? 0;
      const incoming = this.incoming.get(note.path)?.size ?? 0;
      const linkCount = outgoing + incoming;
      connectionCounts.set(note.path, linkCount);
      totalLinks += outgoing;

      if (linkCount === 0) {
        orphans.push(note.path);
      }
    }

    // Sort by connection count
    const mostConnected = Array.from(connectionCounts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([id, connections]) => ({ id, connections }));

    const graph = this.buildGraph();

    return {
      totalNodes: graph.nodes.filter(n => n.type === 'note').length,
      totalEdges: graph.edges.length,
      totalLinks,
      mostConnectedNodes: mostConnected,
      orphanNotes: orphans.sort(),
      clusters: this.findClusters()
    };
  }

  /**
   * Get notes by tag
   */
  getNotesByTag(tag: string): Note[] {
    return Array.from(this.notes.values())
      .filter(note => note.tags?.includes(tag));
  }

  /**
   * Get notes in folder
   */
  getNotesByFolder(folder: string): Note[] {
    return Array.from(this.notes.values())
      .filter(note => note.path.startsWith(folder + '/') || this.getFolder(note.path) === folder);
  }

  /**
   * Get all unique tags
   */
  getAllTags(): Array<{ tag: string; count: number }> {
    const tagCounts = new Map<string, number>();

    for (const note of this.notes.values()) {
      if (note.tags) {
        for (const tag of note.tags) {
          tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
        }
      }
    }

    return Array.from(tagCounts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count);
  }

  /**
   * Suggest related notes based on content similarity
   */
  suggestRelatedNotes(notePath: string, limit: number = 5): Array<{ path: string; score: number }> {
    const resolvedPath = this.findNotePath(notePath);
    const note = resolvedPath ? this.notes.get(resolvedPath) : undefined;
    if (!note) return [];

    const scores = new Map<string, number>();
    // A note that is already linked needs no suggestion.
    const alreadyLinked = this.outgoing.get(note.path) ?? new Set<string>();
    const isCandidate = (other: Note) => other.path !== note.path && !alreadyLinked.has(other.path);

    // Score based on shared tags
    if (note.tags) {
      for (const otherNote of this.notes.values()) {
        if (!isCandidate(otherNote)) continue;

        if (otherNote.tags) {
          const sharedTags = note.tags.filter(tag => otherNote.tags!.includes(tag));
          if (sharedTags.length > 0) {
            scores.set(otherNote.path, (scores.get(otherNote.path) || 0) + sharedTags.length * 10);
          }
        }
      }
    }

    // Score based on common words in title
    const noteWords = new Set(String(note.title).toLowerCase().split(/\s+/));
    for (const otherNote of this.notes.values()) {
      if (!isCandidate(otherNote)) continue;

      const otherWords = String(otherNote.title).toLowerCase().split(/\s+/);
      const commonWords = otherWords.filter(word => noteWords.has(word) && word.length > 3);

      if (commonWords.length > 0) {
        scores.set(otherNote.path, (scores.get(otherNote.path) || 0) + commonWords.length * 5);
      }
    }

    // Score based on folder proximity
    const folder = this.getFolder(note.path);
    for (const otherNote of this.notes.values()) {
      if (!isCandidate(otherNote)) continue;

      if (this.getFolder(otherNote.path) === folder) {
        scores.set(otherNote.path, (scores.get(otherNote.path) || 0) + 3);
      }
    }

    return Array.from(scores.entries())
      .map(([path, score]) => ({ path, score }))
      .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
      .slice(0, limit);
  }

  // Helper methods

  /**
   * Accept a note path with or without `.md`, in any letter case.
   */
  private findNotePath(notePath: string): string | undefined {
    if (this.notes.has(notePath)) {
      return notePath;
    }
    const resolved = this.resolver.resolve(notePath);
    return resolved && this.notes.has(resolved) ? resolved : undefined;
  }

  private neighbours(notePath: string): Set<string> {
    return new Set([...(this.outgoing.get(notePath) ?? []), ...(this.incoming.get(notePath) ?? [])]);
  }

  /**
   * Connected groups of two or more notes, largest first.
   */
  private findClusters(): Array<string[]> {
    const seen = new Set<string>();
    const clusters: Array<string[]> = [];

    for (const start of this.notes.keys()) {
      if (seen.has(start)) continue;
      seen.add(start);

      const members: string[] = [start];
      for (let head = 0; head < members.length; head++) {
        for (const neighbour of this.neighbours(members[head])) {
          if (!seen.has(neighbour)) {
            seen.add(neighbour);
            members.push(neighbour);
          }
        }
      }

      if (members.length > 1) {
        clusters.push(members.sort());
      }
    }

    return clusters.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
  }

  /**
   * The id an unresolved link gets: the note it would create.
   */
  private resolveNotePath(linkTarget: string): string {
    return linkTarget.toLowerCase().endsWith('.md') ? linkTarget : `${linkTarget}.md`;
  }

  private getFolder(path: string): string {
    const lastSlash = path.lastIndexOf('/');
    return lastSlash === -1 ? '.' : path.substring(0, lastSlash);
  }
}
