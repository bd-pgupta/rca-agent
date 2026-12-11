import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { inspectAutomationCandidate } from './automation-pilot.mjs';

const execFileAsync = promisify(execFile);
const jiraBase = 'https://blackduck.atlassian.net';

function commentText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(commentText).join(' ');
  if (value && typeof value === 'object') return commentText(value.text ?? value.content ?? '');
  return '';
}

export async function verifyAutomationCandidate(bundle, draft, { jira, github }) {
  const candidate = inspectAutomationCandidate(bundle, draft);
  if (!candidate.candidateForReview) {
    return { readyForReview: false, blockers: candidate.blockers, action: 'do_not_post' };
  }

  const key = draft.metadata.jiraKey;
  const issue = await jira.getIssue(key);
  if (issue.key !== key || issue.fields?.project?.key !== 'POLUIG'
    || issue.fields?.issuetype?.name?.toLowerCase() !== 'bug') {
    return { readyForReview: false, blockers: ['Live Jira issue is not the expected POLUIG Bug'], action: 'do_not_post' };
  }

  const comments = await jira.getAllComments(key);
  const blockers = [];
  if (comments.some((comment) => /automated rca analysis|rca-agent:rca/i.test(commentText(comment.body)))) {
    blockers.push('A possible existing automated RCA comment requires review');
  }

  for (const pr of draft.metadata.prLinks) {
    if (!URL.canParse(pr.url)) {
      blockers.push('PR URL does not match the recorded GitHub repository');
      continue;
    }
    const url = new URL(pr.url);
    const match = /^\/([^/]+)\/([^/]+)\/pull\/([1-9][0-9]*)\/?$/.exec(url.pathname);
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port || url.username || url.password
      || url.search || url.hash
      || !match || `${match[1]}/${match[2]}`.toLowerCase() !== pr.repository.toLowerCase()) {
      blockers.push('PR URL does not match the recorded GitHub repository');
      continue;
    }
    const livePr = await github.getPullRequest(match[1], match[2], match[3]);
    if (!livePr.merged_at || livePr.merge_commit_sha?.toLowerCase() !== pr.mergeCommitSha.toLowerCase()
      || livePr.html_url?.replace(/\/$/, '').toLowerCase() !== pr.url.replace(/\/$/, '').toLowerCase()) {
      blockers.push('A live PR is not merged at the recorded commit');
    }
  }

  return {
    readyForReview: blockers.length === 0,
    blockers,
    action: 'do_not_post',
    limitations: [
      'Live checks do not prove the RCA, PR-to-Bug mapping, or absence of all prior RCAs.',
      'This check does not reserve a comment or prevent concurrent duplicate posts.',
    ],
  };
}

export function createJiraReader(username, token, fetchImpl = fetch) {
  const authorization = `Basic ${Buffer.from(`${username}:${token}`).toString('base64')}`;
  async function get(path) {
    const response = await fetchImpl(`${jiraBase}${path}`, {
      headers: { authorization, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error(`Jira request failed with HTTP ${response.status}`);
    return response.json();
  }
  return {
    getIssue: (key) => get(`/rest/api/3/issue/${encodeURIComponent(key)}?fields=project,issuetype`),
    async getAllComments(key) {
      const comments = [];
      let total;
      let pages = 0;
      do {
        if (++pages > 1000) throw new Error('Jira comment pagination exceeded the safety limit');
        const page = await get(`/rest/api/3/issue/${encodeURIComponent(key)}/comment?startAt=${comments.length}&maxResults=100`);
        if (!Array.isArray(page.comments) || !Number.isInteger(page.total) || page.total < 0
          || page.startAt !== comments.length || (page.comments.length === 0 && comments.length < page.total)) {
          throw new Error('Jira returned an invalid comment page');
        }
        comments.push(...page.comments);
        total = page.total;
      } while (comments.length < total);
      return comments;
    },
  };
}

export const githubReader = {
  async getPullRequest(owner, repository, number) {
    let stdout;
    try {
      ({ stdout } = await execFileAsync('gh', ['api', `repos/${owner}/${repository}/pulls/${number}`], {
        timeout: 30000,
        maxBuffer: 8 * 1024 * 1024,
      }));
    } catch {
      throw new Error('GitHub PR lookup failed; check gh authentication and repository access');
    }
    try {
      return JSON.parse(stdout);
    } catch {
      throw new Error('GitHub returned an invalid PR response');
    }
  },
};

async function main() {
  const [bundlePath, draftPath] = process.argv.slice(2);
  if (!bundlePath || !draftPath) {
    console.error('Usage: npm run verify:automation -- <evidence-bundle.json> <rca-draft.json>');
    process.exitCode = 2;
    return;
  }
  const { JIRA_USERNAME: username, JIRA_API_TOKEN: token } = process.env;
  if (!username?.trim() || !token?.trim()) {
    console.error('Set JIRA_USERNAME and JIRA_API_TOKEN in the host environment.');
    process.exitCode = 2;
    return;
  }
  try {
    const sources = await Promise.all([readFile(bundlePath, 'utf8'), readFile(draftPath, 'utf8')]);
    let bundle;
    let draft;
    try {
      [bundle, draft] = sources.map(JSON.parse);
    } catch {
      throw new Error('Input files must contain valid JSON');
    }
    const result = await verifyAutomationCandidate(bundle, draft, {
      jira: createJiraReader(username, token),
      github: githubReader,
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.readyForReview) process.exitCode = 1;
  } catch (error) {
    console.error(`Live verification failed: ${error.message}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
