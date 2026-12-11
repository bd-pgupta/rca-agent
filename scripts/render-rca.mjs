import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { evaluateRcaDraft } from './evaluate-rca.mjs';

const unavailable = 'Not available in source';

function renderEvidence(text, references, indent = '') {
  const lines = [text?.trim() || unavailable];
  if (references.length > 0) {
    lines.push(...references.map((reference) => `${indent}- Evidence: ${reference}`));
  }
  return lines.join('\n');
}

function renderDate(value) {
  return value || unavailable;
}

export function renderFinding(finding, nested = false) {
  const text = finding.text?.trim() || (finding.status === 'Not applicable' ? 'Not applicable' : unavailable);
  return `${finding.status}: ${renderEvidence(text, finding.evidenceRefs, nested ? '  ' : '')}`;
}

export function renderRegressionTests(suggestions) {
  if (!suggestions) return `Unknown: ${unavailable} (legacy draft)`;
  if (suggestions.status !== 'Proposed') return `${suggestions.status}: ${suggestions.explanation}`;
  return [
    ...(suggestions.explanation?.trim() ? [suggestions.explanation] : []),
    ...suggestions.scenarios.map((scenario) =>
      `- Proposed: ${scenario.title} (${scenario.testLevel})\n  - Preconditions: ${scenario.preconditions}\n  - Action: ${scenario.action}\n  - Expected result: ${renderEvidence(scenario.expectedResult, scenario.evidenceRefs, '    ')}`,
    ),
  ].join('\n');
}

