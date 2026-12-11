import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import {
  SKILL_MAX_FILES,
  SKILL_MAX_FILE_BYTES,
  assertValidSkillRelPath,
  assertValidSkillSlug,
  computeSkillManifestSha256,
  lintSkillFrontmatter,
  parseSkillFrontmatter,
  prepareSkillFiles,
} from './skill-validation';

test('assertValidSkillSlug accepts valid lowercase hyphen slugs and rejects invalid ones', () => {
  assert.equal(assertValidSkillSlug('deploy-helper'), 'deploy-helper');
  assert.equal(assertValidSkillSlug('a'), 'a');
  assert.equal(assertValidSkillSlug('skill-2-v1'), 'skill-2-v1');
  assert.equal(assertValidSkillSlug('  trimmed-slug  '), 'trimmed-slug');

  for (const bad of ['', '   ', '-leading-hyphen', 'UpperCase', 'has_underscore', 'has space', 'a/b', 'a'.repeat(101)]) {
    assert.throws(() => assertValidSkillSlug(bad), BadRequestException, `expected rejection for slug ${JSON.stringify(bad)}`);
  }
});

test('assertValidSkillRelPath rejects traversal, absolute paths, backslashes, and control chars', () => {
  assert.equal(assertValidSkillRelPath('SKILL.md'), 'SKILL.md');
  assert.equal(assertValidSkillRelPath('scripts/run.sh'), 'scripts/run.sh');
  assert.equal(assertValidSkillRelPath('references/sub/guide.md'), 'references/sub/guide.md');

  for (const bad of [
    '',
    '/etc/passwd',
    '\\windows\\path',
    'C:/Windows/win.ini',
    '../escape.md',
    'scripts/../../escape.sh',
    './SKILL.md',
    'scripts/./run.sh',
    'scripts//run.sh',
    'scripts/',
    'scripts\\run.sh',
    'bad\x00file.md',
    'bad\nfile.md',
    'a'.repeat(513),
  ]) {
    assert.throws(() => assertValidSkillRelPath(bad), BadRequestException, `expected rejection for path ${JSON.stringify(bad)}`);
  }
});

test('parseSkillFrontmatter parses YAML frontmatter scalars, lists, nested maps, and block scalars', () => {
  const md = [
    '---',
    'name: Release Helper',
    'description: >-',
    '  Cuts a signed release',
    '  across all Orbit clients.',
    'allowed-tools:',
    '  - Bash',
    '  - Read',
    'context: fork',
    'metadata:',
    '  version: 2',
    '  stable: true',
    'tags: ["ops", "release"]',
    '---',
    '# Release Helper',
    'Follow the steps.',
  ].join('\n');

  const parsed = parseSkillFrontmatter(md);
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.parseError, undefined);
  assert.equal(parsed.frontmatter.name, 'Release Helper');
  assert.equal(parsed.frontmatter.description, 'Cuts a signed release across all Orbit clients.');
  assert.deepEqual(parsed.frontmatter['allowed-tools'], ['Bash', 'Read']);
  assert.equal(parsed.frontmatter.context, 'fork');
  assert.deepEqual(parsed.frontmatter.metadata, { version: 2, stable: true });
  assert.deepEqual(parsed.frontmatter.tags, ['ops', 'release']);
  assert.match(parsed.body, /# Release Helper/);

  const warnings = lintSkillFrontmatter(parsed);
  const codes = warnings.map((w) => `${w.code}:${w.key ?? ''}`);
  assert.deepEqual(codes, ['CLAUDE_ONLY_KEY:allowed-tools', 'CLAUDE_ONLY_KEY:context']);
});

