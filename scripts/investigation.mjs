import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import rcaSchema from '../skills/rca/rca-draft.schema.json' with { type: 'json' };
import schema from '../skills/rca/investigation-draft.schema.json' with { type: 'json' };
import { scanForSensitiveData } from './evaluate-rca.mjs';
import { renderFinding, renderRegressionTests } from './render-rca.mjs';

const ajv = new Ajv2020({ allErrors: true, strict: true });
ajv.addSchema(rcaSchema);
const validateSchema = ajv.compile(schema);

export function validateInvestigation(draft) {
  if (!validateSchema(draft)) {
    return {
      valid: false,
      errors: validateSchema.errors.map((error) => `${error.instancePath || '/'} ${error.message}`),
      disposition: 'invalid',
      pocAction: 'do_not_post',
    };
  }
  return {
    valid: true,
    errors: [],
    disposition: 'investigation_only',
    pocAction: 'do_not_post',
    warnings: scanForSensitiveData(draft) ? ['Possible PII or secrets require removal and human review'] : [],
  };
}

export function renderInvestigationMarkdown(draft) {
  const codeEvidence = draft.codeEvidence.length
    ? draft.codeEvidence.map((item) =>
      `- ${item.repository} @ ${item.commitSha}: ${renderFinding(item.finding, true)}`,
    ).join('\n')
    : 'Not available in source';
  return [
    `### Provisional Bug Investigation — ${draft.ticket.jiraKey}`,
    '**Status:** Investigation draft only — not a confirmed RCA, not for posting.',
    `**Bug:** ${draft.ticket.summary?.trim() || 'Not available in source'} · **Jira status:** ${draft.ticket.status?.trim() || 'Not available in source'}\nSource: ${draft.ticket.sourceUrl}`,
    `**Expected behavior:** ${renderFinding(draft.requirement)}`,
    `**Reported symptom:** ${renderFinding(draft.symptom)}`,
    `**Reproduction:** ${renderFinding(draft.reproduction)}`,
    `**Existing triage:** ${renderFinding(draft.triage)}`,
    `**Environment and configuration:** ${renderFinding(draft.environment)}`,
    `**Fix evidence:** ${renderFinding(draft.fix)}`,
    `**Version-pinned code evidence:**\n${codeEvidence}`,
    `**Possible causes — hypotheses only:**\n${draft.hypotheses.map((item) => `- ${renderFinding(item, true)}`).join('\n')}`,
    `**Possible contributing factors — hypotheses only:**\n${draft.contributingFactors.map((item) => `- ${renderFinding(item, true)}`).join('\n')}`,
    `**Detection gaps:**\n${draft.detectionGaps.map((item) => `- ${renderFinding(item, true)}`).join('\n')}`,
    `**Prevention recommendations — proposals only:**\n${draft.preventionRecommendations.map((item) => `- ${renderFinding(item, true)}`).join('\n')}`,
    `**Regression test suggestions:**\n${renderRegressionTests(draft.regressionTestSuggestions)}`,
    `**Evidence limitations:**\n${draft.limitations.map((item) => `- ${item}`).join('\n')}`,
    `**Next steps:**\n${draft.nextSteps.map((item) => `- ${item}`).join('\n')}`,
    '_Provisional investigation. Validate findings and complete the post-merge RCA separately._',
  ].join('\n\n');
}

async function main() {
  const [action, inputPath] = process.argv.slice(2);
  if (!['validate', 'render'].includes(action) || !inputPath) {
    console.error('Usage: node scripts/investigation.mjs <validate|render> <investigation-draft.json>');
    process.exitCode = 2;
    return;
  }
  let draft;
  try {
    draft = JSON.parse(await readFile(inputPath, 'utf8'));
  } catch (error) {
    console.error(`Could not read investigation draft JSON: ${error.message}`);
    process.exitCode = 2;
    return;
  }
  const result = validateInvestigation(draft);
  if (action === 'validate') {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.valid && result.warnings.length === 0) {
    console.log(renderInvestigationMarkdown(draft));
  } else if (result.valid) {
    console.error(`Investigation draft cannot be rendered: ${result.warnings.join('; ')}`);
    process.exitCode = 1;
  } else {
    console.error('Investigation draft is invalid:');
    for (const error of result.errors) console.error(`- ${error}`);
  }
  if (!result.valid) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