export function renderRcaMarkdown(draft) {
  const title = `### Automated RCA Analysis — ${draft.metadata.jiraKey}`;
  const pr = draft.metadata.prLinks.find((link) => link.role === 'primary');
  const relatedPrs = draft.metadata.prLinks
    .filter((link) => link.role === 'related')
    .map((link) => `- ${link.repository}: ${link.url} · Commit: ${link.mergeCommitSha || unavailable}`)
    .join('\n');
  const generated = new Date().toISOString();
  const investigationLabels = {
    missingRequirement: 'Missing requirement',
    misunderstoodRequirement: 'Misunderstood requirement',
    technicalAssumption: 'Technical assumption',
    designOrImplementation: 'Design or implementation gap',
    testCoverage: 'Test coverage',
  };
  const investigation = Object.entries(investigationLabels)
    .map(([key, label]) => `- ${label}: ${renderFinding(draft.causalAnalysis.investigation[key], true)}`)
    .join('\n');
  const contributingFactors = draft.causalAnalysis.contributingFactors
    .map((item) => `- ${renderFinding(item, true)}`).join('\n');
  const detectionGaps = draft.causalAnalysis.detectionGaps
    .map((item) => `- ${renderFinding(item, true)}`).join('\n');
  const tests = draft.verification.tests.length > 0
    ? draft.verification.tests.map((item) => `- ${item.name}: ${item.status} (${item.sourceUrl})`).join('\n')
    : unavailable;
  const verificationRefs = draft.verification.evidenceRefs.length > 0
    ? draft.verification.evidenceRefs.map((reference) => `  - ${reference}`).join('\n')
    : `  - ${unavailable}`;
  const statusSummary = [
    `Story points: ${draft.statusDetails.storyPoints || unavailable}`,
    `Started: ${renderDate(draft.statusDetails.startedAt)}`,
    `Development done: ${renderDate(draft.statusDetails.developmentDoneAt)}`,
    `Deployed: ${renderDate(draft.statusDetails.deployedAt)}`,
    `Closed: ${renderDate(draft.statusDetails.closedAt)}`,
  ].join(' · ');
  const prevention = draft.followUp.prevention.length > 0
    ? draft.followUp.prevention.map((item) => `- ${item.status}: ${renderEvidence(item.text, item.evidenceRefs, '  ')}`).join('\n')
    : draft.followUp.noFollowUpReason || unavailable;
  const regressionTests = renderRegressionTests(draft.regressionTestSuggestions);
  const alternatives = draft.alternatives.length > 0
    ? draft.alternatives.map((item) =>
      `- ${item.description} — Benefit: ${item.benefit}; tradeoff: ${item.tradeoff}; not chosen because: ${item.whyNotChosen}`,
    ).join('\n')
    : 'No materially different alternative supported by the evidence.';

  return [
    title,
    `**Generated:** ${generated} · **PR:** ${pr?.url || unavailable} · **Commit:** ${pr?.mergeCommitSha || unavailable} · **RCA lifecycle:** ${draft.metadata.rcaState} · **Review status:** Draft`,
    `**Bug:** ${draft.ticket.summary || unavailable} · **Status:** ${draft.ticket.status || unavailable} · **Priority:** ${draft.ticket.priority || unavailable} · **Severity:** ${draft.ticket.severity || unavailable}\nSource: ${draft.ticket.sourceUrl}`,
    `**Triage input:** ${renderEvidence(draft.triage.summary, draft.triage.evidenceRefs)}`,
    `**Triage result:** ${draft.triage.result} — ${draft.triage.resultExplanation || unavailable}`,
    `**Bug requirement / expected behaviour:** ${renderEvidence(draft.requirement.text, draft.requirement.evidenceRefs)}`,
    `**What broke:** ${renderEvidence(draft.whatBroke.description, draft.whatBroke.evidenceRefs)}`,
    `**Technical cause:** ${renderFinding(draft.causalAnalysis.technicalCause)}`,
    `**Root cause category:** ${draft.rootCause.category || unavailable} · **Confidence:** ${draft.rootCause.confidence}`,
    `**Root cause:** ${renderEvidence(draft.rootCause.description, draft.rootCause.evidenceRefs)}`,
    `**Investigation:**\n${investigation}`,
    `**Contributing factors:**\n${contributingFactors}`,
    `**Detection gaps:**\n${detectionGaps}`,
    `**Fix / PR solution:** ${renderEvidence(draft.fix.summary, draft.fix.evidenceRefs)}\nChanged files: ${draft.fix.changedFiles.join(', ') || unavailable}${relatedPrs ? `\nRelated PRs:\n${relatedPrs}` : ''}`,
    `**Impact / risk after fix:** ${renderEvidence(draft.impact.text, draft.impact.evidenceRefs)}`,
    `**Verification:**\n- Reproduced: ${draft.verification.reproduction}\n- Tests:\n${tests}\n- QA: ${draft.verification.qaStatus}\n- Deployment: ${draft.verification.deploymentStatus}\n- Production verified: ${draft.verification.productionVerified === null ? unavailable : draft.verification.productionVerified ? 'Yes' : 'No'}\n- Verification references:\n${verificationRefs}`,
    `**Jira status details:** ${renderEvidence(statusSummary, draft.statusDetails.evidenceRefs)}`,
    `**Follow-up / prevention:**\n${prevention}`,
    `**Regression test suggestions:**\n${regressionTests}`,
    `**Alternative approaches:**\n${alternatives}`,
    '_Automated RCA draft. Evidence and gaps are recorded above._',
  ].join('\n\n');
}

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error('Usage: npm run render:rca -- <rca-draft.json>');
    process.exitCode = 2;
    return;
  }

  let draft;
  try {
    draft = JSON.parse(await readFile(inputPath, 'utf8'));
  } catch (error) {
    console.error(`Could not read RCA draft JSON: ${error.message}`);
    process.exitCode = 2;
    return;
  }

  const evaluation = evaluateRcaDraft(draft);
  if (!evaluation.valid) {
    console.error('RCA draft is invalid:');
    for (const error of evaluation.errors) console.error(`- ${error}`);
    process.exitCode = 1;
    return;
  }

  console.log(renderRcaMarkdown(draft));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
