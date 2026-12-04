import assert from 'node:assert/strict';
import { test } from 'node:test';

import { WIKI_REPO_SOURCE } from '@orbit/shared';

import { WIKI_DOCS_FOLLOW_TEXT_FILE } from './wiki-docs-follow-job';

/**
 * What of the follow job needs no database; the job itself is held by wiki-docs-follow-job.pg.spec.ts.
 *
 * A merge's sections are handed the files its commits changed (`docs.follow.material`), and the job hands over
 * only a file it takes for text. Its list of text files and the index's table of languages (`repoOps.source`)
 * are two lists: a language in the second and not in the first is indexed, cited and checked like the others,
 * and a merge that changes a file of it reaches no section that did not already name that file.
 */
test('a file a merge changed is text the follow job hands a section, in every language the index reads', () => {
  const extensions = WIKI_REPO_SOURCE.languages.flatMap((language) => language.extensions);
  assert.ok(extensions.includes('.scala'), 'the table reads Scala');
  for (const extension of extensions) {
    assert.ok(WIKI_DOCS_FOLLOW_TEXT_FILE.test(`analytics/src/main/Pipeline${extension}`), `a ${extension} file`);
  }
  // A language's test is text as well: the follow job cuts what a merge changed, source or not.
  assert.ok(WIKI_DOCS_FOLLOW_TEXT_FILE.test('analytics/src/test/scala/PipelineSpec.scala'));
  // And what a cut cannot read stays out: a picture, a build's archive, a file of no kind.
  for (const file of ['docs/shot.png', 'billing/target/billing.jar', 'bin/tool']) {
    assert.equal(WIKI_DOCS_FOLLOW_TEXT_FILE.test(file), false, file);
  }
});
