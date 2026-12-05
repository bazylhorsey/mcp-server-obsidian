import { KnowledgeGraphService } from '../KnowledgeGraph.js';
import { parseNote } from '../../utils/markdown.js';
import type { Note } from '../../types/index.js';

describe('KnowledgeGraphService', () => {
  let service: KnowledgeGraphService;
  let testNotes: Note[];

  beforeEach(() => {
    service = new KnowledgeGraphService();
    
    testNotes = [
      {
        path: 'note1.md',
        title: 'Note 1',
        content: 'Content with [[note2]] link',
        tags: ['tag1', 'tag2'],
        links: [
          { source: 'note1.md', target: 'note2', type: 'internal' }
        ]
      },
      {
        path: 'note2.md',
        title: 'Note 2',
        content: 'Content with [[note3]] link',
        tags: ['tag2', 'tag3'],
        links: [
          { source: 'note2.md', target: 'note3', type: 'internal' }
        ]
      },
      {
        path: 'note3.md',
        title: 'Note 3',
        content: 'No links',
        tags: ['tag3']
      },
      {
        path: 'orphan.md',
        title: 'Orphan',
        content: 'Isolated note',
        tags: []
      }
    ];

    service.updateNotes(testNotes);
  });

  describe('updateNotes', () => {
    it('should store notes', () => {
      const graph = service.buildGraph();
      expect(graph.nodes.length).toBeGreaterThan(0);
    });
  });

  describe('buildGraph', () => {
    it('should create nodes for all notes', () => {
      const graph = service.buildGraph();
      const noteNodes = graph.nodes.filter(n => n.type === 'note');
      expect(noteNodes).toHaveLength(4);
    });

    it('should create edges for links', () => {
      const graph = service.buildGraph();
      const linkEdges = graph.edges.filter(e => e.type === 'internal');
      expect(linkEdges.length).toBeGreaterThan(0);
    });

    it('should create tag nodes', () => {
      const graph = service.buildGraph();
      const tagNodes = graph.nodes.filter(n => n.type === 'tag');
      expect(tagNodes.length).toBeGreaterThan(0);
    });

    it('should create folder nodes', () => {
      const notesWithFolders: Note[] = [
        {
          path: 'folder1/note.md',
          title: 'Note in Folder',
          content: 'Content'
        }
      ];
      service.updateNotes(notesWithFolders);
      
      const graph = service.buildGraph();
      const folderNodes = graph.nodes.filter(n => n.type === 'folder');
      expect(folderNodes.length).toBeGreaterThan(0);
    });
  });

  describe('getRelatedNotes', () => {
    it('should find directly linked notes', () => {
      const related = service.getRelatedNotes('note1.md', 1);
      const paths = related.map(n => n.path);
      expect(paths).toContain('note2.md');
    });

    it('should find notes at depth 2', () => {
      const related = service.getRelatedNotes('note1.md', 2);
      const paths = related.map(n => n.path);
      expect(paths).toContain('note2.md');
      expect(paths).toContain('note3.md');
    });

    it('should not include the source note', () => {
      const related = service.getRelatedNotes('note1.md', 2);
      const paths = related.map(n => n.path);
      expect(paths).not.toContain('note1.md');
    });

    it('should return empty for non-existent note', () => {
      const related = service.getRelatedNotes('nonexistent.md', 2);
      expect(related).toHaveLength(0);
    });

    it('should respect max depth', () => {
      const depth1 = service.getRelatedNotes('note1.md', 1);
      const depth2 = service.getRelatedNotes('note1.md', 2);
      expect(depth2.length).toBeGreaterThanOrEqual(depth1.length);
    });
  });

  describe('findPath', () => {
    it('should find direct path', () => {
      const path = service.findPath('note1.md', 'note2.md');
      expect(path).not.toBeNull();
      expect(path).toContain('note1.md');
      expect(path).toContain('note2.md');
    });

    it('should find indirect path', () => {
      const path = service.findPath('note1.md', 'note3.md');
      expect(path).not.toBeNull();
      expect(path).toContain('note1.md');
      expect(path).toContain('note3.md');
    });

    it('should return null for unreachable notes', () => {
      const path = service.findPath('note1.md', 'orphan.md');
      expect(path).toBeNull();
    });

    it('should return single-item path for same note', () => {
      const path = service.findPath('note1.md', 'note1.md');
      expect(path).toEqual(['note1.md']);
    });
  });

  describe('analyzeGraph', () => {
    it('should count total nodes', () => {
      const analysis = service.analyzeGraph();
      expect(analysis.totalNodes).toBe(4);
    });

    it('should count edges', () => {
      const analysis = service.analyzeGraph();
      expect(analysis.totalEdges).toBeGreaterThan(0);
    });

    it('should identify orphan notes', () => {
      const analysis = service.analyzeGraph();
      expect(analysis.orphanNotes).toContain('orphan.md');
    });

    it('should find most connected nodes', () => {
      const analysis = service.analyzeGraph();
      expect(analysis.mostConnectedNodes).toBeDefined();
      expect(analysis.mostConnectedNodes.length).toBeGreaterThan(0);
    });
  });

  describe('getNotesByTag', () => {
    it('should find notes with specific tag', () => {
      const notes = service.getNotesByTag('tag2');
      expect(notes).toHaveLength(2);
    });

    it('should return empty for non-existent tag', () => {
      const notes = service.getNotesByTag('nonexistent');
      expect(notes).toHaveLength(0);
    });
  });

  describe('getNotesByFolder', () => {
    it('should find notes in folder', () => {
      const notesWithFolders: Note[] = [
        { path: 'folder1/note1.md', title: 'Note 1', content: 'Content' },
        { path: 'folder1/note2.md', title: 'Note 2', content: 'Content' },
        { path: 'folder2/note3.md', title: 'Note 3', content: 'Content' }
      ];
      service.updateNotes(notesWithFolders);
      
      const notes = service.getNotesByFolder('folder1');
      expect(notes).toHaveLength(2);
    });
  });

  describe('getAllTags', () => {
    it('should return all tags with counts', () => {
      const tags = service.getAllTags();
      expect(tags.length).toBeGreaterThan(0);
      expect(tags[0]).toHaveProperty('tag');
      expect(tags[0]).toHaveProperty('count');
    });

    it('should sort by count descending', () => {
      const tags = service.getAllTags();
      if (tags.length > 1) {
        expect(tags[0].count).toBeGreaterThanOrEqual(tags[1].count);
      }
    });
  });

  describe('suggestRelatedNotes', () => {
    it('should suggest notes with shared tags', () => {
      const suggestions = service.suggestRelatedNotes('note1.md', 5);
      expect(suggestions).toBeDefined();
      expect(Array.isArray(suggestions)).toBe(true);
    });

    it('should return limited results', () => {
      const suggestions = service.suggestRelatedNotes('note1.md', 2);
      expect(suggestions.length).toBeLessThanOrEqual(2);
    });

    it('should not suggest the note itself', () => {
      const suggestions = service.suggestRelatedNotes('note1.md', 5);
      expect(suggestions.map(s => s.path)).not.toContain('note1.md');
    });

    it('should return empty for non-existent note', () => {
      const suggestions = service.suggestRelatedNotes('nonexistent.md', 5);
      expect(suggestions).toHaveLength(0);
    });

    it('should have scores', () => {
      const suggestions = service.suggestRelatedNotes('note1.md', 5);
      if (suggestions.length > 0) {
        expect(suggestions[0]).toHaveProperty('score');
        expect(typeof suggestions[0].score).toBe('number');
      }
    });
  });

  describe('a vault with folders, as Obsidian links it', () => {
    beforeEach(() => {
      // Parsed from text and with no `backlinks` filled in: the graph must
      // work from the links alone.
      service.updateNotes([
        parseNote('Home.md', '# Home\n[[Plan]] [[Plan#Goals|goals]] [[Ideas]] ![[diagram.png]] [[Not Written Yet]]\n#index'),
        parseNote('Projects/Plan.md', '# The Plan\n[[Alpha Notes]]\n#project'),
        parseNote('Projects/Alpha/Alpha Notes.md', '# Alpha\n[[Home]]\n#project'),
        parseNote('Ideas.md', '# Ideas\none two three four five\n'),
        parseNote('Island/A.md', '[[B]]'),
        parseNote('Island/B.md', 'end'),
        parseNote('Lonely.md', 'nothing'),
      ]);
    });

    it('resolves links written by file name to the note in a folder', () => {
      const graph = service.buildGraph();
      const links = graph.edges.filter(edge => edge.type === 'internal').map(edge => `${edge.source} -> ${edge.target}`);

      expect(links).toContain('Home.md -> Projects/Plan.md');
      expect(links).toContain('Projects/Plan.md -> Projects/Alpha/Alpha Notes.md');
      expect(links).toContain('Projects/Alpha/Alpha Notes.md -> Home.md');
    });

    it('never leaves an edge without a node at both ends', () => {
      const graph = service.buildGraph();
      const ids = new Set(graph.nodes.map(node => node.id));

      for (const edge of graph.edges) {
        expect(ids.has(edge.source)).toBe(true);
        expect(ids.has(edge.target)).toBe(true);
      }
    });

    it('marks missing notes and attachments as such', () => {
      const graph = service.buildGraph();
      const byId = Object.fromEntries(graph.nodes.map(node => [node.id, node]));

      expect(byId['Not Written Yet.md']).toMatchObject({ type: 'unresolved', title: 'Not Written Yet' });
      expect(byId['diagram.png']).toMatchObject({ type: 'attachment', title: 'diagram.png' });
      expect(graph.edges).toContainEqual({ source: 'Home.md', target: 'diagram.png', type: 'embed', weight: 1 });
    });

    it('merges repeated links into one weighted edge', () => {
      const edge = service.buildGraph().edges.find(e => e.source === 'Home.md' && e.target === 'Projects/Plan.md');

      expect(edge?.weight).toBe(2);
    });

    it('counts words, not characters', () => {
      const ideas = service.buildGraph().nodes.find(node => node.id === 'Ideas.md');

      // "Ideas one two three four five"
      expect(ideas?.metadata?.wordCount).toBe(6);
    });

    it('finds related notes through backlinks it worked out itself', () => {
      const related = service.getRelatedNotes('Ideas.md', 1).map(n => n.path);

      expect(related).toEqual(['Home.md']);
    });

    it('reaches everything within the depth limit by the shortest route', () => {
      // Home -> Plan -> Alpha Notes, and Alpha Notes -> Home: Alpha Notes is
      // one step away through its backlink, so Plan's neighbours are too.
      const depth1 = service.getRelatedNotes('Home.md', 1).map(n => n.path).sort();
      const depth2 = service.getRelatedNotes('Home.md', 2).map(n => n.path).sort();

      expect(depth1).toEqual(['Ideas.md', 'Projects/Alpha/Alpha Notes.md', 'Projects/Plan.md']);
      expect(depth2).toEqual(depth1);
      expect(service.getRelatedNotes('Island/A.md', 5).map(n => n.path)).toEqual(['Island/B.md']);
    });

    it('accepts a note path without .md or in another letter case', () => {
      expect(service.getRelatedNotes('island/a', 1).map(n => n.path)).toEqual(['Island/B.md']);
      expect(service.suggestRelatedNotes('IDEAS').map(s => s.path)).toEqual(['Home.md', 'Lonely.md']);
      expect(service.findPath('HOME', 'Alpha Notes')).toEqual(['Home.md', 'Projects/Plan.md', 'Projects/Alpha/Alpha Notes.md']);
    });

    it('finds the shortest path along link direction', () => {
      expect(service.findPath('Home.md', 'Projects/Alpha/Alpha Notes.md')).toEqual([
        'Home.md',
        'Projects/Plan.md',
        'Projects/Alpha/Alpha Notes.md',
      ]);
      expect(service.findPath('Ideas.md', 'Home.md')).toBeNull();
      expect(service.findPath('Home.md', 'Missing.md')).toBeNull();
    });

    it('can walk links backwards as well', () => {
      expect(service.findPath('Ideas.md', 'Home.md', { followBacklinks: true })).toEqual(['Ideas.md', 'Home.md']);
      expect(service.findPath('Ideas.md', 'Island/B.md', { followBacklinks: true })).toBeNull();
    });

    it('counts connections in both directions and finds the real orphans', () => {
      const analysis = service.analyzeGraph();

      expect(analysis.orphanNotes).toEqual(['Lonely.md']);
      expect(analysis.mostConnectedNodes[0]).toEqual({ id: 'Home.md', connections: 3 });
      expect(analysis.totalNodes).toBe(7);
      // Home->Plan, Home->Ideas, Plan->Alpha, Alpha->Home, A->B
      expect(analysis.totalLinks).toBe(5);
    });

    it('groups connected notes into clusters, largest first', () => {
      const { clusters } = service.analyzeGraph();

      expect(clusters).toEqual([
        ['Home.md', 'Ideas.md', 'Projects/Alpha/Alpha Notes.md', 'Projects/Plan.md'],
        ['Island/A.md', 'Island/B.md'],
      ]);
    });

    it('does not suggest notes that are already linked', () => {
      const suggestions = service.suggestRelatedNotes('Projects/Plan.md', 10).map(s => s.path);

      expect(suggestions).not.toContain('Projects/Alpha/Alpha Notes.md');
      expect(suggestions).not.toContain('Projects/Plan.md');
    });

    it('ranks suggestions by shared tags', () => {
      service.updateNotes([
        parseNote('a.md', '#x #y'),
        parseNote('b.md', '#x #y'),
        parseNote('c.md', '#x'),
        parseNote('d.md', 'no tags'),
      ]);

      const suggestions = service.suggestRelatedNotes('a.md', 2);

      expect(suggestions.map(s => s.path)).toEqual(['b.md', 'c.md']);
      expect(suggestions[0].score).toBeGreaterThan(suggestions[1].score);
    });

    it('does not fail on a note whose title is not text', () => {
      service.updateNotes([
        { path: 'n.md', title: 2024 as unknown as string, content: 'x' },
        { path: 'm.md', title: 'Another', content: 'y' },
      ]);

      expect(() => service.suggestRelatedNotes('n.md')).not.toThrow();
    });
  });

});
