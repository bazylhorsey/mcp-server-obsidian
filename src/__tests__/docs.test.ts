import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The documents link to each other with relative paths, and the same files
 * are read on GitHub and, through the README, on the npm package page. A moved
 * or renamed file breaks those links without any other check noticing.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Every Markdown file that ships in the package or is linked from the README. */
const documents = [
  'README.md',
  'CHANGELOG.md',
  'SECURITY.md',
  ...readdirSync(path.join(root, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/${name}`),
];

/** Relative link targets of a Markdown file, without code blocks and code spans. */
function relativeTargets(markdown: string): string[] {
  const prose = markdown.replace(/^```[\s\S]*?^```/gm, '').replace(/`[^`\n]*`/g, '');
  const targets = [
    ...[...prose.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((match) => match[1]),
    ...[...prose.matchAll(/^\[[^\]]+\]:\s*(\S+)/gm)].map((match) => match[1]),
  ];
  return targets
    .filter((target) => !/^([a-z][a-z0-9+.-]*:|#)/i.test(target))
    .map((target) => decodeURI(target.split('#')[0]))
    .filter((target) => target !== '');
}

describe('Documentation', () => {
  // npm shows the README found in the root of the package and ignores any other.
  it('has the README in the root of the package', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf-8'));
    const readme = readFileSync(path.join(root, 'README.md'), 'utf-8');

    expect(readme.startsWith(`# ${pkg.name}\n`)).toBe(true);
    expect(existsSync(path.join(root, 'docs', 'README.md'))).toBe(false);
  });

  it.each(documents)('%s only links to files that exist', (document) => {
    const directory = path.dirname(path.join(root, document));
    const markdown = readFileSync(path.join(root, document), 'utf-8');

    const missing = relativeTargets(markdown).filter(
      (target) => !existsSync(path.resolve(directory, target)),
    );

    expect(missing).toEqual([]);
  });
});
