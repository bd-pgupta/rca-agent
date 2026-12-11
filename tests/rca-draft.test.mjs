import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { evaluateRcaDraft } from '../scripts/evaluate-rca.mjs';
import { renderRcaMarkdown } from '../scripts/render-rca.mjs';
import { renderSprintReport } from '../scripts/render-sprint-report.mjs';

async function readCompleteDraft() {
  return JSON.parse(await readFile(new URL('../fixtures/rca-draft.complete.json', import.meta.url), 'utf8'));
}

test('complete draft scores the full rubric and remains approval-gated in the POC', async () => {
  const result = evaluateRcaDraft(await readCompleteDraft());

  assert.equal(result.valid, true);
  assert.equal(result.qualityScore, 100);
  assert.equal(result.disposition, 'phase2_eligible');
  assert.equal(result.pocAction, 'await_explicit_human_approval');
  assert.equal(result.lifecycleState, 'Technical');
  assert.equal(result.reviewState, 'Draft');
  assert.deepEqual(result.mandatoryBlockers, []);
});

test('score thresholds distinguish Phase 2 eligibility, review, and blocked drafts', async () => {
  const draft = await readCompleteDraft();
  draft.rootCause.confidence = 'Probable';
  assert.equal(evaluateRcaDraft(draft).qualityScore, 90);
  assert.equal(evaluateRcaDraft(draft).disposition, 'phase2_eligible');

  draft.requirement.evidenceRefs = [];
  assert.equal(evaluateRcaDraft(draft).qualityScore, 75);
  assert.equal(evaluateRcaDraft(draft).disposition, 'draft_review');

  draft.impact.evidenceRefs = [];
  assert.equal(evaluateRcaDraft(draft).qualityScore, 65);
  assert.equal(evaluateRcaDraft(draft).disposition, 'blocked');
});

test('mandatory ticket and evidence blockers override a high score', async () => {
  const draft = await readCompleteDraft();
  draft.ticket.priority = 'P1';
  draft.ticket.customerVisible = true;
  draft.ticket.sensitiveAreas = ['PII'];
  const result = evaluateRcaDraft(draft);

  assert.equal(result.qualityScore, 100);
  assert.equal(result.disposition, 'blocked');
  assert.equal(result.pocAction, 'do_not_post');
  assert.ok(result.mandatoryBlockers.some((blocker) => blocker.includes('P0/P1')));
  assert.ok(result.mandatoryBlockers.some((blocker) => blocker.includes('Customer-visible')));
  assert.ok(result.mandatoryBlockers.some((blocker) => blocker.includes('Security-sensitive')));
});

test('ambiguous and mismatched PR-to-Bug mappings block draft approval', async () => {
  const draft = await readCompleteDraft();
  draft.ticket.prMapping.status = 'ambiguous';
  draft.ticket.prMapping.jiraBugKeys = ['POLUIG-9001', 'POLUIG-9002'];
  const result = evaluateRcaDraft(draft);

  assert.equal(result.disposition, 'blocked');
  assert.ok(result.mandatoryBlockers.some((blocker) => blocker.includes('ambiguous')));
  assert.ok(result.mandatoryBlockers.some((blocker) => blocker.includes('multiple Bugs')));

  draft.ticket.prMapping.status = 'unambiguous';
  draft.ticket.prMapping.jiraBugKeys = ['POLUIG-9002'];
  assert.ok(evaluateRcaDraft(draft).mandatoryBlockers.some((blocker) => blocker.includes('does not match')));

  draft.ticket.prMapping.jiraBugKeys = ['POLUIG-9001', 'POLUIG-9002'];
  draft.ticket.prMapping.reviewerConfirmed = true;
  assert.equal(evaluateRcaDraft(draft).mandatoryBlockers.length, 0);
});

test('unknown priority, severity, or customer visibility blocks Phase 2 eligibility', async () => {
  const draft = await readCompleteDraft();
  draft.ticket.priority = null;
  draft.ticket.severity = null;
  draft.ticket.customerVisible = null;
  const result = evaluateRcaDraft(draft);

  assert.equal(result.disposition, 'blocked');
  assert.ok(result.mandatoryBlockers.some((blocker) => blocker.includes('priority is unavailable')));
  assert.ok(result.mandatoryBlockers.some((blocker) => blocker.includes('severity is unavailable')));
  assert.ok(result.mandatoryBlockers.some((blocker) => blocker.includes('visibility is unknown')));
});

test('sensitive strings and missing NanoClaw workspace/index identifiers block review', async () => {
  const draft = await readCompleteDraft();
  draft.rootCause.description = 'Observed for customer@example.com';
  assert.ok(evaluateRcaDraft(draft).mandatoryBlockers.some((blocker) => blocker.includes('PII or secrets')));

  draft.rootCause.description = 'Absent optional input was treated as a replacement value.';
  draft.metadata.runtime = 'nanoclaw';
  draft.metadata.workspaceId = null;
  assert.ok(evaluateRcaDraft(draft).mandatoryBlockers.some((blocker) => blocker.includes('workspace_id')));
});

