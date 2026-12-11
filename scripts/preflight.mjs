import { access, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function inspectPreflight({
  env = process.env,
  platform = process,
  spawn = spawnSync,
  rootDir = fileURLToPath(new URL('../', import.meta.url)),
} = {}) {
  const checks = [];

  const major = Number(platform.versions?.node?.split('.')[0] ?? 0);
  checks.push({
    name: 'Node.js',
    ok: major >= 20,
    detail: major >= 20 ? `Node ${platform.versions.node} detected` : 'Node.js 20 or newer is required',
  });

  try {
    await access(`${rootDir}node_modules/ajv/package.json`);
    checks.push({ name: 'Local dependencies', ok: true, detail: 'node_modules/ajv is installed' });
  } catch {
    checks.push({ name: 'Local dependencies', ok: false, detail: 'Run npm run setup' });
  }

  const gh = spawn('gh', ['auth', 'status'], { encoding: 'utf8' });
  checks.push({
    name: 'GitHub CLI',
    ok: gh.status === 0,
    detail: gh.status === 0 ? 'GitHub CLI is authenticated' : 'Run gh auth login',
  });

  const jiraUsername = env.JIRA_USERNAME?.trim();
  const jiraToken = env.JIRA_API_TOKEN?.trim();
  checks.push({
    name: 'Jira credentials',
    ok: Boolean(jiraUsername && jiraToken),
    detail: Boolean(jiraUsername && jiraToken)
      ? 'JIRA_USERNAME and JIRA_API_TOKEN are set'
      : 'Set JIRA_USERNAME and JIRA_API_TOKEN in the host environment',
  });

  try {
    const config = JSON.parse(await readFile(`${rootDir}.vscode/mcp.json`, 'utf8'));
    const enabledTools = config.servers?.atlassian?.env?.ENABLED_TOOLS?.split(',') ?? [];
    const writeTools = enabledTools.filter((tool) =>
      /(?:add_comment|edit_comment|update_issue|transition)/.test(tool),
    );
    checks.push({
      name: 'Read-only Jira MCP',
      ok: writeTools.length === 0,
      detail: writeTools.length === 0
        ? 'Jira MCP has no comment, issue-update, or transition tools enabled'
        : `Write tools remain enabled: ${writeTools.join(', ')}`,
    });
  } catch (error) {
    checks.push({ name: 'Read-only Jira MCP', ok: false, detail: `Could not read MCP config: ${error.message}` });
  }

  return {
    ready: checks.every((check) => check.ok),
    checks,
  };
}

async function main() {
  const result = await inspectPreflight();
  for (const check of result.checks) {
    console.log(`${check.ok ? 'PASS' : 'FAIL'} ${check.name}: ${check.detail}`);
  }
  if (!result.ready) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
