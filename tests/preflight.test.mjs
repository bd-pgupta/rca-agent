import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { inspectPreflight } from '../scripts/preflight.mjs';

test('preflight succeeds for authenticated, dependency-ready, read-only setup', async () => {
  const result = await inspectPreflight({
    env: {
      JIRA_USERNAME: 'synthetic@example.com',
      JIRA_API_TOKEN: 'synthetic-token',
    },
    platform: { versions: { node: '20.19.0' } },
    spawn: () => ({ status: 0 }),
  });

  assert.equal(result.ready, true);
  assert.deepEqual(
    result.checks.filter((check) => !check.ok),
    [],
  );
});

test('preflight reports missing credentials and GitHub authentication', async () => {
  const result = await inspectPreflight({
    env: {},
    platform: { versions: { node: '20.19.0' } },
    spawn: () => ({ status: 1 }),
  });

  assert.equal(result.ready, false);
  assert.ok(result.checks.some((check) => check.name === 'Jira credentials' && !check.ok));
  assert.ok(result.checks.some((check) => check.name === 'GitHub CLI' && !check.ok));
});

test('MCP configuration does not enable Jira write tools', async () => {
  const config = JSON.parse(await readFile(new URL('../.vscode/mcp.json', import.meta.url), 'utf8'));
  const enabledTools = config.servers.atlassian.env.ENABLED_TOOLS;

  assert.doesNotMatch(enabledTools, /(?:add_comment|edit_comment|update_issue|transition)/);
});

test('Roo MCP explicitly restricts the server to POLUIG and read tools', async () => {
  const config = JSON.parse(await readFile(new URL('../.roo/mcp.json', import.meta.url), 'utf8'));
  const { args, alwaysAllow } = config.mcpServers.atlassian;
  assert.ok(args.includes('--read-only'));
  assert.equal(args[args.indexOf('--jira-projects-filter') + 1], 'POLUIG');
  const tools = args[args.indexOf('--enabled-tools') + 1].split(',');
  assert.ok(tools.includes('jira_get_issue'));
  assert.ok(tools.includes('confluence_get_page'));
  assert.ok(alwaysAllow.every((tool) => tools.includes(tool)));
  assert.doesNotMatch(tools.join(','), /(?:add_comment|edit_comment|update_issue|transition)/);
});
