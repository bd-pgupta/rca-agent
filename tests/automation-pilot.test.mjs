import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { inspectAutomationCandidate } from '../scripts/automation-pilot.mjs';
import { createJiraReader, verifyAutomationCandidate } from '../scripts/verify-automation.mjs';

async function inputs() {
  const bundle = JSON.parse(await readFile(new URL('../fixtures/complete.json', import.meta.url), 'utf8'));
  const draft = JSON.parse(await readFile(new URL('../fixtures/rca-draft.complete.json', import.meta.url), 'utf8'));
  bundle.request.jiraKey = draft.metadata.jiraKey;
  bundle.ticket.key = draft.metadata.jiraKey;
  const sha = draft.metadata.targetCommitSha;
  bundle.pullRequest.selected.mergeCommitSha = sha;
  bundle.pullRequest.candidates[0].mergeCommitSha = sha;
  bundle.codeEvidence.targets[0].targetSha = sha;
  return { bundle, draft };
}

test('pilot checks consistent evidence and never authorizes posting', async () => {
  const { bundle, draft } = await inputs();
  const result = inspectAutomationCandidate(bundle, draft);
  assert.equal(result.candidateForReview, true);
  assert.equal(result.action, 'do_not_post');
  assert.match(result.limitations.join(' '), /not been independently verified/);
});

test('blocks mismatched bugs and mismatched merged fix commits', async () => {
  const { bundle, draft } = await inputs();
  bundle.ticket.key = 'POLUIG-9002';
  bundle.request.jiraKey = 'POLUIG-9002';
  assert.match(inspectAutomationCandidate(bundle, draft).blockers.join(' '), /different Jira bugs/);
  bundle.ticket.key = draft.metadata.jiraKey;
  bundle.request.jiraKey = draft.metadata.jiraKey;
  bundle.pullRequest.selected.mergeCommitSha = 'a'.repeat(40);
  bundle.pullRequest.candidates[0].mergeCommitSha = 'a'.repeat(40);
  bundle.codeEvidence.targets[0].targetSha = 'a'.repeat(40);
  assert.match(inspectAutomationCandidate(bundle, draft).blockers.join(' '), /different merged fix PRs/);
  bundle.pullRequest.selected.mergeCommitSha = draft.metadata.targetCommitSha;
  bundle.pullRequest.candidates[0].mergeCommitSha = draft.metadata.targetCommitSha;
  bundle.codeEvidence.targets[0].targetSha = draft.metadata.targetCommitSha;
  draft.fix.prLinks[0].mergeCommitSha = 'a'.repeat(40);
  assert.match(inspectAutomationCandidate(bundle, draft).blockers.join(' '), /different merged fix PRs/);
});

test('blocks unmerged fixes, high-risk tickets and non-confirmed causes', async () => {
  const { bundle, draft } = await inputs();
  bundle.pullRequest.selected.merged = false;
  assert.equal(inspectAutomationCandidate(bundle, draft).candidateForReview, false);
  bundle.pullRequest.selected.merged = true;
  draft.ticket.priority = 'P1';
  assert.equal(inspectAutomationCandidate(bundle, draft).candidateForReview, false);
  draft.ticket.priority = 'P3';
  draft.rootCause.confidence = 'Probable';
  assert.match(inspectAutomationCandidate(bundle, draft).blockers.join(' '), /Root cause is not confirmed/);
});

test('live verification blocks existing automated comments and unmerged or changed PRs', async () => {
  const { bundle, draft } = await inputs();
  const jira = {
    getIssue: async () => ({ key: draft.metadata.jiraKey, fields: { project: { key: 'POLUIG' }, issuetype: { name: 'Bug' } } }),
    getAllComments: async () => [],
  };
  const github = {
    getPullRequest: async () => ({
      merged_at: '2026-01-01T00:00:00Z',
      merge_commit_sha: draft.metadata.targetCommitSha,
      html_url: draft.metadata.prLinks[0].url,
    }),
  };
  assert.equal((await verifyAutomationCandidate(bundle, draft, { jira, github })).readyForReview, true);
  jira.getAllComments = async () => [{ body: { content: [{ content: [{ text: 'Automated RCA Analysis' }] }] } }];
  assert.match((await verifyAutomationCandidate(bundle, draft, { jira, github })).blockers.join(' '), /existing automated RCA/);
  jira.getAllComments = async () => [];
  github.getPullRequest = async () => ({ merged_at: null, merge_commit_sha: null });
  assert.match((await verifyAutomationCandidate(bundle, draft, { jira, github })).blockers.join(' '), /not merged/);
});

test('live verification rejects a different Jira issue and never queries PRs for a blocked draft', async () => {
  const { bundle, draft } = await inputs();
  const jira = {
    getIssue: async () => ({ key: 'POLUIG-9002', fields: { project: { key: 'POLUIG' }, issuetype: { name: 'Bug' } } }),
    getAllComments: async () => { throw new Error('unexpected comments lookup'); },
  };
  const github = { getPullRequest: async () => { throw new Error('unexpected PR lookup'); } };
  assert.match((await verifyAutomationCandidate(bundle, draft, { jira, github })).blockers.join(' '), /not the expected/);
  draft.ticket.priority = 'P1';
  jira.getIssue = async () => { throw new Error('unexpected Jira lookup'); };
  assert.equal((await verifyAutomationCandidate(bundle, draft, { jira, github })).action, 'do_not_post');
});

test('Jira comment lookup reads every page and fails on incomplete pagination', async () => {
  const starts = [];
  const reader = createJiraReader('synthetic', 'synthetic', async (url) => {
    const start = Number(new URL(url).searchParams.get('startAt'));
    starts.push(start);
    return { ok: true, json: async () => ({
      startAt: start, total: 2, comments: [{ body: start === 0 ? 'first' : 'Automated RCA Analysis' }],
    }) };
  });
  assert.equal((await reader.getAllComments('POLUIG-9001')).length, 2);
  assert.deepEqual(starts, [0, 1]);
  const broken = createJiraReader('synthetic', 'synthetic', async () => ({
    ok: true, json: async () => ({ startAt: 0, total: 2, comments: [] }),
  }));
  await assert.rejects(broken.getAllComments('POLUIG-9001'), /invalid comment page/);
});
