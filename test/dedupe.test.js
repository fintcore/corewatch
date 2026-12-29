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
    const results = Array.from({ length: 50 }, (_, i) => dedupe.isDuplicate(event('x'), { extra: { i } }));
    expect(results.filter((duplicate) => !duplicate)).toHaveLength(10);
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
