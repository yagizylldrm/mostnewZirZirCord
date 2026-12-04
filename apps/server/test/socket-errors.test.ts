import { afterEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { HttpError } from '../src/lib/errors';
import { toAckError } from '../src/realtime/io';

afterEach(() => vi.restoreAllMocks());

describe('socket ack errors', () => {
  it('logs the event name and the Prisma error code for unexpected failures', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = new Prisma.PrismaClientKnownRequestError('No record was found for an update.', {
      code: 'P2025',
      clientVersion: Prisma.prismaVersion.client,
      meta: { modelName: 'SessionMember' },
    });
    expect(toAckError(err, 'session:enter')).toEqual({ ok: false, error: 'internal', message: 'Something went wrong' });
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0][0]);
    expect(line).toContain('session:enter');
    expect(line).toContain('P2025');
    expect(line).toContain('SessionMember');
  });

  it('passes expected errors through without logging', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(toAckError(new HttpError(404, 'not_found', 'Session not found'), 'session:exit')).toEqual({
      ok: false,
      error: 'not_found',
      message: 'Session not found',
    });
    expect(log).not.toHaveBeenCalled();
  });
});
