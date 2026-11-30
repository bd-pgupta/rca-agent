import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { inspectEvidenceBundle } from '../scripts/validate-evidence.mjs';

async function readFixture(name) {
  return JSON.parse(await readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
}

test('complete evidence bundle is valid and ready for human review', async () => {
  const bundle = await readFixture('complete.json');
  assert.deepEqual(inspectEvidenceBundle(bundle), {
    valid: true,
    readyForReview: true,
    errors: [],
    blockers: [],
  });
});

test('ambiguous PR evidence is valid but blocked', async () => {
  const bundle = await readFixture('blocked-ambiguous.json');
  const result = inspectEvidenceBundle(bundle);

  assert.equal(result.valid, true);
  assert.equal(result.readyForReview, false);
  assert.ok(result.blockers.includes('Pull request resolution is ambiguous'));
  assert.ok(result.blockers.includes('No primary pull request has been confirmed'));
});

test('coordinated merged PRs in separate repositories can be reviewed together', async () => {
  const bundle = await readFixture('complete.json');
  const relatedPullRequest = {
    repository: 'example/composition',
    url: 'https://github.com/example/composition/pull/43',
    title: 'POLUIG-1001: supporting fix',
    number: 43,
    merged: true,
    mergeCommitSha: 'abcdef0123456789abcdef0123456789abcdef01',
  };
  bundle.pullRequest.candidates.push(relatedPullRequest);
  bundle.pullRequest.related.push({
    pullRequest: relatedPullRequest,
    relationshipEvidenceUrl: 'https://github.com/example/polaris/pull/42',
    relationshipNote: 'The primary PR explicitly requires this coordinated change.',
  });
  bundle.codeEvidence.targets.push({
    repository: relatedPullRequest.repository,
    targetSha: relatedPullRequest.mergeCommitSha,
    changedFiles: ['src/supporting-example.ts'],
    diffSummary: 'Synthetic supporting change.',
    checks: [],
  });

  const result = inspectEvidenceBundle(bundle);
  assert.equal(result.valid, true);
  assert.equal(result.readyForReview, true);
  assert.deepEqual(result.blockers, []);
});

test('does not accept code evidence from a different commit than the merged PR', async () => {
  const bundle = await readFixture('complete.json');
  bundle.codeEvidence.targets[0].targetSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

  const result = inspectEvidenceBundle(bundle);
  assert.equal(result.valid, true);
  assert.equal(result.readyForReview, false);
  assert.ok(result.blockers.includes(
    'Code evidence is not pinned to example/polaris@0123456789abcdef0123456789abcdef01234567',
  ));
});

test('does not accept a target SHA that differs from the requested SHA', async () => {
  const bundle = await readFixture('complete.json');
  bundle.request.requestedTargetSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

  const result = inspectEvidenceBundle(bundle);
  assert.equal(result.valid, true);
  assert.equal(result.readyForReview, false);
  assert.ok(result.blockers.includes('Collected code evidence does not match the requested target SHA'));
});

test('requires a full commit SHA for version-pinned code evidence', async () => {
  const bundle = await readFixture('complete.json');
  bundle.pullRequest.selected.mergeCommitSha = bundle.pullRequest.selected.mergeCommitSha.slice(0, 7);

  const result = inspectEvidenceBundle(bundle);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes('must match pattern')));
});

test('rejects a ticket key mismatch', async () => {
  const bundle = await readFixture('complete.json');
  bundle.ticket.key = 'POLUIG-9999';

  const result = inspectEvidenceBundle(bundle);
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes('request.jiraKey must match ticket.key'));
});
