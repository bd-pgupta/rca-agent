import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { evaluateRcaDraft } from './evaluate-rca.mjs';
import { inspectEvidenceBundle } from './validate-evidence.mjs';

export function inspectAutomationCandidate(bundle, draft) {
  const evidence = inspectEvidenceBundle(bundle);
  const rca = evaluateRcaDraft(draft);
  const blockers = [];

  if (!evidence.valid || !evidence.readyForReview) {
    blockers.push(...evidence.errors, ...evidence.blockers);
    if (evidence.errors.length === 0 && evidence.blockers.length === 0) {
      blockers.push('Evidence bundle is not ready for review');
    }
  }
  if (!rca.valid) {
    blockers.push(...rca.errors);
  } else if (rca.disposition !== 'phase2_eligible') {
    blockers.push(...rca.mandatoryBlockers);
    if (rca.qualityScore < 90) blockers.push('RCA score is below 90');
  }

  if (evidence.valid && rca.valid) {
    if (bundle.ticket.key !== draft.metadata.jiraKey) {
      blockers.push('Evidence bundle and RCA draft refer to different Jira bugs');
    }
    const prs = [
      ...(bundle.pullRequest.selected ? [bundle.pullRequest.selected] : []),
      ...bundle.pullRequest.related.map((entry) => entry.pullRequest),
    ];
    const matches = (a, b) => a.url === b.url
      && a.repository === b.repository
      && a.mergeCommitSha?.toLowerCase() === b.mergeCommitSha?.toLowerCase();
    const samePrs = (left, right) => left.length === right.length
      && left.every((pr) => right.filter((link) => matches(pr, link)).length === 1)
      && right.every((link) => left.filter((pr) => matches(pr, link)).length === 1);
    const primary = draft.metadata.prLinks.find((link) => link.role === 'primary');
    if (!bundle.pullRequest.selected || !primary || !matches(bundle.pullRequest.selected, primary)
      || !samePrs(prs, draft.metadata.prLinks) || !samePrs(prs, draft.fix.prLinks)) {
      blockers.push('Evidence bundle and RCA draft have different merged fix PRs');
    }
    if (draft.rootCause.confidence !== 'Confirmed') {
      blockers.push('Root cause is not confirmed');
    }
  }

  return {
    candidateForReview: blockers.length === 0,
    blockers,
    action: 'do_not_post',
    limitations: [
      'Pilot only: references and merged status have not been independently verified.',
      'No duplicate check, background scheduler, or Jira posting is implemented.',
    ],
  };
}

async function main() {
  const [bundlePath, draftPath] = process.argv.slice(2);
  if (!bundlePath || !draftPath) {
    console.error('Usage: npm run pilot:automation -- <evidence-bundle.json> <rca-draft.json>');
    process.exitCode = 2;
    return;
  }
  let bundle;
  let draft;
  try {
    [bundle, draft] = await Promise.all([
      readFile(bundlePath, 'utf8').then(JSON.parse),
      readFile(draftPath, 'utf8').then(JSON.parse),
    ]);
  } catch (error) {
    console.error(`Could not read pilot input JSON: ${error.message}`);
    process.exitCode = 2;
    return;
  }
  const result = inspectAutomationCandidate(bundle, draft);
  console.log(JSON.stringify(result, null, 2));
  if (!result.candidateForReview) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
