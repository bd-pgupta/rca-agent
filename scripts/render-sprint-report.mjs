import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { evaluateRcaDraft } from './evaluate-rca.mjs';

function assertReport(report) {
  if (!report || typeof report !== 'object' || !Array.isArray(report.items)) {
    throw new TypeError('Report input must be an object with an items array');
  }
  if (typeof report.sprint !== 'string' || report.sprint.trim() === '') {
    throw new TypeError('Report input must include a non-empty sprint name');
  }
}

function countBy(items, select) {
  const counts = new Map();
  for (const item of items) {
    const value = select(item) || 'Not available in source';
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([value, count]) => `- ${value}: ${count}`)
    .join('\n') || '- None';
}

function tableCell(value) {
  return String(value || 'Not available in source')
    .replace(/\|/g, '\\|')
    .replace(/[\r\n]+/g, ' ');
}

export function renderSprintReport(report, generatedAt = new Date().toISOString()) {
  assertReport(report);

  const evaluated = report.items.map((draft) => ({
    draft,
    result: evaluateRcaDraft(draft),
  }));
  const invalid = evaluated.filter(({ result }) => !result.valid);
  if (invalid.length > 0) {
    const keys = invalid.map(({ draft }) => draft?.metadata?.jiraKey || 'unknown key');
    throw new Error(`Invalid RCA drafts in report: ${keys.join(', ')}`);
  }

  const blocked = evaluated.filter(({ result }) => result.disposition === 'blocked').length;
  const needsReview = evaluated.filter(({ result }) => result.disposition === 'draft_review').length;
  const phase2Eligible = evaluated.filter(({ result }) => result.disposition === 'phase2_eligible').length;
  const followUps = evaluated.reduce(
    (total, { draft }) => total + draft.followUp.followUpTicketKeys.length,
    0,
  );
  const rows = evaluated.length > 0
    ? evaluated.map(({ draft, result }) =>
      `| [${draft.metadata.jiraKey}](${tableCell(draft.ticket.sourceUrl)}) | ${tableCell(draft.ticket.summary)} | ${tableCell(draft.ticket.priority)} | ${tableCell(draft.ticket.severity)} | ${tableCell(draft.ticket.bugGrade)} | ${tableCell(draft.ticket.missArea)} | ${tableCell(draft.ticket.rootCauseType)} | ${tableCell(draft.ticket.softwareComponent)} | ${result.qualityScore}/100 | ${result.disposition} |`,
    ).join('\n')
    : '| None | — | — | — | — | — | — | — | — | — |';

  return [
    `# Draft Sprint RCA Report — ${report.sprint}`,
    '',
    `Generated: ${generatedAt}`,
    'Draft only — no Jira comments, fields, labels, tickets, or status transitions were applied.',
    '',
    '## Summary',
    `- Bugs analyzed: ${evaluated.length}`,
    `- Blocked: ${blocked}`,
    `- Review required: ${needsReview}`,
    `- Phase 2 eligible only: ${phase2Eligible}`,
    `- Follow-up tickets already linked: ${followUps}`,
    '',
    '## By root-cause category',
    countBy(evaluated.map(({ draft }) => draft.rootCause), (item) => item.category),
    '',
    '## By existing Jira Miss Area',
    countBy(evaluated.map(({ draft }) => draft.ticket), (item) => item.missArea),
    '',
    '## By Bug Grade',
    countBy(evaluated.map(({ draft }) => draft.ticket), (item) => item.bugGrade),
    '',
    '## By existing Root Cause Type',
    countBy(evaluated.map(({ draft }) => draft.ticket), (item) => item.rootCauseType),
    '',
    '## By proposed Miss Area',
    countBy(evaluated.map(({ draft }) => draft.proposedJiraUpdates), (item) => item.missArea),
    '',
    '## By component',
    countBy(evaluated.map(({ draft }) => draft.ticket), (item) => item.softwareComponent),
    '',
    '## By triage result',
    countBy(evaluated.map(({ draft }) => draft.triage), (item) => item.result),
    '',
    '## Bug-level review',
    '| Jira key | Summary | Priority | Severity | Bug Grade | Miss Area | Root Cause Type | Component | Quality | Disposition |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | ---: | --- |',
    rows,
    '',
  ].join('\n');
}

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error('Usage: npm run render:report -- <sprint-report-input.json>');
    process.exitCode = 2;
    return;
  }

  let report;
  try {
    report = JSON.parse(await readFile(inputPath, 'utf8'));
  } catch (error) {
    console.error(`Could not read sprint report JSON: ${error.message}`);
    process.exitCode = 2;
    return;
  }

  try {
    console.log(renderSprintReport(report));
  } catch (error) {
    console.error(`Could not render sprint report: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
