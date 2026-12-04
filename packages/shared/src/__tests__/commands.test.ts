import { describe, expect, it } from 'vitest';
import { CommandArgsError, parseCommandArgs, splitCommandLine } from '../commands';
import { invokeCommandSchema, setBotCommandsSchema } from '../schemas';

const opts = [
  { name: 'sides', description: 'd', type: 'integer' as const, required: false },
  { name: 'label', description: 'd', type: 'string' as const, required: false },
];

describe('slash command parsing', () => {
  it('splits the command line', () => {
    expect(splitCommandLine('/roll 20 big one')).toEqual({ name: 'roll', rest: '20 big one' });
    expect(splitCommandLine('/ping')).toEqual({ name: 'ping', rest: '' });
    expect(splitCommandLine('not a command')).toBeNull();
    expect(splitCommandLine('/Bad')).toBeNull();
  });

  it('fills options by name or in order; the last text option takes the rest', () => {
    expect({ ...parseCommandArgs('20 big one', opts) }).toEqual({ sides: '20', label: 'big one' });
    expect({ ...parseCommandArgs('label:"a b" 12', opts) }).toEqual({ label: 'a b', sides: '12' });
    expect({ ...parseCommandArgs('', opts) }).toEqual({});
  });

  it('never drops words: surplus or repeated values are errors', () => {
    const intOnly = [opts[0]];
    expect(() => parseCommandArgs('20 unexpected:1', intOnly)).toThrow(CommandArgsError);
    expect(() => parseCommandArgs('sides:1 sides:2', intOnly)).toThrow(CommandArgsError);
    const proto = [{ name: 'constructor', description: 'd', type: 'string' as const, required: false }];
    expect(parseCommandArgs('hello', proto).constructor).toBe('hello');
  });

  it('command lists: unique names, required options first, limits', () => {
    const ok = { commands: [{ name: 'roll', description: 'Roll', options: [{ name: 'n', description: 'x', type: 'integer', required: true }] }] };
    expect(setBotCommandsSchema.safeParse(ok).success).toBe(true);
    expect(setBotCommandsSchema.safeParse({ commands: [ok.commands[0], ok.commands[0]] }).success).toBe(false);
    const order = { commands: [{ name: 'x', description: 'x', options: [{ name: 'a', description: 'a', type: 'string' }, { name: 'b', description: 'b', type: 'string', required: true }] }] };
    expect(setBotCommandsSchema.safeParse(order).success).toBe(false);
    expect(setBotCommandsSchema.safeParse({ commands: Array.from({ length: 26 }, (_, i) => ({ name: `c${i}`, description: 'd' })) }).success).toBe(false);
    expect(invokeCommandSchema.safeParse({ botId: 'nope', name: 'x' }).success).toBe(false);
  });
});
