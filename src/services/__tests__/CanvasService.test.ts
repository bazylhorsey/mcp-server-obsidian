import { promises as fs } from 'fs';
import path from 'path';
import { CanvasService } from '../CanvasService.js';
import { createTempVault } from '../../__tests__/helpers.js';
import type { TempVault } from '../../__tests__/helpers.js';

describe('CanvasService', () => {
  let temp: TempVault;
  const canvas = new CanvasService();

  const readFile = async (relativePath: string) => JSON.parse(await temp.read(relativePath));
  const box = { x: 0, y: 0, width: 200, height: 100 };

  beforeEach(async () => {
    temp = await createTempVault();
  });

  afterEach(async () => {
    await temp.cleanup();
  });

  describe('createCanvas', () => {
    it('creates an empty canvas, adding the extension and folders as needed', async () => {
      const result = await canvas.createCanvas(temp.vault, 'boards/map');

      expect(result).toEqual({ success: true, data: { nodes: [], edges: [] } });
      expect(await readFile('boards/map.canvas')).toEqual({ nodes: [], edges: [] });
    });

    it('refuses to replace an existing canvas', async () => {
      await canvas.createCanvas(temp.vault, 'map.canvas');
      await canvas.addTextNode(temp.vault, 'map.canvas', { ...box, text: 'keep me' });

      const result = await canvas.createCanvas(temp.vault, 'map.canvas');

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Canvas already exists: map\.canvas/);
      expect((await readFile('map.canvas')).nodes).toHaveLength(1);
    });

    it('cannot be pointed at a note', async () => {
      await temp.write('Note.md', '# A note');

      const result = await canvas.createCanvas(temp.vault, 'Note.md');

      // The canvas goes to Note.md.canvas; the note is untouched.
      expect(result.success).toBe(true);
      expect(await temp.read('Note.md')).toBe('# A note');
      expect(await temp.exists('Note.md.canvas')).toBe(true);
    });
  });

  describe('readCanvas', () => {
    it('reads a canvas', async () => {
      await temp.write('a.canvas', JSON.stringify({ nodes: [{ id: 'n1', type: 'text', text: 'hi', ...box }], edges: [] }));

      const result = await canvas.readCanvas(temp.vault, 'a');

      expect(result.success).toBe(true);
      expect(result.data?.nodes).toHaveLength(1);
    });

    it.each([
      ['an empty file', ''],
      ['an empty object', '{}'],
      ['a canvas without edges', '{"nodes":[]}'],
    ])('treats %s as an empty canvas', async (_name, content) => {
      await temp.write('new.canvas', content);

      const result = await canvas.readCanvas(temp.vault, 'new.canvas');

      expect(result).toEqual({ success: true, data: { nodes: [], edges: [] } });
    });

    it('reports a missing canvas without the absolute path', async () => {
      const result = await canvas.readCanvas(temp.vault, 'missing.canvas');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Failed to read canvas: File not found: missing.canvas');
    });

    it('reports a file that is not a canvas', async () => {
      await temp.write('bad.canvas', '[1, 2, 3]');
      await temp.write('broken.canvas', '{ not json');

      expect((await canvas.readCanvas(temp.vault, 'bad.canvas')).error).toMatch(/does not contain a JSON object/);
      expect((await canvas.readCanvas(temp.vault, 'broken.canvas')).success).toBe(false);
    });
  });

  describe('nodes', () => {
    beforeEach(async () => {
      await canvas.createCanvas(temp.vault, 'c.canvas');
    });

    it('adds each kind of node', async () => {
      const file = await canvas.addFileNode(temp.vault, 'c', { ...box, file: 'Notes/A.md', subpath: '#Intro' });
      const text = await canvas.addTextNode(temp.vault, 'c', { ...box, text: '# Hello', color: '1' });
      const link = await canvas.addLinkNode(temp.vault, 'c', { ...box, url: 'https://example.com', color: '#FF0000' });
      const group = await canvas.addGroupNode(temp.vault, 'c', { ...box, label: 'Group' });

      expect(file.data).toMatchObject({ type: 'file', file: 'Notes/A.md', subpath: '#Intro' });
      expect(text.data).toMatchObject({ type: 'text', text: '# Hello', color: '1' });
      expect(link.data).toMatchObject({ type: 'link', url: 'https://example.com' });
      expect(group.data).toMatchObject({ type: 'group', label: 'Group' });

      const saved = await readFile('c.canvas');
      expect(saved.nodes.map((node: { type: string }) => node.type)).toEqual(['file', 'text', 'link', 'group']);
      expect(new Set(saved.nodes.map((node: { id: string }) => node.id)).size).toBe(4);
    });

    it('works on a canvas Obsidian created as an empty object', async () => {
      await temp.write('fresh.canvas', '{}');

      const result = await canvas.addTextNode(temp.vault, 'fresh.canvas', { ...box, text: 'first' });

      expect(result.success).toBe(true);
      expect(await readFile('fresh.canvas')).toMatchObject({ nodes: [{ text: 'first' }], edges: [] });
    });

    it('keeps every node when several are added at once', async () => {
      const count = 20;

      const results = await Promise.all(
        Array.from({ length: count }, (_, index) =>
          canvas.addTextNode(temp.vault, 'c.canvas', { ...box, x: index * 250, text: `node ${index}` })
        )
      );

      expect(results.every(result => result.success)).toBe(true);
      const saved = await readFile('c.canvas');
      // Without a lock the calls overwrite each other and most nodes vanish.
      expect(saved.nodes).toHaveLength(count);
      expect(saved.nodes.map((node: { text: string }) => node.text).sort()).toEqual(
        Array.from({ length: count }, (_, index) => `node ${index}`).sort()
      );
    });

    it('validates what a node needs', async () => {
      const noFile = await canvas.addFileNode(temp.vault, 'c', { ...box, file: undefined as unknown as string });
      const noText = await canvas.addTextNode(temp.vault, 'c', { ...box, text: undefined as unknown as string });
      const noUrl = await canvas.addLinkNode(temp.vault, 'c', { ...box, url: '' });
      const badColor = await canvas.addTextNode(temp.vault, 'c', { ...box, text: 'x', color: 'red' });
      const badSize = await canvas.addTextNode(temp.vault, 'c', { ...box, width: Number.NaN, text: 'x' });

      expect(noFile.error).toMatch(/File path \(file\) is required/);
      expect(noText.error).toMatch(/Text content \(text\) is required/);
      expect(noUrl.error).toMatch(/URL \(url\) is required/);
      expect(badColor.error).toMatch(/Invalid color "red"/);
      expect(badSize.error).toMatch(/"width" must be a number/);
      expect((await readFile('c.canvas')).nodes).toHaveLength(0);
    });

    it('refuses a node id that is already taken', async () => {
      await canvas.addTextNode(temp.vault, 'c', { ...box, id: 'fixed', text: 'one' });

      const again = await canvas.addTextNode(temp.vault, 'c', { ...box, id: 'fixed', text: 'two' });

      expect(again.error).toMatch(/Node id already in use: fixed/);
    });

    it('keeps properties it does not know about', async () => {
      await temp.write('rich.canvas', JSON.stringify({ nodes: [], edges: [], metadata: { version: '1.0' } }));

      await canvas.addTextNode(temp.vault, 'rich.canvas', { ...box, text: 'x' });

      expect((await readFile('rich.canvas')).metadata).toEqual({ version: '1.0' });
    });
  });

  describe('edges', () => {
    beforeEach(async () => {
      await canvas.createCanvas(temp.vault, 'c.canvas');
      await canvas.addTextNode(temp.vault, 'c', { ...box, id: 'a', text: 'A' });
      await canvas.addTextNode(temp.vault, 'c', { ...box, id: 'b', text: 'B' });
    });

    it('connects two nodes with sensible defaults', async () => {
      const result = await canvas.addEdge(temp.vault, 'c', { fromNode: 'a', toNode: 'b', label: 'leads to' });

      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({
        fromNode: 'a',
        fromSide: 'right',
        toNode: 'b',
        toSide: 'left',
        toEnd: 'arrow',
        label: 'leads to',
      });
      expect((await readFile('c.canvas')).edges).toHaveLength(1);
    });

    it('refuses an edge to a node that is not on the canvas', async () => {
      const result = await canvas.addEdge(temp.vault, 'c', { fromNode: 'a', toNode: 'ghost' });

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Node not found in canvas: ghost/);
      expect((await readFile('c.canvas')).edges).toHaveLength(0);
    });

    it('validates colour and duplicate ids', async () => {
      await canvas.addEdge(temp.vault, 'c', { id: 'e1', fromNode: 'a', toNode: 'b' });

      const duplicate = await canvas.addEdge(temp.vault, 'c', { id: 'e1', fromNode: 'b', toNode: 'a' });
      const badColor = await canvas.addEdge(temp.vault, 'c', { fromNode: 'a', toNode: 'b', color: '7' });

      expect(duplicate.error).toMatch(/Edge id already in use: e1/);
      expect(badColor.error).toMatch(/Invalid color "7"/);
    });

    it('deletes an edge', async () => {
      await canvas.addEdge(temp.vault, 'c', { id: 'e1', fromNode: 'a', toNode: 'b' });

      expect(await canvas.deleteEdge(temp.vault, 'c', 'e1')).toEqual({ success: true });
      expect((await readFile('c.canvas')).edges).toHaveLength(0);
      expect((await canvas.deleteEdge(temp.vault, 'c', 'e1')).error).toMatch(/Edge not found in canvas: e1/);
    });

    it('deletes a node together with its edges', async () => {
      await canvas.addTextNode(temp.vault, 'c', { ...box, id: 'c', text: 'C' });
      await canvas.addEdge(temp.vault, 'c', { id: 'ab', fromNode: 'a', toNode: 'b' });
      await canvas.addEdge(temp.vault, 'c', { id: 'bc', fromNode: 'b', toNode: 'c' });
      await canvas.addEdge(temp.vault, 'c', { id: 'ca', fromNode: 'c', toNode: 'a' });

      const result = await canvas.deleteNode(temp.vault, 'c', 'b');

      const saved = await readFile('c.canvas');
      expect(result).toEqual({ success: true });
      expect(saved.nodes.map((node: { id: string }) => node.id)).toEqual(['a', 'c']);
      expect(saved.edges.map((edge: { id: string }) => edge.id)).toEqual(['ca']);
      expect((await canvas.deleteNode(temp.vault, 'c', 'b')).error).toMatch(/Node not found in canvas: b/);
    });
  });

  describe('getCanvasGraph and listCanvasFiles', () => {
    it('returns the nodes and edges of a canvas', async () => {
      await canvas.createCanvas(temp.vault, 'g.canvas');
      await canvas.addTextNode(temp.vault, 'g', { ...box, id: 'only', text: 'x' });

      const graph = await canvas.getCanvasGraph(temp.vault, 'g');

      expect(graph.data?.nodes).toHaveLength(1);
      expect(graph.data?.edges).toEqual([]);
      expect((await canvas.getCanvasGraph(temp.vault, 'missing')).success).toBe(false);
    });

    it('lists canvases with forward-slash paths, skipping hidden folders', async () => {
      await temp.write('one.canvas', '{}');
      await temp.write('boards/two.canvas', '{}');
      await temp.write('.trash/old.canvas', '{}');
      await temp.write('note.md', 'x');

      const result = await canvas.listCanvasFiles(temp.vault);

      expect(result).toEqual({ success: true, data: ['boards/two.canvas', 'one.canvas'] });
    });
  });

  describe('file format', () => {
    it('writes tab-indented JSON like Obsidian does', async () => {
      await canvas.createCanvas(temp.vault, 'f.canvas');
      await canvas.addTextNode(temp.vault, 'f', { ...box, id: 'n', text: 'x' });

      const raw = await temp.read('f.canvas');

      expect(raw).toContain('\n\t"nodes": [\n\t\t{\n\t\t\t"id": "n"');
      // Optional properties that were not set are left out, not written as null.
      expect(raw).not.toContain('color');
    });

    it('does not follow a symlink out of the vault', async () => {
      const outside = path.join(temp.base, 'outside');
      await fs.mkdir(outside);
      await fs.writeFile(path.join(outside, 'x.canvas'), '{"nodes":[],"edges":[]}');
      await fs.symlink(outside, path.join(temp.vault, 'link'), 'dir');

      const read = await canvas.readCanvas(temp.vault, 'link/x.canvas');
      const write = await canvas.addTextNode(temp.vault, 'link/x.canvas', { ...box, text: 'injected' });

      expect(read.error).toMatch(/outside the vault through a symbolic link/);
      expect(write.success).toBe(false);
      expect(await fs.readFile(path.join(outside, 'x.canvas'), 'utf-8')).toBe('{"nodes":[],"edges":[]}');
    });
  });
});
