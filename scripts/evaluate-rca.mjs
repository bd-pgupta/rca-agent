import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import schema from '../skills/rca/rca-draft.schema.json' with { type: 'json' };

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateSchema = ajv.compile(schema);

const hasText = (value) => typeof value === 'string' && value.trim().length > 0;
const hasRefs = (value) => Array.isArray(value) && value.length > 0;

export function scanForSensitiveData(value) {
  const content = JSON.stringify(value);
  const patterns = [
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
    /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
    /\b(?:api[_-]?key|access[_-]?token|password|secret)\s*[:=]\s*["']?[A-Za-z0-9/+=._-]{12,}/i,
  ];
  return patterns.some((pattern) => pattern.test(content));
}

function scoreDraft(draft) {
  const rootCauseEvidence = hasText(draft.rootCause.description) && hasRefs(draft.rootCause.evidenceRefs);
  const completeFollowUp = draft.followUp.prevention.length > 0
    ? draft.followUp.prevention.every((item) => hasText(item.text) && hasRefs(item.evidenceRefs))
    : hasText(draft.followUp.noFollowUpReason);

  const rubric = {
    requirement: hasText(draft.requirement.text) && hasRefs(draft.requirement.evidenceRefs) ? 15 : 0,
    triage: hasText(draft.triage.summary)
      && draft.triage.result
      && hasText(draft.triage.resultExplanation)
      && hasRefs(draft.triage.evidenceRefs) ? 10 : 0,
    whatBroke: hasText(draft.whatBroke.description)
      && draft.whatBroke.impact !== 'Unknown'
      && hasRefs(draft.whatBroke.evidenceRefs)
      && hasText(draft.impact.text)
      && hasRefs(draft.impact.evidenceRefs) ? 10 : 0,
    rootCause: !rootCauseEvidence || !draft.rootCause.category || draft.rootCause.confidence === 'Inconclusive'
      ? 0
      : draft.rootCause.confidence === 'Confirmed' ? 20 : 10,
    fix: hasText(draft.fix.summary)
      && draft.fix.prLinks.length > 0
      && draft.fix.prLinks.every((link) => hasText(link.mergeCommitSha))
      && draft.fix.changedFiles.length > 0
      && hasRefs(draft.fix.evidenceRefs) ? 15 : 0,
    whatWeMissed: [...draft.causalAnalysis.contributingFactors, ...draft.causalAnalysis.detectionGaps]
      .some((item) => ['Observed', 'Estimated'].includes(item.status) && hasRefs(item.evidenceRefs)) ? 10 : 0,
    verification: draft.verification.tests.length > 0
      && draft.verification.tests.every((item) => hasText(item.status) && hasText(item.sourceUrl))
      && hasRefs(draft.verification.evidenceRefs) ? 10 : 0,
    followUp: completeFollowUp ? 10 : 0,
  };

  return { rubric, score: Object.values(rubric).reduce((total, points) => total + points, 0) };
}

export function evaluateRcaDraft(draft) {
  if (!validateSchema(draft)) {
    return {
      valid: false,
      errors: validateSchema.errors.map((error) => `${error.instancePath || '/'} ${error.message}`),
      rubric: null,
      qualityScore: null,
      mandatoryBlockers: [],
      disposition: 'invalid',
      pocAction: 'do_not_post',
    };
  }

  const { rubric, score } = scoreDraft(draft);
  const blockers = [];
  const ticket = draft.ticket;
  const primaryPrs = draft.metadata.prLinks.filter((link) => link.role === 'primary');
  const primaryPr = primaryPrs[0];

  if (primaryPrs.length !== 1) {
    blockers.push('Exactly one primary merged PR must be identified');
  }
  if (!draft.ticket.prMapping.jiraBugKeys.includes(draft.metadata.jiraKey)) {
    blockers.push('The Jira key in the RCA does not match the confirmed PR-to-Bug mapping');
  }
  if (!draft.metadata.workspaceId || !draft.metadata.repoIndexId) {
    blockers.push('Version-aware workspace_id and repo_index_id are required; do not create a duplicate checkout or index');
  }
  if (!primaryPr || !primaryPr.mergeCommitSha
    || draft.metadata.targetCommitSha?.toLowerCase() !== primaryPr.mergeCommitSha.toLowerCase()) {
    blockers.push('Primary fix evidence is missing or not pinned to its exact merge commit');
  }
  if (draft.metadata.prLinks.some((link) => !link.mergeCommitSha)) {
    blockers.push('One or more associated PRs have no recorded merge commit SHA');
  }
  if (ticket.prMapping.status !== 'unambiguous') {
    blockers.push(`PR-to-Jira mapping is ${ticket.prMapping.status}`);
  }
  if (ticket.prMapping.projectCorrect !== true) {
    blockers.push('The PR-to-Jira project mapping has not been confirmed');
  }
  if (ticket.prMapping.jiraBugKeys.length > 1 && !ticket.prMapping.reviewerConfirmed) {
    blockers.push('The shared PR maps to multiple Bugs and needs reviewer confirmation');
  }
  if (!ticket.priority) {
    blockers.push('Ticket priority is unavailable');
  }
  if (!ticket.severity) {
    blockers.push('Ticket severity is unavailable');
  }
  if (ticket.customerVisible === null) {
    blockers.push('Customer visibility is unknown');
  }
  if (/\bP[01]\b/i.test(ticket.priority ?? '')) {
    blockers.push('P0/P1 priority requires human review');
  }
  if (/\b(high|critical)\b/i.test(ticket.severity ?? '')) {
    blockers.push('High/Critical severity requires human review');
  }
  if (ticket.customerVisible === true) {
    blockers.push('Customer-visible impact requires human review');
  }
  if (ticket.sensitiveAreas.length > 0) {
    blockers.push(`Security-sensitive area requires human review: ${ticket.sensitiveAreas.join(', ')}`);
  }
  if (ticket.suspectedPiiOrSecrets || scanForSensitiveData(draft)) {
    blockers.push('Possible PII or secrets require removal and human review');
  }
  if (ticket.existingApprovedRca) {
    blockers.push('An approved RCA already exists for this ticket');
  }
  if (draft.rootCause.confidence === 'Inconclusive') {
    blockers.push('Root cause is inconclusive');
  }
  if (draft.rootCause.confidence !== 'Inconclusive'
    && (!hasText(draft.rootCause.description) || !hasRefs(draft.rootCause.evidenceRefs))) {
    blockers.push('The stated root cause needs a description and supporting evidence');
  }
  if (ticket.ownership.status === 'out_of_scope' && !ticket.ownership.ownerTicketKey) {
    blockers.push('Out-of-scope ownership needs a linked owner ticket');
  }

  const disposition = blockers.length > 0 || score < 75
    ? 'blocked'
    : score < 90 ? 'draft_review' : 'phase2_eligible';

  return {
    valid: true,
    errors: [],
    rubric,
    qualityScore: score,
    mandatoryBlockers: blockers,
    disposition,
    pocAction: disposition === 'blocked' ? 'do_not_post' : 'await_explicit_human_approval',
    lifecycleState: draft.metadata.rcaState,
    reviewState: disposition === 'blocked' ? 'Blocked' : 'Draft',
    rootCauseConfidence: draft.rootCause.confidence,
    evidenceConfidence: draft.metadata.evidenceConfidence,
  };
}

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error('Usage: npm run validate:rca -- <rca-draft.json>');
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

  const result = evaluateRcaDraft(draft);
  console.log(JSON.stringify(result, null, 2));
  if (!result.valid) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
