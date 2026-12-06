/**
 * End-to-end tests: a real MCP client talking to the server over an in-memory
 * transport, against vaults on disk.
 */

import { promises as fs } from 'fs';
import path from 'path';
import { jest } from '@jest/globals';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ObsidianMCPServer } from '../server.js';
import { formatDate } from '../utils/date.js';
import { createTempVault, startMockServer, withTimeZone } from './helpers.js';
import type { MockServer, TempVault } from './helpers.js';
import type { ServerConfig } from '../utils/config.js';

interface Session {
  client: Client;
  server: ObsidianMCPServer;
  /** Call a tool and return its parsed JSON payload. */
  call(name: string, args?: Record<string, unknown>): Promise<{ isError: boolean; payload: any; text: string }>;
  close(): Promise<void>;
}

async function connect(config: ServerConfig): Promise<Session> {
  const server = new ObsidianMCPServer(config, { name: 'mcp-server-obsidian', version: '0.0.0-test' });
  await server.initialize();

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    client,
    server,
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content as Array<{ type: string; text: string }>)[0]?.text ?? '';
      let payload: any;
      try {
        payload = JSON.parse(text);
      } catch {
        payload = text;
      }
      return { isError: result.isError === true, payload, text };
    },
    async close() {
      await client.close();
      await server.shutdown();
    },
  };
}

