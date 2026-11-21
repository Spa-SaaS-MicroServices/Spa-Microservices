import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/session';
import { pollInvoice } from './poll-invoice';

const invoice = { id: 'inv-1' };
const noSleep = () => Promise.resolve();

describe('pollInvoice', () => {
  it('returns as soon as the payment service has created the invoice', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [invoice] });
    await expect(pollInvoice({ load, sleep: noSleep })).resolves.toEqual({
      kind: 'FOUND',
      invoice,
    });
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('gives up after 30 seconds of 2-second polls (16 attempts)', async () => {
    const sleep = vi.fn(noSleep);
    const load = vi.fn().mockResolvedValue({ items: [] });
    await expect(pollInvoice({ load, sleep })).resolves.toEqual({ kind: 'TIMEOUT' });
    expect(load).toHaveBeenCalledTimes(16);
    expect(sleep).toHaveBeenCalledTimes(15);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it('keeps polling through temporary outages but stops on client errors', async () => {
    const outage = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(503, 'DEPENDENCY_UNAVAILABLE', 'down'))
      .mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED', 'slow down'))
      .mockResolvedValueOnce({ items: [invoice] });
    await expect(pollInvoice({ load: outage, sleep: noSleep })).resolves.toMatchObject({
      kind: 'FOUND',
    });

    const forbidden = new ApiError(403, 'FORBIDDEN', 'Không có quyền');
    const denied = vi.fn().mockRejectedValue(forbidden);
    await expect(pollInvoice({ load: denied, sleep: noSleep })).resolves.toEqual({
      kind: 'ERROR',
      error: forbidden,
    });
    expect(denied).toHaveBeenCalledTimes(1);
  });

  it('stops without loading again once cancelled', async () => {
    const controller = new AbortController();
    const load = vi.fn().mockImplementation(async () => {
      controller.abort();
      return { items: [] };
    });
    await expect(pollInvoice({ load, sleep: noSleep, signal: controller.signal })).resolves.toEqual(
      { kind: 'CANCELLED' },
    );
    expect(load).toHaveBeenCalledTimes(1);
  });
});
