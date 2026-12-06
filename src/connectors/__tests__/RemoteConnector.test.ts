import { RemoteConnector } from '../RemoteConnector.js';
import { startMockServer, tick } from '../../__tests__/helpers.js';
import type { MockResponse, MockServer, RecordedRequest } from '../../__tests__/helpers.js';

/**
 * A minimal sync server that implements the contract in docs/VAULT_TYPES.md.
 */
function createSyncServer(initial: Record<string, string>, extra: (request: RecordedRequest) => MockResponse | undefined = () => undefined) {
  const notes = new Map(Object.entries(initial));

  const handler = (request: RecordedRequest): MockResponse => {
    const custom = extra(request);
    if (custom) {
      return custom;
    }

    const [pathname] = request.url.split('?');

    if (request.headers.authorization !== 'Bearer key-123') {
      return { status: 401, body: { message: 'unauthorized' } };
    }
    if (pathname === '/') {
      return { body: { ok: true } };
    }
    if (pathname === '/vault' && request.method === 'GET') {
      return { body: { notes: Array.from(notes, ([path, content]) => ({ path, content })) } };
    }
    if (pathname.startsWith('/vault/')) {
      const notePath = pathname.slice('/vault/'.length).split('/').map(decodeURIComponent).join('/');

      switch (request.method) {
        case 'GET':
          return notes.has(notePath) ? { body: { content: notes.get(notePath) } } : { status: 404, body: { message: 'not found' } };
        case 'POST':
        case 'PUT':
          notes.set(notePath, JSON.parse(request.body).content);
          return { body: { ok: true } };
        case 'DELETE':
          return notes.delete(notePath) ? { status: 204 } : { status: 404, body: { message: 'not found' } };
      }
    }

    // /search, /stats, /folders and /tags are optional; this server has none.
    return { status: 404, body: { message: 'no such route' } };
  };

  return { notes, handler };
}

