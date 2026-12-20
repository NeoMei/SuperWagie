import { describe, expect, test } from 'bun:test';
import { computeZoneDropTargets, hitTestZoneDropTargets } from './zoneDropTargets';

describe('zone drop targets', () => {
  test('with nothing beside the chat, edge strips stop above the bottom band, which spans the chat', () => {
    const row = { left: 300, top: 50, width: 1400, height: 800 };
    const targets = computeZoneDropTargets(row, row, { left: false, right: false });
    expect(targets.left).toEqual({ left: 300, top: 50, width: 280, height: 560 });
    expect(targets.right).toEqual({ left: 1420, top: 50, width: 280, height: 560 });
    expect(targets.bottom).toEqual({ left: 300, top: 610, width: 1400, height: 240 });
  });

  test('an open bottom zone is the whole bottom target, and edge strips stop above it', () => {
    const row = { left: 300, top: 50, width: 1400, height: 800 };
    const bottomZone = { left: 300, top: 530, width: 1400, height: 320 };
    const targets = computeZoneDropTargets(row, row, { left: false, right: false }, bottomZone);
    expect(targets.bottom).toEqual({ left: 300, top: 530, width: 1400, height: 320 });
    expect(targets.left.height).toBe(480);
    expect(targets.right.height).toBe(480);
  });

  test('open side panels take their full height', () => {
    // Left zone 540 px, chat column 800 px (with a bottom zone), the work-status card's 480 px column.
    const row = { left: 0, top: 50, width: 1820, height: 800 };
    const chatColumn = { left: 540, top: 50, width: 800, height: 800 };
    const bottomZone = { left: 540, top: 530, width: 800, height: 320 };
    const targets = computeZoneDropTargets(row, chatColumn, { left: true, right: true }, bottomZone);
    expect(targets.left).toEqual({ left: 0, top: 50, width: 540, height: 800 });
    expect(targets.right).toEqual({ left: 1340, top: 50, width: 480, height: 800 });
    expect(targets.bottom).toEqual({ left: 540, top: 530, width: 800, height: 320 });
  });

  test('a closed right gutter leaves a visible drop strip over the chat', () => {
    const row = { left: 280, top: 40, width: 1500, height: 800 };
    const chat = { ...row, left: 920, width: 854 };
    const targets = computeZoneDropTargets(row, chat, { left: true, right: false });
    expect(targets.right.width).toBeGreaterThan(190);
    expect(hitTestZoneDropTargets(targets, { x: 1680, y: 220 })).toBe('right');
    expect(hitTestZoneDropTargets(targets, { x: 1680, y: 820 })).toBe('bottom');
  });

  test('targets never overlap, so the pointer picks exactly one', () => {
    const row = { left: 300, top: 50, width: 1400, height: 800 };
    const targets = computeZoneDropTargets(row, row, { left: false, right: false });
    expect(hitTestZoneDropTargets(targets, { x: 310, y: 800 })).toBe('bottom');
    expect(hitTestZoneDropTargets(targets, { x: 310, y: 300 })).toBe('left');
    expect(hitTestZoneDropTargets(targets, { x: 1600, y: 100 })).toBe('right');
    expect(hitTestZoneDropTargets(targets, { x: 900, y: 200 })).toBeNull();
  });
});