test('rejects abbreviated commit identifiers instead of treating them as exact evidence', async () => {
  const draft = await readCompleteDraft();
  draft.metadata.targetCommitSha = 'abcdef0';
  draft.metadata.prLinks[0].mergeCommitSha = 'abcdef0';

  const result = evaluateRcaDraft(draft);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes('must match pattern')));
});

test('inconclusive root cause, existing approved RCA, and out-of-scope ownership block posting', async () => {
  const draft = await readCompleteDraft();
  draft.rootCause.confidence = 'Inconclusive';
  draft.ticket.existingApprovedRca = true;
  draft.ticket.ownership.status = 'out_of_scope';
  const result = evaluateRcaDraft(draft);

  assert.equal(result.disposition, 'blocked');
  assert.ok(result.mandatoryBlockers.some((blocker) => blocker.includes('inconclusive')));
  assert.ok(result.mandatoryBlockers.some((blocker) => blocker.includes('approved RCA')));
  assert.ok(result.mandatoryBlockers.some((blocker) => blocker.includes('owner ticket')));
});

test('requires every investigation question and evidence for observed or estimated findings', async () => {
  const draft = await readCompleteDraft();
  delete draft.causalAnalysis.investigation.misunderstoodRequirement;
  assert.equal(evaluateRcaDraft(draft).valid, false);

  draft.causalAnalysis.investigation.misunderstoodRequirement = {
    status: 'Estimated', text: 'The requirement may have been misunderstood.', evidenceRefs: [],
  };
  assert.equal(evaluateRcaDraft(draft).valid, false);
  draft.causalAnalysis.investigation.misunderstoodRequirement.evidenceRefs = ['https://jira.example/browse/POLUIG-9001'];
  assert.equal(evaluateRcaDraft(draft).valid, true);
});

test('unknown gaps remain valid without being scored as discovered gaps', async () => {
  const draft = await readCompleteDraft();
  const unknown = { status: 'Unknown', text: null, evidenceRefs: [] };
  draft.causalAnalysis.contributingFactors = [unknown];
  draft.causalAnalysis.detectionGaps = [unknown];
  const result = evaluateRcaDraft(draft);

  assert.equal(result.valid, true);
  assert.equal(result.rubric.whatWeMissed, 0);
  assert.match(renderRcaMarkdown(draft), /Unknown: Not available in source/);
});

test('requires evidence for implemented prevention and a stated root cause', async () => {
  const draft = await readCompleteDraft();
  draft.followUp.prevention[0].evidenceRefs = [];
  assert.equal(evaluateRcaDraft(draft).valid, false);
  draft.followUp.prevention[0].status = 'Proposed';
  assert.equal(evaluateRcaDraft(draft).valid, true);

  draft.rootCause.evidenceRefs = [];
  assert.ok(evaluateRcaDraft(draft).mandatoryBlockers.some((blocker) => blocker.includes('stated root cause')));
});

test('requires complete, evidence-backed proposed regression scenarios in 1.2 drafts', async () => {
  const draft = await readCompleteDraft();
  delete draft.regressionTestSuggestions;
  assert.equal(evaluateRcaDraft(draft).valid, false);

  draft.regressionTestSuggestions = { status: 'Proposed', explanation: null, scenarios: [] };
  assert.equal(evaluateRcaDraft(draft).valid, false);
  draft.regressionTestSuggestions = (await readCompleteDraft()).regressionTestSuggestions;
  draft.regressionTestSuggestions.scenarios[0].evidenceRefs = [];
  assert.equal(evaluateRcaDraft(draft).valid, false);
  draft.regressionTestSuggestions.scenarios[0].evidenceRefs = ['https://jira.example/browse/POLUIG-9001'];
  draft.regressionTestSuggestions.scenarios[0].expectedResult = ' ';
  assert.equal(evaluateRcaDraft(draft).valid, false);
});

test('renders proposed regression scenarios without treating them as verification or a discovered gap', async () => {
  const draft = await readCompleteDraft();
  const unknown = { status: 'Unknown', text: null, evidenceRefs: [] };
  draft.causalAnalysis.contributingFactors = [unknown];
  draft.causalAnalysis.detectionGaps = [unknown];
  const result = evaluateRcaDraft(draft);
  const markdown = renderRcaMarkdown(draft);

  assert.equal(result.rubric.whatWeMissed, 0);
  assert.match(markdown, /\*\*Regression test suggestions:\*\*\n- Proposed: Preserve a zero value/);
  assert.match(markdown, /Preconditions: The existing value is zero/);
  assert.match(markdown, /Action: Update the component/);
  assert.match(markdown, /Expected result: The existing value remains zero\.\n    - Evidence: https:\/\/jira\.example/);
});