describe('ObsidianMCPServer', () => {
  let temp: TempVault;
  let session: Session;
  let log: ReturnType<typeof jest.spyOn>;

  const vaultConfig = (overrides: Record<string, unknown> = {}) => ({
    name: 'main',
    type: 'local' as const,
    path: temp.vault,
    rescanIntervalMs: 0,
    ...overrides,
  });

  beforeEach(async () => {
    // The server reports progress on stderr; keep test output readable.
    log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    temp = await createTempVault({
      'Home.md': '# Home\n\nSee [[Plan]] and [[Ideas]]. #index\n',
      'Projects/Plan.md': '---\nstatus: active\nrating: 5\ntags: [project]\n---\n# The Plan\n\nPriority:: High\n\nNext: [[Alpha Notes]].\n',
      'Projects/Alpha Notes.md': '# Alpha Notes\n\nBack to [[Home]]. #project\n',
      'Ideas.md': '# Ideas\n\nLoose thoughts.\n',
      'Templates/meeting.md': '---\ntags: [meeting]\n---\n# {{title}}\n\nDate: {{date}}\nWith: {{attendees|TBD}}\n',
    });
    session = await connect({ vaults: [vaultConfig()] });
  });

  afterEach(async () => {
    await session.close();
    await temp.cleanup();
    log.mockRestore();
  });

  describe('protocol', () => {
    it('identifies itself', () => {
      expect(session.client.getServerVersion()).toMatchObject({ name: 'mcp-server-obsidian', version: '0.0.0-test' });
    });

    it('offers every documented tool', async () => {
      const { tools } = await session.client.listTools();

      expect(tools.map(tool => tool.name).sort()).toEqual([
        'add_canvas_edge',
        'add_canvas_node',
        'analyze_graph',
        'create_canvas',
        'create_daily_note',
        'create_from_template',
        'create_monthly_note',
        'create_note',
        'create_weekly_note',
        'create_yearly_note',
        'dataview_query',
        'delete_canvas_edge',
        'delete_canvas_node',
        'delete_note',
        'find_path',
        'get_canvas',
        'get_knowledge_graph',
        'get_note',
        'get_note_metadata',
        'get_periodic_note_info',
        'get_related_notes',
        'get_unique_values',
        'get_vault_stats',
        'list_canvas_files',
        'list_folders',
        'list_notes',
        'list_periodic_notes',
        'list_tags',
        'list_templates',
        'list_vaults',
        'move_note',
        'render_template',
        'search_notes',
        'suggest_links',
        'update_note',
      ]);
    });

    it('describes tool inputs and marks which tools change things', async () => {
      const { tools } = await session.client.listTools();
      const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));

      expect(byName.get_note.inputSchema).toMatchObject({
        type: 'object',
        properties: { vault: { type: 'string' }, path: { type: 'string' } },
        required: ['path'],
      });
      expect(byName.get_note.annotations).toMatchObject({ readOnlyHint: true });
      expect(byName.create_note.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
      expect(byName.delete_note.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
      expect(byName.add_canvas_node.inputSchema.properties).toHaveProperty('subpath');
      for (const tool of tools) {
        expect(tool.description).toBeTruthy();
        expect(tool.title).toBeTruthy();
      }
    });

    it('rejects arguments that do not fit the schema', async () => {
      const missing = await session.call('get_note', {});
      const wrongType = await session.call('search_notes', { query: 'x', limit: 'ten' });
      const unknownTool = await session.call('no_such_tool');

      expect(missing.isError).toBe(true);
      expect(missing.text).toMatch(/Invalid arguments for tool get_note/);
      expect(wrongType.isError).toBe(true);
      expect(unknownTool.isError).toBe(true);
    });
  });

  describe('vault selection', () => {
    it('lists vaults, including ones that could not be opened', async () => {
      await session.close();
      session = await connect({
        vaults: [vaultConfig({ readOnly: true }), { name: 'broken', type: 'local', path: path.join(temp.base, 'missing') }],
      });

      const { payload } = await session.call('list_vaults');

      expect(payload).toEqual([
        { name: 'main', type: 'local', readOnly: true, status: 'ready' },
        { name: 'broken', type: 'local', status: 'unavailable', error: expect.stringMatching(/Failed to initialize local vault/) },
      ]);
      expect(session.server.vaultNames).toEqual(['main']);
    });

    it('uses the only vault when none is named', async () => {
      const implicit = await session.call('list_tags');
      const explicit = await session.call('list_tags', { vault: 'main' });

      expect(implicit.isError).toBe(false);
      expect(implicit.payload).toEqual(explicit.payload);
      expect(implicit.payload).toEqual({ success: true, data: ['index', 'meeting', 'project'] });
    });

    it('names the available vaults when one is unknown or broken', async () => {
      await session.close();
      session = await connect({
        vaults: [vaultConfig(), { name: 'broken', type: 'local', path: path.join(temp.base, 'missing') }],
      });

      const unknown = await session.call('list_tags', { vault: 'nope' });
      const broken = await session.call('list_tags', { vault: 'broken' });

      expect(unknown.isError).toBe(true);
      expect(unknown.payload.error).toBe('Vault "nope" not found (available: main)');
      expect(broken.payload.error).toMatch(/Vault "broken" could not be opened/);
    });

    it('requires a vault name when there are several', async () => {
      const second = await createTempVault({ 'Other.md': 'other' });
      await session.close();
      session = await connect({ vaults: [vaultConfig(), { name: 'second', type: 'local', path: second.vault }] });

      const ambiguous = await session.call('list_folders');
      const chosen = await session.call('get_note', { vault: 'second', path: 'Other' });

      expect(ambiguous.payload.error).toBe('Several vaults are configured; pass "vault" (one of: main, second)');
      expect(chosen.payload.data.content).toBe('other');
      await second.cleanup();
    });

    it('says so when no vault is available at all', async () => {
      await session.close();
      session = await connect({ vaults: [] });

      const result = await session.call('list_tags');

      expect(result.payload.error).toMatch(/No vault is available/);
    });
  });

  describe('notes', () => {
    it('runs the whole life of a note', async () => {
      const created = await session.call('create_note', {
        path: 'Inbox/Fresh',
        content: 'First draft linking to [[Home]].',
        frontmatter: { status: 'draft' },
      });
      const fetched = await session.call('get_note', { path: 'Inbox/Fresh.md' });
      const found = await session.call('search_notes', { query: 'first draft' });
      const updated = await session.call('update_note', { path: 'Inbox/Fresh.md', content: 'Second draft.' });
      const removed = await session.call('delete_note', { path: 'Inbox/Fresh.md' });
      const gone = await session.call('get_note', { path: 'Inbox/Fresh.md' });

      expect(created.isError).toBe(false);
      expect(created.payload).toMatchObject({ success: true, data: { path: 'Inbox/Fresh.md', frontmatter: { status: 'draft' } } });
      expect(fetched.payload.data.links[0]).toMatchObject({ target: 'Home', type: 'internal' });
      expect(found.payload.data.map((note: { path: string }) => note.path)).toEqual(['Inbox/Fresh.md']);
      // The frontmatter survives an update that only sends a new body.
      expect(updated.payload.data.frontmatter).toEqual({ status: 'draft' });
      expect(updated.payload.data.content).toBe('Second draft.');
      expect(removed.payload).toEqual({ success: true });
      expect(gone.isError).toBe(true);
      expect(gone.payload).toEqual({ error: 'Failed to get note: Note not found: Inbox/Fresh.md' });
    });

    it('reports a failed operation as a tool error', async () => {
      const duplicate = await session.call('create_note', { path: 'Home.md', content: 'x' });
      const overwrite = await session.call('create_note', { path: 'Home.md', content: 'replaced', overwrite: true });

      expect(duplicate.isError).toBe(true);
      expect(duplicate.payload.error).toMatch(/Note already exists: Home\.md/);
      expect(overwrite.isError).toBe(false);
      expect(await temp.read('Home.md')).toBe('replaced');
    });

    it('keeps every note tool inside the vault', async () => {
      const secret = path.join(temp.base, 'secret.txt');
      await fs.writeFile(secret, 'TOP SECRET');

      const attempts = [
        await session.call('get_note', { path: '../secret.txt' }),
        await session.call('get_note', { path: secret }),
        await session.call('create_note', { path: '../pwned.md', content: 'x' }),
        await session.call('update_note', { path: '../secret.txt', content: 'x' }),
        await session.call('delete_note', { path: '../secret.txt' }),
        await session.call('get_related_notes', { path: '../secret.txt' }),
        await session.call('get_note_metadata', { path: '../secret.txt' }),
      ];

      for (const attempt of attempts) {
        expect(attempt.isError).toBe(true);
        expect(attempt.text).not.toContain('TOP SECRET');
      }
      expect(await fs.readFile(secret, 'utf-8')).toBe('TOP SECRET');
      expect((await fs.readdir(temp.base)).sort()).toEqual(['secret.txt', 'vault']);
    });

    it('reports vault statistics and folders', async () => {
      const stats = await session.call('get_vault_stats');
      const folders = await session.call('list_folders');

      expect(stats.payload.data).toMatchObject({ noteCount: 5, tags: { index: 1, project: 2, meeting: 1 } });
      expect(folders.payload.data).toEqual(['Projects', 'Templates']);
    });

    it('filters searches by tag, folder and limit', async () => {
      const byTag = await session.call('search_notes', { query: '', tags: ['project'] });
      const byFolder = await session.call('search_notes', { query: '', folder: 'Projects', limit: 1 });

      expect(byTag.payload.data.map((note: { path: string }) => note.path).sort()).toEqual(['Projects/Alpha Notes.md', 'Projects/Plan.md']);
      expect(byFolder.payload.data).toHaveLength(1);
    });
  });

  describe('listing and moving notes', () => {
    it('lists notes without content, by folder and in pages', async () => {
      const all = await session.call('list_notes');
      const projects = await session.call('list_notes', { folder: 'Projects/' });
      const page = await session.call('list_notes', { limit: 2, offset: 1 });

      expect(all.payload.total).toBe(5);
      expect(all.payload.notes.map((note: { path: string }) => note.path)).toEqual([
        'Home.md',
        'Ideas.md',
        'Projects/Alpha Notes.md',
        'Projects/Plan.md',
        'Templates/meeting.md',
      ]);
      expect(all.payload.notes[3]).toEqual({ path: 'Projects/Plan.md', title: 'The Plan', modified: expect.any(String) });
      expect(projects.payload.notes.map((note: { path: string }) => note.path)).toEqual(['Projects/Alpha Notes.md', 'Projects/Plan.md']);
      expect(page.payload).toMatchObject({ total: 5, offset: 1, notes: [{ path: 'Ideas.md' }, { path: 'Projects/Alpha Notes.md' }] });
    });

    it('moves a note and rewrites the links and canvas cards that pointed at it', async () => {
      await temp.write('Board.canvas', JSON.stringify({
        nodes: [
          { id: 'a', type: 'file', file: 'Projects/Plan.md', x: 0, y: 0, width: 10, height: 10 },
          { id: 'b', type: 'file', file: 'Ideas.md', x: 0, y: 0, width: 10, height: 10 },
        ],
        edges: [],
      }));
      await temp.write('Links.md', 'Path link: [plan](Projects/Plan.md#Intro). Embed: ![[Plan]]\n');

      const moved = await session.call('move_note', { from: 'projects/plan', to: 'Archive/Roadmap' });

      expect(moved.isError).toBe(false);
      expect(moved.payload).toEqual({
        from: 'Projects/Plan.md',
        to: 'Archive/Roadmap.md',
        updatedNotes: [
          { path: 'Home.md', links: 1 },
          { path: 'Links.md', links: 2 },
        ],
        updatedCanvases: ['Board.canvas'],
      });
      expect(await temp.exists('Projects/Plan.md')).toBe(false);
      expect(await temp.read('Archive/Roadmap.md')).toMatch(/^---\nstatus: active/);
      expect(await temp.read('Home.md')).toBe('# Home\n\nSee [[Roadmap]] and [[Ideas]]. #index\n');
      expect(await temp.read('Links.md')).toBe('Path link: [plan](Archive/Roadmap.md#Intro). Embed: ![[Roadmap]]\n');
      expect(JSON.parse(await temp.read('Board.canvas')).nodes.map((node: { file: string }) => node.file)).toEqual([
        'Archive/Roadmap.md',
        'Ideas.md',
      ]);

      // The vault reflects the move straight away.
      const note = await session.call('get_note', { path: 'Archive/Roadmap' });
      expect(note.payload.data.backlinks.map((link: { source: string }) => link.source).sort()).toEqual(['Home.md', 'Links.md', 'Links.md']);
    });

    it('can move a note without touching links', async () => {
      const moved = await session.call('move_note', { from: 'Ideas', to: 'Thoughts', updateLinks: false });

      expect(moved.payload).toMatchObject({ to: 'Thoughts.md', updatedNotes: [], updatedCanvases: [] });
      expect(await temp.read('Home.md')).toBe('# Home\n\nSee [[Plan]] and [[Ideas]]. #index\n');
    });

    it('refuses to replace another note or move one that does not exist', async () => {
      const clash = await session.call('move_note', { from: 'Ideas', to: 'Home' });
      const missing = await session.call('move_note', { from: 'Nope', to: 'Elsewhere' });
      const escape = await session.call('move_note', { from: 'Ideas', to: '../outside' });

      expect(clash.payload.error).toBe('Failed to move note: A note already exists at Home.md');
      expect(missing.payload.error).toBe('Failed to move note: Note not found: Nope.md');
      expect(escape.isError).toBe(true);
      expect(await temp.read('Ideas.md')).toBe('# Ideas\n\nLoose thoughts.\n');
      expect((await fs.readdir(temp.base)).sort()).toEqual(['vault']);
    });

    it('changes only the letter case of a name', async () => {
      const moved = await session.call('move_note', { from: 'Ideas', to: 'IDEAS' });

      expect(moved.payload).toMatchObject({ from: 'Ideas.md', to: 'IDEAS.md' });
      expect(await temp.read('IDEAS.md')).toBe('# Ideas\n\nLoose thoughts.\n');
    });
  });

  describe('knowledge graph', () => {
    it('builds the graph from resolved links', async () => {
      const { payload } = await session.call('get_knowledge_graph');
      const links = payload.edges
        .filter((edge: { type: string }) => edge.type === 'internal')
        .map((edge: { source: string; target: string }) => `${edge.source} -> ${edge.target}`);

      expect(links).toEqual(
        expect.arrayContaining(['Home.md -> Projects/Plan.md', 'Projects/Plan.md -> Projects/Alpha Notes.md', 'Projects/Alpha Notes.md -> Home.md'])
      );
    });

    it('analyzes, relates, suggests and finds paths', async () => {
      const analysis = await session.call('analyze_graph');
      const related = await session.call('get_related_notes', { path: 'Ideas', maxDepth: 1 });
      const suggestions = await session.call('suggest_links', { path: 'Ideas.md', limit: 2 });
      const route = await session.call('find_path', { from: 'Home', to: 'Projects/Alpha Notes' });
      const noRoute = await session.call('find_path', { from: 'Ideas', to: 'Home' });
      const backwards = await session.call('find_path', { from: 'Ideas', to: 'Home', followBacklinks: true });

      expect(analysis.payload.orphanNotes).toEqual(['Templates/meeting.md']);
      expect(analysis.payload.clusters).toEqual([['Home.md', 'Ideas.md', 'Projects/Alpha Notes.md', 'Projects/Plan.md']]);
      expect(related.payload.map((note: { path: string }) => note.path)).toEqual(['Home.md']);
      expect(suggestions.payload.length).toBeLessThanOrEqual(2);
      expect(route.payload).toEqual({ found: true, path: ['Home.md', 'Projects/Plan.md', 'Projects/Alpha Notes.md'] });
      expect(noRoute.payload).toEqual({ found: false, path: null });
      expect(backwards.payload).toEqual({ found: true, path: ['Ideas.md', 'Home.md'] });
    });

    it('reports a note that does not exist instead of an empty answer', async () => {
      const related = await session.call('get_related_notes', { path: 'Nope.md' });
      const suggestions = await session.call('suggest_links', { path: 'Nope.md' });
      const route = await session.call('find_path', { from: 'Home', to: 'Nope' });

      for (const result of [related, suggestions, route]) {
        expect(result.isError).toBe(true);
        expect(result.payload.error).toMatch(/Note not found: Nope/);
      }
    });
  });

  describe('canvas', () => {
    it('builds a canvas with several calls at once and edits it', async () => {
      const created = await session.call('create_canvas', { path: 'Boards/Map' });
      const nodes = await Promise.all([
        session.call('add_canvas_node', { canvasPath: 'Boards/Map', nodeType: 'file', file: 'Home.md', x: 0, y: 0, width: 300, height: 200 }),
        session.call('add_canvas_node', { canvasPath: 'Boards/Map', nodeType: 'text', text: '# Idea', x: 400, y: 0, width: 300, height: 200, color: '2' }),
        session.call('add_canvas_node', { canvasPath: 'Boards/Map', nodeType: 'link', url: 'https://example.com', x: 800, y: 0, width: 300, height: 200 }),
        session.call('add_canvas_node', { canvasPath: 'Boards/Map', nodeType: 'group', label: 'All', x: -50, y: -50, width: 1300, height: 300 }),
      ]);
      const [fileNode, textNode] = nodes.map(node => node.payload.data.id);
      const edge = await session.call('add_canvas_edge', {
        canvasPath: 'Boards/Map',
        fromNode: fileNode,
        toNode: textNode,
        fromSide: 'bottom',
        label: 'inspires',
      });
      const full = await session.call('get_canvas', { path: 'Boards/Map.canvas' });
      const removedEdge = await session.call('delete_canvas_edge', { canvasPath: 'Boards/Map', edgeId: edge.payload.data.id });
      const removedNode = await session.call('delete_canvas_node', { canvasPath: 'Boards/Map', nodeId: fileNode });
      const after = await session.call('get_canvas', { path: 'Boards/Map' });
      const listed = await session.call('list_canvas_files');

      expect(created.payload).toEqual({ success: true, data: { nodes: [], edges: [] } });
      expect(nodes.every(node => !node.isError)).toBe(true);
      expect(full.payload.data.nodes).toHaveLength(4);
      expect(full.payload.data.edges[0]).toMatchObject({ fromNode: fileNode, toNode: textNode, fromSide: 'bottom', toSide: 'left', label: 'inspires' });
      expect(removedEdge.payload).toEqual({ success: true });
      expect(removedNode.payload).toEqual({ success: true });
      expect(after.payload.data.nodes).toHaveLength(3);
      expect(listed.payload).toEqual({ success: true, data: ['Boards/Map.canvas'] });
    });

    it('reports canvas problems as errors', async () => {
      await session.call('create_canvas', { path: 'c' });

      const again = await session.call('create_canvas', { path: 'c' });
      const missingFile = await session.call('add_canvas_node', { canvasPath: 'c', nodeType: 'file', x: 0, y: 0, width: 1, height: 1 });
      const danglingEdge = await session.call('add_canvas_edge', { canvasPath: 'c', fromNode: 'a', toNode: 'b' });
      const outside = await session.call('get_canvas', { path: '../outside' });
      const badType = await session.call('add_canvas_node', { canvasPath: 'c', nodeType: 'video', x: 0, y: 0, width: 1, height: 1 });

      expect(again.payload.error).toMatch(/Canvas already exists/);
      expect(missingFile.payload.error).toMatch(/File path \(file\) is required/);
      expect(danglingEdge.payload.error).toMatch(/Node not found in canvas: a/);
      expect(outside.payload.error).toMatch(/Path traversal is not allowed/);
      expect(badType.isError).toBe(true);
    });
  });

  describe('dataview', () => {
    it('queries, groups and selects', async () => {
      const active = await session.call('dataview_query', {
        from: '#project',
        where: [{ field: 'rating', operator: 'gte', value: 5 }],
        select: ['status', 'Priority'],
      });
      const grouped = await session.call('dataview_query', { from: ['Projects'], groupBy: 'status', sort: [{ field: 'title' }] });

      expect(active.payload).toEqual({
        results: [{ path: 'Projects/Plan.md', title: 'The Plan', status: 'active', Priority: 'High' }],
        totalCount: 1,
        grouped: false,
      });
      expect(grouped.payload.grouped).toBe(true);
      expect(grouped.payload.results.map((group: { group: string }) => group.group)).toEqual(['(none)', 'active']);
    });

    it('returns metadata and unique values', async () => {
      const metadata = await session.call('get_note_metadata', { path: 'projects/plan' });
      const values = await session.call('get_unique_values', { field: 'tags' });
      const missing = await session.call('get_note_metadata', { path: 'Nope' });

      expect(metadata.payload).toMatchObject({ path: 'Projects/Plan.md', status: 'active', rating: 5, Priority: 'High', tags: ['project'] });
      expect(values.payload).toEqual(['index', 'meeting', 'project']);
      expect(missing.payload.error).toBe('Note not found: Nope');
    });
  });

  describe('templates', () => {
    it('lists, renders and creates from templates', async () => {
      const listed = await session.call('list_templates');
      const rendered = await session.call('render_template', {
        templatePath: 'Templates/meeting.md',
        targetPath: 'Meetings/Kickoff.md',
        variables: { attendees: 'Ada, Bob' },
      });
      const created = await session.call('create_from_template', {
        templatePath: 'meeting',
        targetPath: 'Meetings/Kickoff',
        frontmatter: { project: 'Q1' },
      });
      // Created by a service, not through the connector: still found at once.
      const found = await session.call('search_notes', { query: 'Kickoff' });
      const again = await session.call('create_from_template', { templatePath: 'meeting', targetPath: 'Meetings/Kickoff' });

      expect(listed.payload.data.map((template: { name: string }) => template.name)).toEqual(['meeting']);
      expect(rendered.payload.data.content).toContain('# Kickoff\n');
      expect(rendered.payload.data.content).toContain('With: Ada, Bob');
      expect(await temp.exists('Meetings/Kickoff.md')).toBe(true);
      expect(created.payload).toEqual({ success: true, data: 'Meetings/Kickoff.md' });
      expect(await temp.read('Meetings/Kickoff.md')).toBe(
        `---\ntags: [meeting]\nproject: Q1\n---\n# Kickoff\n\nDate: ${formatDate(new Date(), 'YYYY-MM-DD')}\nWith: TBD\n`
      );
      expect(found.payload.data.map((note: { path: string }) => note.path)).toEqual(['Meetings/Kickoff.md']);
      expect(again.payload.error).toMatch(/Note already exists/);
    });
  });

  describe('periodic notes', () => {
    it('creates notes for the day that was asked for, wherever the server runs', async () => {
      for (const timeZone of ['America/Chicago', 'Asia/Tokyo']) {
        await withTimeZone(timeZone, async () => {
          const daily = await session.call('create_daily_note', { date: '2025-10-16' });
          const info = await session.call('get_periodic_note_info', { type: 'daily', date: '2025-10-16' });

          expect(daily.payload).toEqual({ success: true, data: 'Daily Notes/2025-10-16.md' });
          expect(info.payload.data).toEqual({
            type: 'daily',
            date: '2025-10-16',
            path: 'Daily Notes/2025-10-16.md',
            title: '2025-10-16',
            exists: true,
          });
        });
      }
    });

    it('creates the other periods and lists them', async () => {
      const weekly = await session.call('create_weekly_note', { date: '2025-12-29' });
      const monthly = await session.call('create_monthly_note', { date: '2025-10-16' });
      const yearly = await session.call('create_yearly_note', { date: '2025-10-16' });
      await session.call('create_daily_note', { date: '2025-10-15' });
      await session.call('create_daily_note', { date: '2025-10-16' });
      await session.call('create_daily_note', { date: '2025-10-17' });
      const listed = await session.call('list_periodic_notes', { type: 'daily', startDate: '2025-10-16', endDate: '2025-10-17' });
      const today = await session.call('create_daily_note');

      expect(weekly.payload.data).toBe('Weekly Notes/2026-W01.md');
      expect(monthly.payload.data).toBe('Monthly Notes/2025-10.md');
      expect(yearly.payload.data).toBe('Yearly Notes/2025.md');
      expect(listed.payload.data.map((info: { date: string }) => info.date)).toEqual(['2025-10-17', '2025-10-16']);
      expect(today.payload.data).toBe(`Daily Notes/${formatDate(new Date(), 'YYYY-MM-DD')}.md`);
    });

    it('rejects a date that is not one', async () => {
      const result = await session.call('create_daily_note', { date: 'next tuesday' });

      expect(result.isError).toBe(true);
      expect(result.payload.error).toMatch(/Invalid date: "next tuesday"/);
      expect(await temp.exists('Daily Notes')).toBe(false);
    });

    it('honours periodicNotes settings, with per-vault settings on top', async () => {
      await session.close();
      session = await connect({
        vaults: [vaultConfig({ periodicNotes: { daily: { folder: 'Journal/Days' } } })],
        periodicNotes: {
          daily: { folder: 'Ignored', format: 'YYYY/MM-DD', template: 'Templates/meeting.md' },
          monthly: { folder: 'Journal/Months' },
        },
        templates: { dateFormat: 'DD.MM.YYYY' },
      });

      const daily = await session.call('create_daily_note', { date: '2025-10-16', variables: { attendees: 'me' } });
      const monthly = await session.call('create_monthly_note', { date: '2025-10-16' });

      expect(daily.payload.data).toBe('Journal/Days/2025/10-16.md');
      expect(monthly.payload.data).toBe('Journal/Months/2025-10.md');
      expect(await temp.read('Journal/Days/2025/10-16.md')).toBe('---\ntags: [meeting]\n---\n# 10-16\n\nDate: 2025-10-16\nWith: me\n');
    });
  });

  describe('read-only vaults', () => {
    it('refuse every tool that would change something', async () => {
      await session.close();
      await temp.write('c.canvas', '{"nodes":[{"id":"n","type":"text","text":"x","x":0,"y":0,"width":1,"height":1}],"edges":[]}');
      session = await connect({ vaults: [vaultConfig({ readOnly: true })] });
      const before = await fs.readdir(temp.vault, { recursive: true });

      const writes = [
        await session.call('create_note', { path: 'New.md', content: 'x' }),
        await session.call('update_note', { path: 'Home.md', content: 'x' }),
        await session.call('delete_note', { path: 'Home.md' }),
        await session.call('move_note', { from: 'Home.md', to: 'Elsewhere.md' }),
        await session.call('create_canvas', { path: 'new' }),
        await session.call('add_canvas_node', { canvasPath: 'c', nodeType: 'text', text: 'y', x: 0, y: 0, width: 1, height: 1 }),
        await session.call('add_canvas_edge', { canvasPath: 'c', fromNode: 'n', toNode: 'n' }),
        await session.call('delete_canvas_node', { canvasPath: 'c', nodeId: 'n' }),
        await session.call('delete_canvas_edge', { canvasPath: 'c', edgeId: 'e' }),
        await session.call('create_from_template', { templatePath: 'meeting', targetPath: 'M.md' }),
        await session.call('create_daily_note', { date: '2025-10-16' }),
        await session.call('create_weekly_note', {}),
      ];
      const reads = [
        await session.call('get_note', { path: 'Home.md' }),
        await session.call('get_canvas', { path: 'c' }),
        await session.call('render_template', { templatePath: 'meeting' }),
      ];

      for (const write of writes) {
        expect(write.isError).toBe(true);
        expect(write.payload.error).toMatch(/Vault "main" is read-only/);
      }
      expect(reads.every(read => !read.isError)).toBe(true);
      expect(await fs.readdir(temp.vault, { recursive: true })).toEqual(before);
    });
  });

  describe('resources', () => {
    it('lists notes as resources with valid URIs and reads them back', async () => {
      await temp.write('Folder With Spaces/A #1 note.md', 'spaced content');
      await session.close();
      session = await connect({ vaults: [vaultConfig({ name: 'My Vault' })] });

      const { resources } = await session.client.listResources();
      const spaced = resources.find(resource => resource.name === 'A #1 note');

      expect(resources).toHaveLength(6);
      expect(spaced).toMatchObject({
        uri: 'obsidian://My%20Vault/Folder%20With%20Spaces/A%20%231%20note.md',
        mimeType: 'text/markdown',
        description: 'Note from My Vault vault',
      });
      for (const resource of resources) {
        expect(() => new URL(resource.uri)).not.toThrow();
        const read = await session.client.readResource({ uri: resource.uri });
        expect(read.contents[0]).toMatchObject({ uri: resource.uri, mimeType: 'text/markdown' });
      }
      const read = await session.client.readResource({ uri: spaced!.uri });
      expect((read.contents[0] as { text: string }).text).toBe('spaced content');
    });

    it('advertises the URI template', async () => {
      const { resourceTemplates } = await session.client.listResourceTemplates();

      expect(resourceTemplates).toEqual([expect.objectContaining({ name: 'note', uriTemplate: 'obsidian://{vault}/{+path}' })]);
    });

    it('does not read outside the vault through a resource URI', async () => {
      await fs.writeFile(path.join(temp.base, 'secret.md'), 'TOP SECRET');

      const attempts = ['obsidian://main/../secret.md', 'obsidian://main/%2e%2e/secret.md', 'obsidian://main/..%2Fsecret.md', 'obsidian://nope/Home.md'];

      for (const uri of attempts) {
        await expect(session.client.readResource({ uri })).rejects.toThrow();
      }
    });
  });

  describe('remote vaults', () => {
    let remote: MockServer;

    afterEach(async () => {
      await remote?.close();
    });

    it('serve notes but not file-based tools', async () => {
      remote = await startMockServer(request => {
        if (request.url === '/') return { body: { ok: true } };
        if (request.url === '/vault') return { body: { notes: [{ path: 'Remote.md', content: '# Remote\n#cloud' }] } };
        if (request.url === '/vault/Remote.md') return { body: { content: '# Remote\n#cloud' } };
        return { status: 404, body: {} };
      });
      await session.close();
      session = await connect({ vaults: [{ name: 'cloud', type: 'remote', url: remote.url }] });

      const note = await session.call('get_note', { path: 'Remote' });
      const tags = await session.call('list_tags');
      const canvas = await session.call('list_canvas_files');
      const daily = await session.call('create_daily_note');
      const vaults = await session.call('list_vaults');

      expect(note.payload.data.title).toBe('Remote');
      expect(tags.payload.data).toEqual(['cloud']);
      expect(canvas.payload.error).toBe('Vault "cloud" is not a local vault');
      expect(daily.payload.error).toBe('Vault "cloud" is not a local vault');
      expect(vaults.payload).toEqual([{ name: 'cloud', type: 'remote', readOnly: false, status: 'ready' }]);
    });
  });

  describe('Obsidian app tools', () => {
    let plugin: MockServer;

    afterEach(async () => {
      await plugin?.close();
    });

    it('are only offered when the Obsidian API is configured', async () => {
      plugin = await startMockServer(request => {
        if (request.url === '/commands/') return { body: { commands: [{ id: 'app:reload', name: 'Reload app' }] } };
        if (request.url === '/active/') return { body: { path: 'Home.md', content: '# Home' } };
        return { status: 200, body: {} };
      });
      await session.close();
      session = await connect({ vaults: [vaultConfig()], obsidianApi: { restApiUrl: plugin.url, apiKey: 'k' } });

      const names = (await session.client.listTools()).tools.map(tool => tool.name);
      const opened = await session.call('open_in_obsidian', { path: 'Projects/Plan.md', newLeaf: true });
      const active = await session.call('get_active_note');
      const commands = await session.call('list_obsidian_commands');
      const executed = await session.call('execute_obsidian_command', { commandId: 'app:reload' });

      expect(names).toEqual(expect.arrayContaining(['open_in_obsidian', 'get_active_note', 'list_obsidian_commands', 'execute_obsidian_command']));
      expect(opened.payload).toEqual({ success: true });
      expect(active.payload.data.path).toBe('Home.md');
      expect(commands.payload.data).toEqual([{ id: 'app:reload', name: 'Reload app' }]);
      expect(executed.payload.success).toBe(true);
      expect(plugin.requests.map(request => `${request.method} ${request.url}`)).toEqual(
        expect.arrayContaining(['POST /open/Projects/Plan.md?newLeaf=true', 'POST /commands/app%3Areload/'])
      );
    });

    it('offer only a link when just the vault name is known', async () => {
      await session.close();
      session = await connect({ vaults: [vaultConfig()], obsidianApi: { vaultName: 'Main Vault' } });

      const names = (await session.client.listTools()).tools.map(tool => tool.name);
      const opened = await session.call('open_in_obsidian', { path: 'Home.md' });

      expect(names).toContain('open_in_obsidian');
      expect(names).not.toContain('execute_obsidian_command');
      expect(opened.payload).toEqual({ success: true, data: 'obsidian://open?vault=Main%20Vault&file=Home.md' });
    });
  });
});
