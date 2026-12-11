import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { renderInvestigationMarkdown, validateInvestigation } from '../scripts/investigation.mjs';

async function readDraft() {
  return JSON.parse(await readFile(new URL('../fixtures/investigation-draft.json', import.meta.url), 'utf8'));
}

test('investigates an in-progress bug without a merged PR or existing triage', async () => {
  const draft = await readDraft();
  assert.deepEqual(validateInvestigation(draft), {
    valid: true, errors: [], disposition: 'investigation_only', pocAction: 'do_not_post', warnings: [],
  });
  const markdown = renderInvestigationMarkdown(draft);
  assert.match(markdown, /Investigation draft only — not a confirmed RCA, not for posting/);
  assert.match(markdown, /Existing triage:\*\* Unknown: Not available in source/);
  assert.match(markdown, /Version-pinned code evidence:\*\*\nNot available in source/);
  assert.match(markdown, /Possible causes — hypotheses only/);
  assert.match(markdown, /Possible contributing factors — hypotheses only/);
  assert.match(markdown, /Prevention recommendations — proposals only/);
  assert.match(markdown, /Proposed: Preserve the existing value/);
});

test('does not accept an evidence-free assertion or a confirmed cause as a hypothesis', async () => {
  const draft = await readDraft();
  draft.symptom.evidenceRefs = [];
  assert.equal(validateInvestigation(draft).valid, false);
  draft.symptom.evidenceRefs = ['https://jira.example/browse/POLUIG-9002'];
  draft.hypotheses[0] = { status: 'Observed', text: 'Confirmed cause.', evidenceRefs: ['https://jira.example'] };
  assert.equal(validateInvestigation(draft).valid, false);
  draft.hypotheses[0] = { status: 'Estimated', text: 'Possible cause.', evidenceRefs: [] };
  assert.equal(validateInvestigation(draft).valid, false);
  draft.hypotheses[0] = { status: 'Unknown', text: null, evidenceRefs: [] };
  draft.contributingFactors[0] = { status: 'Observed', text: 'Confirmed factor.', evidenceRefs: ['https://jira.example'] };
  assert.equal(validateInvestigation(draft).valid, false);
  draft.contributingFactors[0] = { status: 'Unknown', text: null, evidenceRefs: [] };
  draft.preventionRecommendations[0] = { status: 'Estimated', text: 'Proposed action.', evidenceRefs: [] };
  assert.equal(validateInvestigation(draft).valid, false);
});

test('requires a full commit and evidence for a code finding', async () => {
  const draft = await readDraft();
  draft.codeEvidence = [{
    repository: 'example/project',
    commitSha: 'abc1234',
    finding: { status: 'Observed', text: 'The condition is absent.', evidenceRefs: ['https://github.com/example/project'] },
  }];
  assert.equal(validateInvestigation(draft).valid, false);
  draft.codeEvidence[0].commitSha = 'a'.repeat(41);
  assert.equal(validateInvestigation(draft).valid, false);
  draft.codeEvidence[0].commitSha = '0123456789abcdef0123456789abcdef01234567';
  assert.equal(validateInvestigation(draft).valid, true);
  assert.match(renderInvestigationMarkdown(draft), /example\/project @ 0123456789abcdef0123456789abcdef01234567/);
  draft.codeEvidence[0].commitSha = 'a'.repeat(64);
  assert.equal(validateInvestigation(draft).valid, true);
});

test('requires explicit uncertainty when no regression scenario is available', async () => {
  const draft = await readDraft();
  draft.regressionTestSuggestions = { status: 'Unknown', explanation: null, scenarios: [] };
  assert.equal(validateInvestigation(draft).valid, false);
  draft.regressionTestSuggestions.explanation = 'Expected behavior is unavailable.';
  assert.equal(validateInvestigation(draft).valid, true);
  assert.match(renderInvestigationMarkdown(draft), /Unknown: Expected behavior is unavailable/);
});

test('a later merged fix cannot turn an investigation into an approved RCA', async () => {
  const draft = await readDraft();
  draft.fix = { status: 'Observed', text: 'A fix was merged.', evidenceRefs: ['https://github.com/example/project/pull/1'] };
  assert.equal(validateInvestigation(draft).disposition, 'investigation_only');
  assert.equal(validateInvestigation(draft).pocAction, 'do_not_post');
  assert.match(renderInvestigationMarkdown(draft), /not a confirmed RCA, not for posting/);
});

test('flags possible sensitive data for removal rather than treating it as safe', async () => {
  const draft = await readDraft();
  draft.symptom.text = 'Reported by customer@example.com.';
  assert.ok(validateInvestigation(draft).warnings.some((warning) => warning.includes('PII or secrets')));
  const directory = await mkdtemp(join(tmpdir(), 'rca-investigation-'));
  const path = join(directory, 'draft.json');
  try {
    await writeFile(path, JSON.stringify(draft));
    const result = spawnSync(process.execPath, ['scripts/investigation.mjs', 'render', path], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Possible PII or secrets require removal/);
    assert.doesNotMatch(result.stdout, /customer@example\.com/);
  } finally {
    await unlink(path);
    await rmdir(directory);
  }
});
