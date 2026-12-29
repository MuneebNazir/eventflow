#!/usr/bin/env node
// Parses and renders every ```mermaid block of a Markdown file with the real
// Mermaid library (the pinned `mermaid` dev dependency) in headless Chromium,
// the same way the Mermaid CLI does it. Writes one SVG per block and exits 1
// if any block fails to parse or render.
//
// Usage: node scripts/check-mermaid.mjs [--file README.md] [--out DIR]
//   --out  where to write block-<n>.svg (default: a new temp directory)
// Needs the Playwright browser once: pnpm exec playwright install chromium
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const { values: args } = parseArgs({
  options: {
    file: { type: 'string', default: 'README.md' },
    out: { type: 'string' },
  },
});

const markdown = await readFile(args.file, 'utf8');
const blocks = [...markdown.matchAll(/^```mermaid\n([\s\S]*?)^```$/gm)].map(
  (match) => ({
    code: match[1],
    line: markdown.slice(0, match.index).split('\n').length,
  }),
);
if (blocks.length === 0) {
  console.error(`no mermaid blocks in ${args.file}`);
  process.exit(1);
}

const outDir = args.out ?? (await mkdtemp(path.join(tmpdir(), 'mermaid-')));
await mkdir(outDir, { recursive: true });

const mermaidPath = require.resolve('mermaid/dist/mermaid.min.js');
const { version } = JSON.parse(
  await readFile(path.join(path.dirname(mermaidPath), '..', 'package.json'), 'utf8'),
);

const browser = await chromium.launch();
let failures = 0;
try {
  const page = await browser.newPage();
  await page.setContent('<!doctype html><html><body></body></html>');
  await page.addScriptTag({ path: mermaidPath });
  await page.evaluate(() =>
    window.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' }),
  );

  for (const [index, block] of blocks.entries()) {
    const n = index + 1;
    const result = await page.evaluate(
      async ({ code, id }) => {
        try {
          const parsed = await window.mermaid.parse(code);
          const { svg } = await window.mermaid.render(id, code);
          return { ok: true, type: parsed.diagramType, svg };
        } catch (error) {
          return { ok: false, error: String(error?.message ?? error) };
        }
      },
      { code: block.code, id: `block${n}` },
    );
    if (result.ok) {
      const file = path.join(outDir, `block-${n}.svg`);
      await writeFile(file, result.svg);
      console.log(
        `ok    block ${n} (${args.file}:${block.line}) ${result.type}, ${result.svg.length} bytes -> ${file}`,
      );
    } else {
      failures += 1;
      console.log(`FAIL  block ${n} (${args.file}:${block.line}): ${result.error}`);
    }
  }
} finally {
  await browser.close();
}

console.log(
  `${blocks.length - failures}/${blocks.length} mermaid blocks parsed and rendered (mermaid ${version})`,
);
process.exit(failures === 0 ? 0 : 1);
