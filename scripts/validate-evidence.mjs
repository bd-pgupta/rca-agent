import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import schema from '../skills/rca/evidence-bundle.schema.json' with { type: 'json' };

const ajv = new Ajv2020({ allErrors: true, strict: true });
const validateSchema = ajv.compile(schema);

export function inspectEvidenceBundle(bundle) {
  if (!validateSchema(bundle)) {
    return {
      valid: false,
      readyForReview: false,
      errors: validateSchema.errors.map((error) => `${error.instancePath || '/'} ${error.message}`),
      blockers: [],
    };
  }

  const errors = [];
  const blockers = [];
  const selected = bundle.pullRequest.selected;
  const related = bundle.pullRequest.related.map((entry) => entry.pullRequest);
  const associatedPullRequests = selected ? [selected, ...related] : related;

  if (bundle.request.jiraKey !== bundle.ticket.key) {
    errors.push('request.jiraKey must match ticket.key');
  }

  if (bundle.pullRequest.resolution === 'resolved' && !selected) {
    errors.push('A resolved pull request must have a selected candidate');
  }

  if (selected && !bundle.pullRequest.candidates.some((candidate) => candidate.url === selected.url)) {
    errors.push('The selected pull request must be included in candidates');
  }

  for (const relatedPullRequest of related) {
    if (!bundle.pullRequest.candidates.some((candidate) => candidate.url === relatedPullRequest.url)) {
      errors.push(`Related pull request ${relatedPullRequest.url} must be included in candidates`);
    }
  }

  if (bundle.pullRequest.resolution !== 'resolved') {
    blockers.push(`Pull request resolution is ${bundle.pullRequest.resolution}`);
  }

  if (!selected) {
    blockers.push('No primary pull request has been confirmed');
  }

  if (bundle.ticket.availability !== 'available') {
    blockers.push('Jira issue context is not fully available');
  }

  if (bundle.ticket.triage.availability !== 'available') {
    blockers.push('Existing NanoClaw triage is not fully available');
  }

  for (const pullRequest of associatedPullRequests) {
    if (pullRequest.merged !== true) {
      blockers.push(`Pull request ${pullRequest.url} is not confirmed merged`);
    }

    if (!pullRequest.mergeCommitSha) {
      blockers.push(`Pull request ${pullRequest.url} has no merge commit SHA`);
      continue;
    }

    const target = bundle.codeEvidence.targets.find(
      (entry) => entry.repository === pullRequest.repository && entry.targetSha === pullRequest.mergeCommitSha,
    );
    if (!target) {
      blockers.push(`Code evidence is not pinned to ${pullRequest.repository}@${pullRequest.mergeCommitSha}`);
    }
  }

  if (selected && bundle.request.requestedTargetSha) {
    const selectedTarget = bundle.codeEvidence.targets.find((entry) => entry.repository === selected.repository);
    if (selectedTarget?.targetSha !== bundle.request.requestedTargetSha) {
      blockers.push('Collected code evidence does not match the requested target SHA');
    }
  }

  if (bundle.pullRequest.association.basis === 'unknown') {
    blockers.push('The Jira-to-PR association has not been established');
  }

  if (related.some((pullRequest) => !pullRequest.merged || !pullRequest.mergeCommitSha)) {
    blockers.push('One or more related pull requests lack confirmed merged-fix evidence');
  }

  return {
    valid: errors.length === 0,
    readyForReview: errors.length === 0 && blockers.length === 0,
    errors,
    blockers,
  };
}

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error('Usage: npm run validate -- <evidence-bundle.json>');
    process.exitCode = 2;
    return;
  }

  let bundle;
  try {
    bundle = JSON.parse(await readFile(inputPath, 'utf8'));
  } catch (error) {
    console.error(`Could not read evidence JSON: ${error.message}`);
    process.exitCode = 2;
    return;
  }

  const result = inspectEvidenceBundle(bundle);
  if (!result.valid) {
    console.error('Evidence bundle is invalid:');
    for (const error of result.errors) console.error(`- ${error}`);
    process.exitCode = 1;
    return;
  }

  if (!result.readyForReview) {
    console.log('Evidence bundle is valid but BLOCKED:');
    for (const blocker of result.blockers) console.log(`- ${blocker}`);
    return;
  }

  console.log('Evidence bundle is valid and ready for human review.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
