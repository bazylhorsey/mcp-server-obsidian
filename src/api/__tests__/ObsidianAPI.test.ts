import { ObsidianAPI } from '../ObsidianAPI.js';
import { startMockServer } from '../../__tests__/helpers.js';
import type { MockResponse, MockServer, RecordedRequest } from '../../__tests__/helpers.js';

/**
 * Stands in for the Local REST API plugin, using the routes its
 * documentation lists: GET /, POST /open/{path}, GET /commands/,
 * POST /commands/{commandId}/ and GET /active/.
 */
function localRestApi(request: RecordedRequest): MockResponse {
  const [pathname] = request.url.split('?');

  if (pathname === '/') {
    return { body: { status: 'OK', authenticated: request.headers.authorization === 'Bearer plugin-key' } };
  }
  if (request.headers.authorization !== 'Bearer plugin-key') {
    return { status: 401, body: { message: 'Authorization required.', errorCode: 40101 } };
  }
  if (request.method === 'POST' && pathname.startsWith('/open/')) {
    return { status: 200, body: '' };
  }
  if (request.method === 'GET' && pathname === '/commands/') {
    return { body: { commands: [{ id: 'app:open-settings', name: 'Open settings' }, { id: 'editor:toggle-bold', name: 'Toggle bold' }] } };
  }
  if (request.method === 'POST' && pathname.startsWith('/commands/')) {
    const id = decodeURIComponent(pathname.slice('/commands/'.length).replace(/\/$/, ''));
    return id === 'app:open-settings' ? { status: 204 } : { status: 404, body: { message: 'The command you specified does not exist.', errorCode: 40149 } };
  }
  if (request.method === 'GET' && pathname === '/active/') {
    return { body: { path: 'Projects/Plan.md', content: '# Plan', frontmatter: {}, tags: [] } };
  }
  return { status: 404, body: { message: 'Not Found', errorCode: 40400 } };
}

describe('ObsidianAPI', () => {
  let server: MockServer | undefined;

  const connect = async (handler = localRestApi, apiKey = 'plugin-key') => {
    server = await startMockServer(handler);
    return new ObsidianAPI({ restApiUrl: server.url, apiKey, vaultName: 'My Vault' });
  };

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  describe('availability', () => {
    it('is available when the plugin answers', async () => {
      const api = await connect();

      expect(api.hasRestApi).toBe(true);
      expect(await api.isAvailable()).toBe(true);
    });

    it('is not available when nothing is listening or nothing is configured', async () => {
      const api = await connect();
      await server?.close();
      server = undefined;

      expect(await api.isAvailable()).toBe(false);
      expect(await new ObsidianAPI().isAvailable()).toBe(false);
      expect(new ObsidianAPI({ vaultName: 'x' }).hasRestApi).toBe(false);
    });
  });

  describe('openNote', () => {
    it('opens a note through POST /open/{path}', async () => {
      const api = await connect();

      const result = await api.openNote('Projects/My Plan.md');

      expect(result).toEqual({ success: true });
      expect(server?.requests.at(-1)).toMatchObject({ method: 'POST', url: '/open/Projects/My%20Plan.md' });
    });

    it('asks for a new tab when requested', async () => {
      const api = await connect();

      await api.openNote('Home.md', { newLeaf: true });

      expect(server?.requests.at(-1)?.url).toBe('/open/Home.md?newLeaf=true');
    });

    it('refuses a path that leaves the vault', async () => {
      const api = await connect();

      const result = await api.openNote('../../etc/passwd');

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Path traversal is not allowed/);
      expect(server?.requests).toHaveLength(0);
    });

    it('returns an obsidian:// link when only a vault name is configured', async () => {
      const api = new ObsidianAPI({ vaultName: 'My Vault' });

      const plain = await api.openNote('Projects/My Plan.md');
      const newTab = await api.openNote('Home.md', { newLeaf: true });

      expect(plain).toEqual({ success: true, data: 'obsidian://open?vault=My%20Vault&file=Projects%2FMy%20Plan.md' });
      expect(newTab.data).toBe('obsidian://open?vault=My%20Vault&file=Home.md&newpane=true');
    });

    it('fails when nothing is configured', async () => {
      expect(await new ObsidianAPI().openNote('Home.md')).toEqual({
        success: false,
        error: 'No Obsidian API connection configured',
      });
    });

    it("passes on the plugin's own error message", async () => {
      const api = await connect(localRestApi, 'wrong-key');

      const result = await api.openNote('Home.md');

      expect(result).toEqual({ success: false, error: 'Failed to open note: HTTP 401 Unauthorized: Authorization required.' });
    });
  });

  describe('commands', () => {
    it('lists commands', async () => {
      const api = await connect();

      const result = await api.listCommands();

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(2);
      expect(result.data?.[0]).toEqual({ id: 'app:open-settings', name: 'Open settings' });
    });

    it('accepts a bare array or an unexpected body', async () => {
      const array = await connect(() => ({ body: [{ id: 'a', name: 'A' }] }));
      expect((await array.listCommands()).data).toEqual([{ id: 'a', name: 'A' }]);
      await server?.close();

      const odd = await connect(() => ({ body: { something: 'else' } }));
      expect((await odd.listCommands()).data).toEqual([]);
    });

    it('executes a command through POST /commands/{id}/', async () => {
      const api = await connect();

      const result = await api.executeCommand('app:open-settings');

      expect(result.success).toBe(true);
      expect(server?.requests.at(-1)).toMatchObject({ method: 'POST', url: '/commands/app%3Aopen-settings/' });
    });

    it('reports an unknown command', async () => {
      const api = await connect();

      const result = await api.executeCommand('no:such-command');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Failed to execute command: HTTP 404 Not Found: The command you specified does not exist.');
    });

    it('requires a command id and the REST API', async () => {
      const api = await connect();

      expect((await api.executeCommand('  ')).error).toBe('Command id is required');
      expect((await new ObsidianAPI({ vaultName: 'x' }).executeCommand('a')).error).toBe('REST API not configured');
      expect((await new ObsidianAPI({ vaultName: 'x' }).listCommands()).error).toBe('REST API not configured');
      expect(server?.requests).toHaveLength(0);
    });
  });

  describe('getActiveFile', () => {
    it('returns the active note with its path', async () => {
      const api = await connect();

      const result = await api.getActiveFile();

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ path: 'Projects/Plan.md', content: '# Plan' });
      expect(server?.requests.at(-1)?.headers.accept).toBe('application/vnd.olrapi.note+json');
    });

    it('says so when no file is open', async () => {
      const api = await connect(request => (request.url === '/active/' ? { status: 404, body: { message: 'Not Found' } } : localRestApi(request)));

      expect(await api.getActiveFile()).toEqual({ success: false, error: 'No file is active in Obsidian' });
    });

    it('needs the REST API', async () => {
      expect((await new ObsidianAPI({ vaultName: 'x' }).getActiveFile()).error).toBe('REST API not configured');
    });
  });

  it('closes without error', () => {
    expect(() => new ObsidianAPI().close()).not.toThrow();
  });
});
