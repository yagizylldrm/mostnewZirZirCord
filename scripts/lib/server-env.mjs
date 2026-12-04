/**
 * The API server's .env on the VM, handled so that a deploy never silently changes production
 * settings (it once reset CORS and LiveKit to stale values from a local file):
 *
 * - by default the server's current .env is kept as it is; only settings it doesn't have yet are
 *   added (so new code gets its new variables, with their defaults);
 * - replacing it with the local configuration needs an explicit --update-config, and the old file
 *   is backed up first;
 * - every resulting configuration is validated before it is written;
 * - values are never printed: plans and errors only name the keys.
 */

const REQUIRED = [
  'API_DOMAIN',
  'PUBLIC_API_URL',
  'CORS_ORIGINS',
  'DATABASE_URL',
  'JWT_SECRET',
  'S3_ENDPOINT',
  'S3_REGION',
  'S3_ACCESS_KEY',
  'S3_SECRET_KEY',
  'LIVEKIT_URL',
  'LIVEKIT_API_KEY',
  'LIVEKIT_API_SECRET',
];

/** Parses KEY='value' / KEY=value lines (comments and blank lines ignored). */
export function parseServerEnv(text) {
  const out = {};
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Z0-9_]+)=(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if (v.length >= 2 && ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"')))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/** Renders KEY='value' lines; single quotes make Docker Compose take values literally. */
export function renderServerEnv(env) {
  return (
    Object.entries(env)
      .map(([k, v]) => {
        if (String(v).includes("'")) throw new Error(`${k} contains a single quote, which the server .env can't hold`);
        return `${k}='${v}'`;
      })
      .join('\n') + '\n'
  );
}

const isUrl = (v, protocols) => {
  try {
    return protocols.includes(new URL(v).protocol);
  } catch {
    return false;
  }
};

/** Problems with a configuration, naming keys only (never values). Empty = fine. */
export function validateServerEnv(env) {
  const problems = [];
  for (const k of REQUIRED) {
    if (!env[k] || String(env[k]).includes('<')) problems.push(`${k} is missing or still a placeholder`);
  }
  if (env.PUBLIC_API_URL && !isUrl(env.PUBLIC_API_URL, ['https:'])) problems.push('PUBLIC_API_URL must be an https:// URL');
  if (env.LIVEKIT_URL && !isUrl(env.LIVEKIT_URL, ['wss:', 'ws:'])) problems.push('LIVEKIT_URL must be a ws:// or wss:// URL');
  if (env.DATABASE_URL && !isUrl(env.DATABASE_URL, ['postgres:', 'postgresql:'])) problems.push('DATABASE_URL must be a postgres:// URL');
  if (env.S3_ENDPOINT && !isUrl(env.S3_ENDPOINT, ['http:', 'https:'])) problems.push('S3_ENDPOINT must be an http(s):// URL');
  if (env.JWT_SECRET && String(env.JWT_SECRET).length < 32) problems.push('JWT_SECRET must be at least 32 characters');
  if (env.CORS_ORIGINS) {
    for (const o of String(env.CORS_ORIGINS).split(',').map((s) => s.trim()).filter(Boolean)) {
      if (!isUrl(o.replace(/\*/g, 'x'), ['http:', 'https:'])) problems.push(`CORS_ORIGINS has an entry that is not an http(s) origin (#${String(env.CORS_ORIGINS).split(',').indexOf(o) + 1})`);
    }
  }
  if (env.S3_PUBLIC_ENDPOINT && !isUrl(env.S3_PUBLIC_ENDPOINT, ['http:', 'https:'])) problems.push('S3_PUBLIC_ENDPOINT must be an http(s):// URL');
  for (const k of ['MAX_UPLOAD_MB', 'PRESENCE_GRACE_SECONDS', 'SESSION_SLEEP_DAYS', 'SESSION_DELETE_AFTER_SLEEP_DAYS']) {
    if (env[k] !== undefined && !(Number(env[k]) > 0)) problems.push(`${k} must be a positive number`);
  }
  if (env.CLIENT_CHECK && !['enforce', 'log'].includes(env.CLIENT_CHECK)) problems.push("CLIENT_CHECK must be 'enforce' or 'log'");
  if (env.BOTS_ENABLED !== undefined && !['true', 'false'].includes(String(env.BOTS_ENABLED))) problems.push("BOTS_ENABLED must be 'true' or 'false'");
  for (const [k, v] of Object.entries(env)) {
    if (String(v).includes("'")) problems.push(`${k} contains a single quote`);
    if (String(v).includes('\n')) problems.push(`${k} contains a line break`);
  }
  return problems;
}

/**
 * What a deploy does with the server's .env.
 *   current: the server's settings (null when there is no .env yet)
 *   desired: the settings built from the local configuration
 *   updateConfig: true only with --update-config
 * Returns { action: 'write'|'replace'|'append'|'keep', next, added, changed, removed, differing }
 * (key names only besides `next`).
 */
export function planServerEnv(current, desired, { updateConfig = false } = {}) {
  if (!current) return { action: 'write', next: { ...desired }, added: Object.keys(desired), changed: [], removed: [], differing: [] };
  const added = Object.keys(desired).filter((k) => !(k in current));
  const differing = Object.keys(desired).filter((k) => k in current && String(current[k]) !== String(desired[k]));
  if (updateConfig) {
    const removed = Object.keys(current).filter((k) => !(k in desired));
    const action = added.length || differing.length || removed.length ? 'replace' : 'keep';
    return { action, next: { ...desired }, added, changed: differing, removed, differing: [] };
  }
  const next = { ...current };
  for (const k of added) next[k] = desired[k];
  return { action: added.length ? 'append' : 'keep', next, added, changed: [], removed: [], differing };
}

/**
 * The file to write for a plan. Appending keeps the server's file byte for byte (comments,
 * `export`, quoting) and adds only the new lines; the other actions render the whole file.
 */
export function serverEnvText(plan, currentText) {
  if (plan.action === 'append') {
    const added = Object.fromEntries(plan.added.map((k) => [k, plan.next[k]]));
    const base = String(currentText ?? '');
    return `${base}${base.endsWith('\n') || !base ? '' : '\n'}# Added by deploy-api (new settings)\n${renderServerEnv(added)}`;
  }
  return renderServerEnv(plan.next);
}
