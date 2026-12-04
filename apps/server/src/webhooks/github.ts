/**
 * Turns a GitHub webhook delivery into one short chat message (null = nothing to post).
 * Only plain fields are used; mention tokens and @everyone in them are neutralised by the caller.
 */
type Any = Record<string, any>;
const short = (s: unknown, n = 100) => {
  const t = String(s ?? '').split('\n')[0].trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export function formatGithubEvent(event: string, p: Any): string | null {
  const repo = p.repository?.full_name ?? 'a repository';
  const who = p.sender?.login ?? 'someone';
  switch (event) {
    case 'ping':
      return null;
    case 'push': {
      const commits: Any[] = Array.isArray(p.commits) ? p.commits : [];
      if (!commits.length) return null;
      const branch = String(p.ref ?? '').replace(/^refs\/heads\//, '');
      const lines = commits.slice(0, 5).map((c) => `• ${String(c.id ?? '').slice(0, 7)} ${short(c.message, 80)}`);
      if (commits.length > 5) lines.push(`…and ${commits.length - 5} more`);
      return `**${who}** pushed ${commits.length} commit${commits.length === 1 ? '' : 's'} to ${repo}:${branch}\n${lines.join('\n')}`;
    }
    case 'issues':
      if (!['opened', 'closed', 'reopened'].includes(p.action)) return null;
      return `**${who}** ${p.action} issue #${p.issue?.number} in ${repo}: ${short(p.issue?.title)}\n${p.issue?.html_url ?? ''}`.trim();
    case 'pull_request': {
      if (!['opened', 'closed', 'reopened'].includes(p.action)) return null;
      const action = p.action === 'closed' && p.pull_request?.merged ? 'merged' : p.action;
      return `**${who}** ${action} pull request #${p.pull_request?.number} in ${repo}: ${short(p.pull_request?.title)}\n${p.pull_request?.html_url ?? ''}`.trim();
    }
    case 'release':
      if (p.action !== 'published') return null;
      return `**${who}** published ${short(p.release?.name || p.release?.tag_name)} in ${repo}\n${p.release?.html_url ?? ''}`.trim();
    case 'star':
      return p.action === 'created' ? `**${who}** starred ${repo}` : null;
    default:
      return null;
  }
}