test('lintSkillFrontmatter warns on missing frontmatter, missing keys, and unclosed delimiter', () => {
  const noFm = parseSkillFrontmatter('# Plain skill without frontmatter\nJust instructions.');
  assert.equal(noFm.hasFrontmatter, false);
  const noFmWarnings = lintSkillFrontmatter(noFm);
  assert.deepEqual(noFmWarnings.map((w) => w.code), ['MISSING_FRONTMATTER']);

  const unclosed = parseSkillFrontmatter('---\nname: Broken\n# no closing fence');
  assert.ok(unclosed.parseError);
  const unclosedWarnings = lintSkillFrontmatter(unclosed);
  assert.deepEqual(unclosedWarnings.map((w) => w.code), ['INVALID_FRONTMATTER']);

  const emptyKeys = parseSkillFrontmatter('---\nagent: custom\n---\nBody');
  const emptyWarnings = lintSkillFrontmatter(emptyKeys);
  assert.deepEqual(
    emptyWarnings.map((w) => `${w.code}:${w.key ?? ''}`),
    ['MISSING_NAME:name', 'MISSING_DESCRIPTION:description', 'CLAUDE_ONLY_KEY:agent'],
  );
});

test('prepareSkillFiles validates SKILL.md presence, duplicates, caps, and base64 decoding', () => {
  assert.throws(() => prepareSkillFiles([]), BadRequestException);
  assert.throws(
    () => prepareSkillFiles([{ relPath: 'README.md', content: 'hello' }]),
    /SKILL\.md/,
  );
  assert.throws(
    () => prepareSkillFiles([
      { relPath: 'SKILL.md', content: '---\nname: A\ndescription: B\n---\nHi' },
      { relPath: 'skill.md', content: 'collision' },
    ]),
    /Case-colliding/,
  );
  assert.throws(
    () => prepareSkillFiles([
      { relPath: 'SKILL.md', content: 'hi', contentBase64: 'aGk=' },
    ]),
    /exactly one/,
  );
  assert.throws(
    () => prepareSkillFiles([
      { relPath: 'SKILL.md', content: 'hi' },
      { relPath: 'bin/data.bin', contentBase64: '!!!not-base64!!!' },
    ]),
    /invalid base64/,
  );

  // Exceeds file count cap.
  const tooMany = [
    { relPath: 'SKILL.md', content: '# Skill' },
    ...Array.from({ length: SKILL_MAX_FILES }, (_, i) => ({ relPath: `refs/f${i}.txt`, content: 'x' })),
  ];
  assert.throws(() => prepareSkillFiles(tooMany), /maximum file count/);

  // Exceeds single-file size cap.
  assert.throws(
    () => prepareSkillFiles([
      { relPath: 'SKILL.md', content: '# Skill' },
      { relPath: 'refs/big.txt', content: 'a'.repeat(SKILL_MAX_FILE_BYTES + 1) },
    ]),
    /maximum single-file size/,
  );

  // Happy path with text + binary + executable.
  const prepared = prepareSkillFiles([
    { relPath: 'scripts/check.sh', content: '#!/bin/sh\necho ok\n', executable: true },
    { relPath: 'SKILL.md', content: '---\nname: Checker\ndescription: Runs checks\n---\nUse scripts/check.sh' },
    { relPath: 'resources/pixel.bin', contentBase64: Buffer.from([0, 1, 2, 3]).toString('base64') },
  ]);
  assert.equal(prepared.fileCount, 3);
  assert.deepEqual(prepared.files.map((f) => f.relPath), ['SKILL.md', 'resources/pixel.bin', 'scripts/check.sh']);
  assert.equal(prepared.derivedName, 'Checker');
  assert.equal(prepared.derivedDescription, 'Runs checks');
  assert.deepEqual(prepared.compatWarnings, []);
  assert.equal(prepared.files[2].executable, true);
  assert.equal(prepared.files[1].bytes.length, 4);
});

test('computeSkillManifestSha256 is deterministic regardless of input ordering', () => {
  const a = { relPath: 'SKILL.md', sha256: 'a'.repeat(64), sizeBytes: 12, executable: false };
  const b = { relPath: 'scripts/run.sh', sha256: 'b'.repeat(64), sizeBytes: 24, executable: true };
  assert.equal(computeSkillManifestSha256([a, b]), computeSkillManifestSha256([b, a]));
  assert.notEqual(
    computeSkillManifestSha256([a, b]),
    computeSkillManifestSha256([a, { ...b, executable: false }]),
  );
});