test('unknown or inapplicable regression suggestions require a reason and no scenarios', async () => {
  const draft = await readCompleteDraft();
  const scenario = draft.regressionTestSuggestions.scenarios[0];
  for (const status of ['Unknown', 'Not applicable']) {
    draft.regressionTestSuggestions = { status, explanation: 'Expected behavior is unavailable.', scenarios: [] };
    assert.equal(evaluateRcaDraft(draft).valid, true);
    assert.match(renderRcaMarkdown(draft), new RegExp(`${status}: Expected behavior is unavailable\\.`));
    draft.regressionTestSuggestions.explanation = ' ';
    assert.equal(evaluateRcaDraft(draft).valid, false);
    draft.regressionTestSuggestions.explanation = 'Expected behavior is unavailable.';
    draft.regressionTestSuggestions.scenarios = [scenario];
    assert.equal(evaluateRcaDraft(draft).valid, false);
  }
});

test('existing 1.1 drafts remain valid and show unavailable regression suggestions', async () => {
  const draft = await readCompleteDraft();
  draft.schemaVersion = '1.1';
  delete draft.regressionTestSuggestions;

  assert.equal(evaluateRcaDraft(draft).valid, true);
  assert.match(renderRcaMarkdown(draft), /\*\*Regression test suggestions:\*\*\nUnknown: Not available in source \(legacy draft\)/);
  assert.match(renderSprintReport({ sprint: 'test', items: [draft] }), /Bugs analyzed: 1/);
});

test('renders technical, causal and detection findings and prevention status with evidence', async () => {
  const draft = await readCompleteDraft();
  draft.followUp.prevention.push({
    status: 'Proposed', text: 'Review other optional inputs.', evidenceRefs: [],
  });
  const markdown = renderRcaMarkdown(draft);

  assert.match(markdown, /\*\*Technical cause:\*\* Observed/);
  assert.match(markdown, /\*\*Investigation:\*\*/);
  assert.match(markdown, /Misunderstood requirement: Unknown/);
  assert.match(markdown, /\*\*Contributing factors:\*\*/);
  assert.match(markdown, /\*\*Detection gaps:\*\*/);
  assert.match(markdown, /Implemented: Added an absent-input regression test\.\n  - Evidence: https:\/\/github\.com\/example\/polaris\/pull\/42/);
  assert.match(markdown, /Proposed: Review other optional inputs\./);
});

test('renderer keeps missing deployment/closure evidence explicit and excludes operator-only review data', async () => {
  const draft = await readCompleteDraft();
  const markdown = renderRcaMarkdown(draft);

  assert.match(markdown, /Not available in source/);
  assert.match(markdown, /RCA lifecycle:\*\* Technical/);
  assert.doesNotMatch(markdown, /Quality score|Mandatory blockers|not applied/);
  assert.doesNotMatch(markdown, /Miss Area: Testing Miss/);
});

test('renders verification references without implying unavailable references exist', async () => {
  const draft = await readCompleteDraft();
  draft.verification.evidenceRefs = ['https://jira.example/qa/1', 'https://jira.example/deployment/1'];
  let markdown = renderRcaMarkdown(draft);

  assert.match(markdown, /Verification references:\n  - https:\/\/jira\.example\/qa\/1\n  - https:\/\/jira\.example\/deployment\/1/);
  draft.verification.evidenceRefs = [];
  markdown = renderRcaMarkdown(draft);
  assert.match(markdown, /Verification references:\n  - Not available in source/);
  assert.match(markdown, /optional input regression: passed \(https:\/\/github\.com\/example\/polaris\/actions\/runs\/42\)/);
});

test('renders coordinated related PRs with their own repositories and merge commits', async () => {
  const draft = await readCompleteDraft();
  draft.metadata.prLinks.push({
    url: 'https://github.com/example/composition/pull/43',
    repository: 'example/composition',
    role: 'related',
    mergeCommitSha: '0123456789abcdef0123456789abcdef01234567',
  });
  assert.equal(evaluateRcaDraft(draft).valid, true);
  assert.match(renderRcaMarkdown(draft), /Related PRs:\n- example\/composition: https:\/\/github\.com\/example\/composition\/pull\/43 · Commit: 0123456789abcdef0123456789abcdef01234567/);

  draft.metadata.prLinks[1].mergeCommitSha = null;
  assert.match(renderRcaMarkdown(draft), /example\/composition: https:\/\/github\.com\/example\/composition\/pull\/43 · Commit: Not available in source/);
  assert.ok(evaluateRcaDraft(draft).mandatoryBlockers.some((blocker) => blocker.includes('associated PRs')));
});

test('sprint report is a draft with deterministic aggregates and no write operations', async () => {
  const draft = await readCompleteDraft();
  const markdown = renderSprintReport({ sprint: '2026-Sprint-04', items: [draft] }, '2026-02-01T00:00:00.000Z');

  assert.match(markdown, /Draft Sprint RCA Report/);
  assert.match(markdown, /Bugs analyzed: 1/);
  assert.match(markdown, /Code: 1/);
  assert.match(markdown, /POLUIG-9001/);
  assert.match(markdown, /Testing Miss/);
  assert.match(markdown, /Example component/);
  assert.match(markdown, /no Jira comments, fields, labels, tickets, or status transitions were applied/);
  assert.throws(() => renderSprintReport({ sprint: 'bad', items: [{}] }), /Invalid RCA drafts/);
});
