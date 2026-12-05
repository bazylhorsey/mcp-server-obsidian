import { HttpClient, HttpError, encodePath } from '../http.js';
import { startMockServer } from '../../__tests__/helpers.js';
import type { MockServer } from '../../__tests__/helpers.js';

describe('HTTP utils', () => {
  let server: MockServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  describe('encodePath', () => {
    it('encodes each segment and keeps the slashes', () => {
      expect(encodePath('Folder Name/Sub/My Note #1?.md')).toBe('Folder%20Name/Sub/My%20Note%20%231%3F.md');
      expect(encodePath('/leading/and/trailing/')).toBe('leading/and/trailing');
      expect(encodePath('日本語/ノート.md')).toBe('%E6%97%A5%E6%9C%AC%E8%AA%9E/%E3%83%8E%E3%83%BC%E3%83%88.md');
    });
  });

  describe('HttpClient', () => {
    it('rejects URLs that are not http or https', () => {
      expect(() => new HttpClient({ baseUrl: 'file:///etc/passwd' })).toThrow(/Unsupported URL scheme/);
      expect(() => new HttpClient({ baseUrl: 'not a url' })).toThrow();
    });

    it('joins the base URL and path, keeping a base path prefix', async () => {
      server = await startMockServer(() => ({ body: { ok: true } }));
      const client = new HttpClient({ baseUrl: `${server.url}/api/` });

      await client.get('/vault/a%20b.md', { query: { newLeaf: 'true', skipped: undefined } });
      await client.get('/');

      expect(server.requests.map(request => request.url)).toEqual(['/api/vault/a%20b.md?newLeaf=true', '/api/']);
    });

    it('sends the API key as a bearer token, and none without a key', async () => {
      server = await startMockServer(() => ({ body: {} }));

      await new HttpClient({ baseUrl: server.url, apiKey: 'secret' }).get('/');
      await new HttpClient({ baseUrl: server.url }).get('/');

      expect(server.requests[0].headers.authorization).toBe('Bearer secret');
      expect(server.requests[1].headers.authorization).toBeUndefined();
    });

    it('sends JSON bodies and parses JSON responses', async () => {
      server = await startMockServer(request => ({ body: { echoed: JSON.parse(request.body) } }));
      const client = new HttpClient({ baseUrl: server.url });

      const post = await client.post('/x', { content: 'hello' });
      const put = await client.put('/x', { n: 1 });

      expect(post).toEqual({ status: 200, data: { echoed: { content: 'hello' } } });
      expect(put.data).toEqual({ echoed: { n: 1 } });
      expect(server.requests[0].headers['content-type']).toBe('application/json');
      expect(server.requests.map(request => request.method)).toEqual(['POST', 'PUT']);
    });

    it('sends text bodies as they are when given a content type', async () => {
      server = await startMockServer(() => ({ status: 204 }));
      const client = new HttpClient({ baseUrl: server.url });

      const response = await client.put('/note.md', '# Title', { contentType: 'text/markdown' });

      expect(server.requests[0].body).toBe('# Title');
      expect(server.requests[0].headers['content-type']).toBe('text/markdown');
      expect(response).toEqual({ status: 204, data: undefined });
    });

    it('returns text responses as text', async () => {
      server = await startMockServer(() => ({ body: '# Markdown' }));

      const response = await new HttpClient({ baseUrl: server.url }).get('/note.md');

      expect(response.data).toBe('# Markdown');
    });

    it('falls back to text for a body mislabelled as JSON', async () => {
      server = await startMockServer(() => ({ body: 'not json', headers: { 'Content-Type': 'application/json' } }));

      const response = await new HttpClient({ baseUrl: server.url }).get('/');

      expect(response.data).toBe('not json');
    });

    it('throws HttpError with the status and body for error responses', async () => {
      server = await startMockServer(() => ({ status: 404, body: { message: 'no such note' } }));

      const error = await new HttpClient({ baseUrl: server.url }).delete('/missing').catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpError);
      expect((error as HttpError).status).toBe(404);
      expect((error as HttpError).message).toBe('HTTP 404 Not Found');
      expect(JSON.parse((error as HttpError).body)).toEqual({ message: 'no such note' });
    });

    it('times out with a clear message', async () => {
      server = await startMockServer(() => ({ body: {}, delayMs: 500 }));
      const client = new HttpClient({ baseUrl: server.url, timeoutMs: 50 });

      await expect(client.get('/')).rejects.toThrow('Request timed out after 50 ms');
    });

    it('says why a connection failed', async () => {
      server = await startMockServer(() => ({ body: {} }));
      const url = server.url;
      await server.close();
      server = undefined;

      await expect(new HttpClient({ baseUrl: url }).get('/')).rejects.toThrow(/ECONNREFUSED/);
    });
  });
});