describe('RemoteConnector', () => {
  let server: MockServer;
  let connector: RemoteConnector;
  let notes: Map<string, string>;

  const start = async (extra?: Parameters<typeof createSyncServer>[1], config: Record<string, unknown> = {}) => {
    const sync = createSyncServer(
      {
        'Home.md': '# Home\n\nSee [[Plan]]. #index\n',
        'Projects/Plan.md': '---\nstatus: active\ntags: [project]\n---\nBack to [[Home]].\n',
        'Projects/My Note #1.md': 'Spaces and symbols.\n',
        'Empty.md': '',
      },
      extra
    );
    notes = sync.notes;
    server = await startMockServer(sync.handler);
    connector = new RemoteConnector({ name: 'remote', type: 'remote', url: server.url, apiKey: 'key-123', ...config });
    return connector.initialize();
  };

  afterEach(async () => {
    await connector?.close();
    await server?.close();
  });

  describe('initialize', () => {
    it('connects and loads every note, including empty ones', async () => {
      expect(await start()).toEqual({ success: true });

      const all = await connector.getAllNotes();

      expect(all.data?.map(note => note.path).sort()).toEqual(['Empty.md', 'Home.md', 'Projects/My Note #1.md', 'Projects/Plan.md']);
    });

    it('fails when the server rejects the API key', async () => {
      const sync = createSyncServer({});
      server = await startMockServer(sync.handler);
      connector = new RemoteConnector({ name: 'remote', type: 'remote', url: server.url, apiKey: 'wrong' });

      const result = await connector.initialize();

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Failed to initialize remote vault: HTTP 401/);
    });

    it('fails when the vault listing is not what the contract says', async () => {
      const result = await start(request => (request.url === '/vault' ? { body: { files: ['a.md'] } } : undefined));

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Unexpected response from GET \/vault/);
    });

    it('accepts a bare array as the vault listing', async () => {
      const result = await start(request =>
        request.url === '/vault' ? { body: [{ path: 'Only.md', content: 'x' }, { name: 'Named.md', content: 'y' }, { content: 'no path' }] } : undefined
      );

      expect(result.success).toBe(true);
      expect((await connector.getAllNotes()).data?.map(note => note.path)).toEqual(['Only.md', 'Named.md']);
    });

    it('requires a URL with a supported scheme', () => {
      expect(() => new RemoteConnector({ name: 'x', type: 'remote' })).toThrow('Remote vault URL is required');
      expect(() => new RemoteConnector({ name: 'x', type: 'remote', url: 'ftp://example.com' })).toThrow(/Unsupported URL scheme/);
    });
  });

  describe('reading', () => {
    beforeEach(async () => {
      await start();
    });

    it('gets a note with backlinks worked out from the other notes', async () => {
      const result = await connector.getNote('Projects/Plan');

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ path: 'Projects/Plan.md', frontmatter: { status: 'active' } });
      expect(result.data?.backlinks?.map(link => link.source)).toEqual(['Home.md']);
    });

    it('encodes the path one segment at a time', async () => {
      await connector.getNote('Projects/My Note #1.md');

      expect(server.requests.at(-1)?.url).toBe('/vault/Projects/My%20Note%20%231.md');
    });

    it('always asks the server, so a change there is seen', async () => {
      notes.set('Home.md', '# Changed on the server\n');

      const result = await connector.getNote('Home.md');

      expect(result.data?.title).toBe('Changed on the server');
    });

    it('reports a missing note', async () => {
      const result = await connector.getNote('Nope.md');

      expect(result).toEqual({ success: false, error: 'Failed to get note: Note not found: Nope.md' });
    });

    it('refuses paths that try to leave the vault', async () => {
      const before = server.requests.length;

      const result = await connector.getNote('../../etc/passwd');

      expect(result.error).toMatch(/Path traversal is not allowed/);
      expect(server.requests).toHaveLength(before);
    });

    it('answers from the cache when the server cannot be reached', async () => {
      await connector.getNote('Home.md');
      await server.close();

      const result = await connector.getNote('Home.md');

      expect(result.success).toBe(true);
      expect(result.data?.title).toBe('Home');
    });
  });

  describe('writing', () => {
    beforeEach(async () => {
      await start();
    });

    it('creates a note', async () => {
      const result = await connector.createNote('New/Idea', '# Idea', { status: 'draft' });

      expect(result.success).toBe(true);
      expect(result.data?.path).toBe('New/Idea.md');
      expect(notes.get('New/Idea.md')).toBe('---\nstatus: draft\n---\n# Idea');
    });

    it('refuses to replace an existing note unless asked to', async () => {
      const refused = await connector.createNote('Home.md', 'clobbered');
      const forced = await connector.createNote('Home.md', 'replaced', undefined, { overwrite: true });

      expect(refused.error).toMatch(/Note already exists: Home\.md/);
      expect(forced.success).toBe(true);
      expect(notes.get('Home.md')).toBe('replaced');
    });

    it('keeps the frontmatter when updating the body only', async () => {
      const result = await connector.updateNote('Projects/Plan.md', 'New body.');

      expect(result.success).toBe(true);
      expect(notes.get('Projects/Plan.md')).toBe('---\nstatus: active\ntags: [project]\n---\nNew body.');
    });

    it('replaces the frontmatter when one is given', async () => {
      await connector.updateNote('Projects/Plan.md', 'New body.', { status: 'done' });

      expect(notes.get('Projects/Plan.md')).toBe('---\nstatus: done\n---\nNew body.');
    });

    it('does not create a note by updating it', async () => {
      const result = await connector.updateNote('Ghost.md', 'boo');

      expect(result.error).toMatch(/Note not found: Ghost\.md/);
      expect(notes.has('Ghost.md')).toBe(false);
    });

    it('deletes a note', async () => {
      const result = await connector.deleteNote('Empty.md');

      expect(result).toEqual({ success: true });
      expect(notes.has('Empty.md')).toBe(false);
      expect((await connector.getAllNotes()).data?.map(note => note.path)).not.toContain('Empty.md');
      expect((await connector.deleteNote('Empty.md')).error).toMatch(/Failed to delete note: HTTP 404/);
    });
  });

  describe('moving notes', () => {
    it('moves a note on the server and rewrites the links to it', async () => {
      await start();

      const moved = await connector.moveNote('Projects/Plan', 'Archive/Roadmap');

      expect(moved).toEqual({
        success: true,
        data: { from: 'Projects/Plan.md', to: 'Archive/Roadmap.md', updatedNotes: [{ path: 'Home.md', links: 1 }] },
      });
      expect(notes.has('Projects/Plan.md')).toBe(false);
      expect(notes.get('Archive/Roadmap.md')).toBe('---\nstatus: active\ntags: [project]\n---\nBack to [[Home]].\n');
      expect(notes.get('Home.md')).toBe('# Home\n\nSee [[Roadmap]]. #index\n');
      expect((await connector.getAllNotes()).data?.map(note => note.path).sort()).toEqual([
        'Archive/Roadmap.md',
        'Empty.md',
        'Home.md',
        'Projects/My Note #1.md',
      ]);
    });

    it('refuses a move that would replace a note or only change letter case', async () => {
      await start();

      const clash = await connector.moveNote('Projects/Plan', 'Home');
      const caseOnly = await connector.moveNote('Home', 'HOME');

      expect(clash.error).toBe('Failed to move note: A note already exists at Home.md');
      expect(caseOnly.error).toMatch(/cannot change only the letter case/);
      expect(notes.has('Projects/Plan.md') && notes.has('Home.md')).toBe(true);
    });
  });

  describe('search, statistics and listings', () => {
    it('falls back to searching its own copy when the server has no search', async () => {
      await start();

      const byQuery = await connector.searchNotes({ query: 'symbols', includeContent: true });
      const byTag = await connector.searchNotes({ query: '', tags: ['project'] });
      const byFolder = await connector.searchNotes({ query: '', folder: 'Projects' });

      expect(byQuery.data?.map(note => note.path)).toEqual(['Projects/My Note #1.md']);
      expect(byTag.data?.map(note => note.path)).toEqual(['Projects/Plan.md']);
      expect(byFolder.data).toHaveLength(2);
    });

    it('uses the server search when there is one', async () => {
      await start(request =>
        request.url === '/search' ? { body: { notes: [{ path: 'FromServer.md', title: 'From server', content: '' }] } } : undefined
      );

      const result = await connector.searchNotes({ query: 'anything' });

      expect(result.data?.map(note => note.path)).toEqual(['FromServer.md']);
      expect(JSON.parse(server.requests.at(-1)!.body)).toEqual({ query: 'anything' });
    });

    it('computes statistics, folders and tags itself when the server has none', async () => {
      await start();

      const stats = await connector.getStats();
      const folders = await connector.listFolders();
      const tags = await connector.listTags();

      expect(JSON.parse(JSON.stringify(stats.data))).toMatchObject({ noteCount: 4, tags: { index: 1, project: 1 } });
      expect(folders.data).toEqual(['Projects']);
      expect(tags.data).toEqual(['index', 'project']);
    });

    it('uses server statistics, folders and tags when they exist', async () => {
      await start(request => {
        if (request.url === '/stats') return { body: { noteCount: 99, totalWords: 1, totalLinks: 0, tags: {} } };
        if (request.url === '/folders') return { body: ['ServerFolder'] };
        if (request.url === '/tags') return { body: ['server-tag'] };
        return undefined;
      });

      expect((await connector.getStats()).data?.noteCount).toBe(99);
      expect((await connector.listFolders()).data).toEqual(['ServerFolder']);
      expect((await connector.listTags()).data).toEqual(['server-tag']);
    });
  });

  describe('behaviour over time', () => {
    it('re-reads the vault on the configured interval', async () => {
      await start(undefined, { syncInterval: 30 });
      notes.set('Later.md', 'added on the server');

      await tick(120);

      expect((await connector.getAllNotes()).data?.map(note => note.path)).toContain('Later.md');
    });

    it('refuses changes to a read-only vault', async () => {
      await start(undefined, { readOnly: true });
      const before = server.requests.length;

      const results = [
        await connector.createNote('New.md', 'x'),
        await connector.updateNote('Home.md', 'x'),
        await connector.deleteNote('Home.md'),
      ];

      for (const result of results) {
        expect(result.error).toMatch(/Vault "remote" is read-only/);
      }
      expect(server.requests).toHaveLength(before);
    });
  });
});
