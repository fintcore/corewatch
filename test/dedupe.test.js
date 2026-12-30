import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeduper } from '../src/core/dedupe.js';

const event = (value, fn = 'render') => ({
  level: 'error',
  message: `TypeError: ${value}`,
  exception: { type: 'TypeError', value, stack: [{ function: fn, filename: 'app.js', lineno: 1 }] },
});

describe('createDeduper', () => {
  it('drops an identical event', () => {
    const dedupe = createDeduper();
    expect(dedupe.isDuplicate(event('x'))).toBe(false);
    expect(dedupe.isDuplicate(event('x'))).toBe(true);
  });

  it('keeps events that differ in value or top frames', () => {
    const dedupe = createDeduper();
    expect(dedupe.isDuplicate(event('x'))).toBe(false);
    expect(dedupe.isDuplicate(event('y'))).toBe(false);
    expect(dedupe.isDuplicate(event('x', 'other'))).toBe(false);
  });

  it('forgets a signature after 30 newer distinct events', () => {
    const dedupe = createDeduper();
    dedupe.isDuplicate(event('first'));
    for (let i = 0; i < 30; i += 1) dedupe.isDuplicate(event(`e${i}`));

    expect(dedupe.isDuplicate(event('first'))).toBe(false);
  });

  it('treats the same Error object as one occurrence even if the extra differs', () => {
    const dedupe = createDeduper();
    const error = new Error('x');
    expect(dedupe.isDuplicate(event('x'), { error, extra: { a: 1 } })).toBe(false);
    expect(dedupe.isDuplicate(event('x'), { error, extra: { b: 2 } })).toBe(true);
  });

  it('limits the variants of one event with ever-changing extra', () => {
    const dedupe = createDeduper();
    const results = Array.from({ length: 26 }, (_, i) => dedupe.isDuplicate(event('x'), { extra: { step: String.fromCharCode(97 + i) } }));
    expect(results.filter((duplicate) => !duplicate)).toHaveLength(5);
  });

  it('groups the same event when only the ids of its extra change', () => {
    const dedupe = createDeduper();
    const failed = (id, path = '/clients') => dedupe.isDuplicate(event('403'), {
      extra: { id, url: `${path}/${id}/balance`, request: `a${id}f-9b2c`, at: new Date(1798600000000 + id).toISOString(), byId: { [`k${id}`]: id } },
    });
    expect(Array.from({ length: 30 }, (_, i) => failed(5000 + i)).filter((duplicate) => !duplicate)).toHaveLength(1);
    expect(failed(1, '/cards')).toBe(false); // another endpoint is another event
  });

  it('keeps events whose status or code differ, even with other ids', () => {
    const cases = [
      (value) => ({ status: value }),
      (value) => ({ code: `E${value}` }),
      (value) => ({ response: { status_code: String(value) } }),
      (value) => ({ httpStatus: value }),
      (value) => ({ errorCode: value }),
    ];
    cases.forEach((extra) => {
      const dedupe = createDeduper();
      const failed = (value, id) => dedupe.isDuplicate(event('Request failed'), { extra: { id, ...extra(value) } });
      expect(failed(403, 1)).toBe(false);
      expect(failed(500, 2)).toBe(false);
      expect(failed(403, 3)).toBe(true);
      expect(failed(500, 4)).toBe(true);
    });
  });

  it('still ignores the numbers of other fields that end in code or status', () => {
    const dedupe = createDeduper();
    expect(dedupe.isDuplicate(event('x'), { extra: { zipCode: 11000, orderStatus: 1 } })).toBe(false);
    expect(dedupe.isDuplicate(event('x'), { extra: { zipCode: 44100, orderStatus: 2 } })).toBe(true);
  });

  describe('window', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('reports the count when it closes and then accepts the event again', () => {
      const onRepeat = vi.fn();
      const dedupe = createDeduper({ windowMs: 1000, onRepeat });
      for (let i = 0; i < 3; i += 1) dedupe.isDuplicate({ ...event('x'), eventId: `e${i}` });
      expect(onRepeat).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1000);
      expect(onRepeat).toHaveBeenCalledOnce();
      expect(onRepeat.mock.calls[0][1]).toMatchObject({ occurrences: 3, firstEventId: 'e0' });
      expect(dedupe.isDuplicate(event('x'))).toBe(false);
    });

    it('waits longer each time while the same event keeps repeating', () => {
      let reports = 0;
      let sent = 0;
      const dedupe = createDeduper({ onRepeat: () => { reports += 1; } });
      const loop = (minutes) => {
        for (let i = 0; i < minutes * 60; i += 1) {
          if (!dedupe.isDuplicate(event('x'))) sent += 1;
          vi.advanceTimersByTime(1000);
        }
      };

      loop(10); // windows of 1, 2, 4 and 8 minutes
      expect([sent, reports]).toEqual([4, 3]);
      loop(50); // then 10 minutes at most
      expect(sent + reports).toBeLessThan(20);

      vi.advanceTimersByTime(20 * 60000); // quiet: back to one minute
      sent = 0;
      reports = 0;
      loop(1);
      expect([sent, reports]).toEqual([1, 1]);
    });

    it('waits longer too when the event comes back after each window', () => {
      const onRepeat = vi.fn();
      const dedupe = createDeduper({ onRepeat });
      let sent = 0;
      for (let i = 0; i < 30; i += 1) { // every 2 minutes for an hour
        if (!dedupe.isDuplicate(event('x'))) sent += 1;
        vi.advanceTimersByTime(2 * 60000);
      }
      expect(sent + onRepeat.mock.calls.length).toBeLessThanOrEqual(15);

      vi.advanceTimersByTime(20 * 60000); // quiet: back to one minute
      expect(dedupe.isDuplicate(event('x'))).toBe(false);
      vi.advanceTimersByTime(61000);
      expect(dedupe.isDuplicate(event('x'))).toBe(false);
    });

    it('counts every repeat exactly once', () => {
      let total = 0;
      const dedupe = createDeduper({ onRepeat: (_, { occurrences }) => { total += occurrences - 1; } });
      for (let i = 0; i < 900; i += 1) {
        if (!dedupe.isDuplicate(event('x'))) total += 1;
        vi.advanceTimersByTime(1000);
      }
      dedupe.flush();
      expect(total).toBe(900);
    });

    it('stays quiet when nothing was repeated', () => {
      const onRepeat = vi.fn();
      const dedupe = createDeduper({ windowMs: 1000, onRepeat });
      dedupe.isDuplicate(event('x'));
      vi.advanceTimersByTime(5000);
      dedupe.flush();
      expect(onRepeat).not.toHaveBeenCalled();
    });
  });
});
