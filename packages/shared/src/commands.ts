import type { BotCommandOptionDTO } from './types';

/** Splits on spaces, keeping "double quoted" parts together (quotes removed). */
export function splitCommandArgs(input: string): string[] {
  const out: string[] = [];
  // `prefix"quoted part"` (e.g. label:"two words") or a plain word.
  const re = /([^\s"]*)"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input))) out.push(m[3] ?? `${m[1]}${m[2]}`);
  return out;
}

/** Thrown when the words after "/name" don't fit the command. */
export class CommandArgsError extends Error {}

/**
 * Parses what follows "/name" in the composer into option values (as text; the server checks
 * types). `key:value` pairs set options by name; other words fill the options in order, and the
 * last text option takes the rest of the line. Words that fit nowhere are an error (never dropped).
 */
export function parseCommandArgs(rest: string, options: BotCommandOptionDTO[]): Record<string, string> {
  const values: Record<string, string> = Object.create(null);
  const positional: string[] = [];
  const isOption = (name: string) => options.some((o) => o.name === name);
  for (const tok of splitCommandArgs(rest)) {
    const kv = /^([a-z0-9][a-z0-9_-]{0,31}):(.*)$/s.exec(tok);
    if (kv && isOption(kv[1])) {
      if (Object.hasOwn(values, kv[1])) throw new CommandArgsError(`"${kv[1]}" is given twice`);
      values[kv[1]] = kv[2];
    } else positional.push(tok);
  }
  const free = options.filter((o) => !Object.hasOwn(values, o.name));
  let i = 0;
  for (const o of free) {
    if (i >= positional.length) break;
    const last = o === free[free.length - 1] && o.type === 'string';
    values[o.name] = last ? positional.slice(i).join(' ') : positional[i];
    i = last ? positional.length : i + 1;
  }
  if (i < positional.length) throw new CommandArgsError(`Too many values: "${positional.slice(i).join(' ')}" doesn't fit any option`);
  return values;
}

/** "/name rest" → its parts; null when the text isn't a command line. */
export function splitCommandLine(text: string): { name: string; rest: string } | null {
  const m = /^\/([a-z0-9][a-z0-9_-]{0,31})(?:\s+([\s\S]*))?$/.exec(text.trim());
  return m ? { name: m[1], rest: m[2] ?? '' } : null;
}
