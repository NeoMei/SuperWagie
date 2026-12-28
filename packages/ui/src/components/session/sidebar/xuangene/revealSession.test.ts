import { describe, expect, test } from 'bun:test';

import { parseXuangeneTasks } from './xuangeneSidebarModel';
import {
  getXuangeneReveal, revealXuangeneSession, subscribeXuangeneReveal, xuangeneRevealTarget,
} from './revealSession';

type RawTask = {
  taskId: string;
  sessionId: string;
  directory: string;
  createdAt?: string;
  completedAt?: string;
};

type TasksPayload = {
  daemon?: { status: string };
  pending?: RawTask[];
  running?: RawTask[];
  completed?: RawTask[];
};

const envelope = (payload: TasksPayload): string => JSON.stringify({ ok: true, payload });

const section = parseXuangeneTasks(envelope({
  daemon: { status: 'online' },
  running: [
    { taskId: 'tsk_run', sessionId: 'ses_run', directory: 'D:\\work\\t6', createdAt: '2026-12-02T00:00:00Z' },
  ],
  completed: [
    { taskId: 'tsk_done', sessionId: 'ses_done', directory: 'D:\\work\\t5', completedAt: '2026-12-02T01:00:00Z' },
  ],
}));

describe('revealXuangeneSession', () => {
  test('每次请求都换一个序号，并通知订阅者', () => {
    const seen: number[] = [];
    const off = subscribeXuangeneReveal(() => {
      const request = getXuangeneReveal();
      if (request) seen.push(request.seq);
    });
    revealXuangeneSession('ses_a');
    revealXuangeneSession('ses_a');
    off();

    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(seen[0] + 1);
    expect(getXuangeneReveal()?.sessionId).toBe('ses_a');
  });

  test('取消订阅后不再通知', () => {
    let calls = 0;
    const off = subscribeXuangeneReveal(() => { calls += 1; });
    off();
    revealXuangeneSession('ses_b');
    expect(calls).toBe(0);
  });
});

describe('xuangeneRevealTarget', () => {
  test('按会话编号找到运行中的任务，给出行键与文件夹键', () => {
    expect(xuangeneRevealTarget(section, 'ses_run')).toEqual({
      taskId: 'tsk_run',
      rowKey: 'xuangene:task:tsk_run',
      folderKey: 'xuangene:folder:d:/work/t6',
    });
  });

  test('已完成的任务也能定位', () => {
    expect(xuangeneRevealTarget(section, 'ses_done')?.rowKey).toBe('xuangene:task:tsk_done');
  });

  test('会话不属于任何任务时没有目标', () => {
    expect(xuangeneRevealTarget(section, 'ses_unknown')).toBeNull();
    expect(xuangeneRevealTarget(null, 'ses_run')).toBeNull();
  });

  test('没有任务时会话按目录定位到璇玑文件夹里的会话行', () => {
    expect(xuangeneRevealTarget(section, 'ses_local', { directory: 'd:\\work\\T6\\', projectGroup: false })).toEqual({
      sessionId: 'ses_local',
      rowKey: 'xuangene:folder:d:/work/t6:session:ses_local',
      folderKey: 'xuangene:folder:d:/work/t6',
    });
    expect(xuangeneRevealTarget(section, 'ses_group', { directory: 'D:\\work\\PG\\', projectGroup: true })).toEqual({
      sessionId: 'ses_group',
      rowKey: 'xuangene:folder:d:/work/pg:session:ses_group',
      folderKey: 'xuangene:folder:d:/work/pg',
    });
  });

  test('目录缺失、为空或既没有任务文件夹也不是项目组会话时没有目标', () => {
    expect(xuangeneRevealTarget(section, 'ses_group', { directory: null, projectGroup: true })).toBeNull();
    expect(xuangeneRevealTarget(section, 'ses_group', { directory: '   ', projectGroup: true })).toBeNull();
    expect(xuangeneRevealTarget(section, 'ses_plain', { directory: 'D:\\work\\plain' })).toBeNull();
  });

  test('任务与会话目录同时匹配时任务优先', () => {
    expect(xuangeneRevealTarget(section, 'ses_run', { directory: 'D:\\work\\t6', projectGroup: true })).toEqual({
      taskId: 'tsk_run',
      rowKey: 'xuangene:task:tsk_run',
      folderKey: 'xuangene:folder:d:/work/t6',
    });
  });

  test('消息态与待办里的任务都不定位', () => {
    expect(xuangeneRevealTarget({ kind: 'message', total: 0, messageId: 'empty' }, 'ses_run')).toBeNull();
    const pendingOnly = parseXuangeneTasks(envelope({
      daemon: { status: 'online' },
      pending: [{ taskId: 'tsk_p', sessionId: 'ses_p', directory: 'D:\\work\\t4', createdAt: '2026-12-02T00:00:00Z' }],
    }));
    expect(xuangeneRevealTarget(pendingOnly, 'ses_p')).toBeNull();
  });
});
