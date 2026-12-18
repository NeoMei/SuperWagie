import { expect, spyOn, test } from 'bun:test';
import { captureFeatureCounter, startFeatureCounts } from './featureUsage';

test('counts complete visible intervals once and excludes time in the background', () => {
  const seconds: number[] = [];
  const now = spyOn(performance, 'now');
  const current = startFeatureCounts(async events => {
    for (const event of events) if (event.name === 'app_foreground') seconds.push(event.seconds);
    return true;
  });
  try {
    now.mockReturnValue(1000);
    current.visibility(true);
    now.mockReturnValue(3000);
    current.visibility(true);
    current.visibility(false);
    current.visibility(false);
    now.mockReturnValue(50000);
    current.visibility(true);
    now.mockReturnValue(55500);
    current.visibility(false);
    expect(seconds).toEqual([]);
    current.flush();
    expect(seconds).toEqual([2, 5]);
  } finally {
    now.mockRestore();
    current.stop();
  }
});

test('one batch at a time, at most a hundred events in memory and no events from a previous login', async () => {
  const sizes: number[] = [];
  const previous = startFeatureCounts(async () => { throw new Error('Old scope'); });
  const stale = captureFeatureCounter();
  stale?.('session_created');
  previous.stop();
  const current = startFeatureCounts(async (events) => {
    sizes.push(events.length);
    return true;
  });
  try {
    stale?.('message_sent');
    previous.flush();
    current.flush();
    expect(sizes).toEqual([]);
    const count = captureFeatureCounter();
    for (let i = 0; i < 130; i++) count?.('message_sent');
    expect(sizes).toEqual([]);
    for (let i = 0; i < 6; i++) {
      current.flush();
      current.flush();
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    expect(sizes).toEqual([20, 20, 20, 20, 20]);
  } finally {
    current.stop();
  }
  expect(captureFeatureCounter()).toBeUndefined();
});

test('a failed batch does not trigger an immediate retry on page hide', async () => {
  let calls = 0;
  const current = startFeatureCounts(async () => {
    calls++;
    throw new Error('Offline');
  });
  try {
    captureFeatureCounter()?.('session_created');
    current.flush();
    await new Promise(resolve => setTimeout(resolve, 0));
    captureFeatureCounter()?.('model_switched');
    current.flush();
    expect(calls).toBe(1);
  } finally {
    current.stop();
  }
});
