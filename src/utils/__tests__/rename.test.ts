import { planMove, rewriteLinks } from '../rename.js';
import type { NoteRef } from '../rename.js';

const ref = (path: string, title = path.split('/').pop()!.replace(/\.md$/, '')): NoteRef => ({ path, title });

describe('rewriteLinks', () => {
  const vault = [ref('Home.md'), ref('Projects/Plan.md'), ref('Projects/Alpha Notes.md'), ref('Archive/Old.md')];

  it('renames wikilinks and embeds, keeping headings, block references and aliases', () => {
    const plan = planMove(vault, 'Projects/Plan.md', 'Projects/Roadmap.md');
    const raw = 'See [[Plan]], [[Plan#Goals|the goals]], [[Plan#^block]] and ![[Plan]].\n';

    expect(rewriteLinks(plan, raw, 'Home.md')).toEqual({
      text: 'See [[Roadmap]], [[Roadmap#Goals|the goals]], [[Roadmap#^block]] and ![[Roadmap]].\n',
      count: 4,
    });
  });

  it('leaves links alone when the note keeps its name and only changes folder', () => {
    const plan = planMove(vault, 'Projects/Plan.md', 'Archive/Plan.md');
    const raw = 'See [[Plan]] and [[plan|lower case]].\n';

    expect(rewriteLinks(plan, raw, 'Home.md')).toEqual({ text: raw, count: 0 });
  });

  it('spells out the path when the name alone would reach another note', () => {
    const plan = planMove([...vault, ref('Plan.md')], 'Projects/Plan.md', 'Archive/Plan.md');
    // Before the move, [[Projects/Plan]] is unambiguous; after it, so is the
    // full new path, while [[Plan]] would mean the note at the root.
    const raw = 'See [[Projects/Plan]].\n';

    expect(rewriteLinks(plan, raw, 'Home.md').text).toBe('See [[Archive/Plan]].\n');
  });

  it('fixes a link whose name would start meaning the moved note', () => {
    // [[Notes]] from Home.md means Archive/Notes.md; once Projects/Plan.md
    // becomes Notes.md next to Home.md, the name alone would mean that one.
    const plan = planMove([...vault, ref('Archive/Notes.md')], 'Projects/Plan.md', 'Notes.md');
    const raw = 'See [[Notes]].\n';

    expect(rewriteLinks(plan, raw, 'Home.md').text).toBe('See [[Archive/Notes]].\n');
  });

  it('rewrites Markdown links relative to the linking note and encodes them', () => {
    const plan = planMove(vault, 'Projects/Alpha Notes.md', 'Projects/Beta (draft).md');
    const raw = 'See [notes](Projects/Alpha%20Notes.md#Intro) and [same](<Projects/Alpha Notes.md>).\n';

    expect(rewriteLinks(plan, raw, 'Home.md')).toEqual({
      text: 'See [notes](Projects/Beta%20%28draft%29.md#Intro) and [same](<Projects/Beta (draft).md>).\n',
      count: 2,
    });
  });

  it('keeps the moved note\'s own relative links working', () => {
    const plan = planMove(vault, 'Projects/Plan.md', 'Archive/2024/Plan.md');
    // A link by name still works from anywhere; a relative path does not.
    const raw = 'Next: [alpha](Alpha%20Notes.md), [[Alpha Notes]] and [old](../Archive/Old.md).\n';

    expect(rewriteLinks(plan, raw, 'Projects/Plan.md')).toEqual({
      text: 'Next: [alpha](Alpha%20Notes.md), [[Alpha Notes]] and [old](../Old.md).\n',
      count: 1,
    });
  });

  it('never touches frontmatter, code or links to nothing', () => {
    const plan = planMove(vault, 'Projects/Plan.md', 'Projects/Roadmap.md');
    const raw = '---\nrelated: "[[Plan]]"\n---\n`[[Plan]]`\n\n```\n[[Plan]]\n```\n[[Missing]] [[Plan]]\n';

    expect(rewriteLinks(plan, raw, 'Home.md')).toEqual({
      text: '---\nrelated: "[[Plan]]"\n---\n`[[Plan]]`\n\n```\n[[Plan]]\n```\n[[Missing]] [[Roadmap]]\n',
      count: 1,
    });
  });

  it('keeps a .md extension when the link was written with one', () => {
    const plan = planMove(vault, 'Projects/Plan.md', 'Projects/Roadmap.md');

    expect(rewriteLinks(plan, '[[Plan.md]]', 'Home.md').text).toBe('[[Roadmap.md]]');
  });
});
