import { describe, expect, it } from 'vitest';
import { adjacentChannel, quickMatches } from '../src/lib/navigation';

const ids = ['a', 'b', 'c'];

describe('adjacentChannel', () => {
  it('steps and wraps around', () => {
    expect(adjacentChannel(ids, 'a', 1)).toBe('b');
    expect(adjacentChannel(ids, 'a', -1)).toBe('c');
    expect(adjacentChannel(ids, 'c', 1)).toBe('a');
  });
  it('starts from an end when no listed channel is open', () => {
    expect(adjacentChannel(ids, undefined, 1)).toBe('a');
    expect(adjacentChannel(ids, undefined, -1)).toBe('c');
  });
  it('can skip to the next channel that passes a filter', () => {
    expect(adjacentChannel(ids, 'a', 1, (id) => id === 'c')).toBe('c');
    expect(adjacentChannel(ids, 'a', 1, () => false)).toBeNull();
    expect(adjacentChannel([], 'a', 1)).toBeNull();
  });
});

describe('quickMatches', () => {
  const items = [
    { name: 'general', hint: 'Oyun' },
    { name: 'gaming', hint: 'Okul' },
    { name: 'Müzik', hint: 'Oyun' },
    { name: 'off-topic-gen', hint: 'Okul' },
  ];
  const names = (q: string) => quickMatches(items, q).map((i) => i.name);
  it('returns everything for an empty query', () => expect(names('  ')).toHaveLength(4));
  it('puts names that start with the query first', () => expect(names('gen')).toEqual(['general', 'off-topic-gen']));
  it('ignores case and can narrow by server name', () => {
    expect(names('MÜZ')).toEqual(['Müzik']);
    expect(names('gam okul')).toEqual(['gaming']);
  });
});
