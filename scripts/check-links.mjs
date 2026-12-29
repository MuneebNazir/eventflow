#!/usr/bin/env node
// Checks every relative link and image in Markdown files: the target path
// must exist, and a #fragment must match a heading of the target Markdown
// file (GitHub's anchor rules). External links (http:, https:, mailto:) are
// listed but not fetched. Exits 1 if any relative link is broken.
//
// Usage: node scripts/check-links.mjs [README.md docs/loom-script.md ...]
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const files = process.argv.slice(2);
if (files.length === 0) files.push('README.md');

/** Markdown without fenced code blocks and inline code spans. */
function stripCode(markdown) {
  return markdown
    .replace(/^(```|~~~)[\s\S]*?^\1\s*$/gm, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, (span) => ' '.repeat(span.length));
}

/** GitHub heading anchors of a Markdown file. */
function anchorsOf(file) {
  const anchors = new Set();
  const counts = new Map();
  for (const match of stripCode(readFileSync(file, 'utf8')).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = match[1]
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    anchors.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return anchors;
}

let broken = 0;
let checked = 0;
for (const file of files) {
  const text = stripCode(readFileSync(file, 'utf8'));
  const dir = path.dirname(file);
  const targets = [
    ...[...text.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)].map((m) => m[1]),
    ...[...text.matchAll(/^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s+"[^"]*")?\s*$/gm)].map((m) => m[1]),
    ...[...text.matchAll(/<img[^>]+src="([^"]+)"/g)].map((m) => m[1]),
  ];
  for (const target of targets) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
      console.log(`skip  ${file}: ${target} (external)`);
      continue;
    }
    checked += 1;
    const [rawPath, fragment] = target.split('#');
    const targetPath = rawPath === '' ? file : path.join(dir, decodeURIComponent(rawPath));
    let problem = null;
    if (!existsSync(targetPath)) {
      problem = 'path does not exist';
    } else if (fragment && targetPath.endsWith('.md') && statSync(targetPath).isFile()) {
      if (!anchorsOf(targetPath).has(fragment)) problem = `no heading #${fragment}`;
    } else if (fragment && /^L\d+(-L\d+)?$/.test(fragment)) {
      const lines = readFileSync(targetPath, 'utf8').split('\n').length;
      const last = Number(fragment.split('-').at(-1).slice(1));
      if (last > lines) problem = `file has ${lines} lines`;
    }
    if (problem) {
      broken += 1;
      console.log(`FAIL  ${file}: ${target} (${problem})`);
    } else {
      console.log(`ok    ${file}: ${target}`);
    }
  }
}
console.log(`${checked - broken}/${checked} relative links ok`);
process.exit(broken === 0 ? 0 : 1);
