import { afterEach, describe, expect, test } from 'bun:test';

import { errorKey, joinSentences, noteFor, panelLocale, setPanelLocale, t } from './i18n.ts';

afterEach(() => { setPanelLocale('zh-CN'); });

describe('joinSentences', () => {
  test('中文句子没有句号时补一个，英文已有句号只加空格', () => {
    expect(joinSentences('没能在这个目录建出会话。重试，或换一个目录', '任务已放回待办。'))
      .toBe('没能在这个目录建出会话。重试，或换一个目录。任务已放回待办。');
    expect(joinSentences('Could not create a session. Try again.', 'The task went back to the queue.'))
      .toBe('Could not create a session. Try again. The task went back to the queue.');
  });
});

describe('errorKey', () => {
  test('version-mismatch 两档：全新安装不提「回滚」', () => {
    expect(errorKey('version-mismatch', 'install')).toBe('err.version-mismatch.install');
    expect(errorKey('version-mismatch', 'update')).toBe('err.version-mismatch.update');
    const install = t('err.version-mismatch.install');
    const update = t('err.version-mismatch.update');
    expect(install.includes('回滚')).toBe(false);
    expect(update.includes('回滚')).toBe(true);
  });

  test('release-check-failed 两档仍然分开', () => {
    expect(errorKey('release-check-failed', 'install')).toBe('err.release-check-failed.install');
    expect(errorKey('release-check-failed', 'update')).toBe('err.release-check-failed.update');
  });

  test('未知码给 null，由调用方决定兜底', () => {
    expect(errorKey('something-new')).toBe(null);
    expect(errorKey(null)).toBe(null);
  });

  test('升级失败：超时与重启失败各有文案，CLI 自己的失败码不映射', () => {
    expect(errorKey('cli-update-timeout')).toBe('err.cli-update-timeout');
    expect(errorKey('cli-updated-daemon-down')).toBe('err.cli-updated-daemon-down');
    expect(errorKey('cli-update-failed')).toBe(null);
  });
});

describe('setPanelLocale', () => {
  test('只在语言真的变了时返回 true', () => {
    expect(setPanelLocale('zh-CN')).toBe(false);
    expect(setPanelLocale('en-US')).toBe(true);
    expect(setPanelLocale('en')).toBe(false);
    expect(panelLocale()).toBe('en');
  });

  test('英文与中文的同一句话不同（否则翻译等于没接上）', () => {
    const zh = t('job.recoveryFailed');
    expect(setPanelLocale('en')).toBe(true);
    expect(t('job.recoveryFailed')).not.toBe(zh);
    expect(t('job.recoveryFailed').length).toBeGreaterThan(20);
  });

  test('未知语言退回中文，不抛异常', () => {
    expect(setPanelLocale('')).toBe(false);
    expect(panelLocale()).toBe('zh-CN');
  });

  test('回滚失败与恢复失败是两个事实，各自有文案', () => {
    expect(t('job.recoveryFailed')).toContain('已还原');
    expect(t('job.rollbackFailed')).toContain('恢复失败');
    expect(t('job.rollbackAndRecoveryFailed')).toContain('可能未恢复');
  });

  test('定稿文案逐字：建会话失败那行、任务不在本机', () => {
    expect(t('tasks.createFailedReason', { reason: 'R' })).toBe('建会话失败，也没能放回：R');
    expect(t('tasks.openSessionFailed')).toBe('会话没打开，稍后再试');
    expect(t('tasks.openSessionNotFound')).toBe('找不到这个会话，可能已删除或属于其他运行环境');
    expect(t('tasks.action.openingSession')).toBe('正在打开…');
    expect(t('handoff.taskGone')).toBe('这个任务已经不在当前机器上了，刷新一下');
    expect(t('handoff.conflictStopped')).toBe('工作流已停止，这个任务不用再接手了');
    expect(t('handoff.conflictRunning')).toContain('运行中');
  });

  test('note → 文案映射：回滚类替换原 code 文案，daemon 恢复类追加', () => {
    expect(noteFor('daemon-recovery-failed')).toEqual({ key: 'job.recoveryFailed', replacesReason: false });
    expect(noteFor('rollback-failed')?.replacesReason).toBe(true);
    expect(noteFor('rollback-and-recovery-failed')?.replacesReason).toBe(true);
    expect(noteFor('record-not-written')?.replacesReason).toBe(true);
    expect(noteFor('something-else')).toBe(null);
    expect(noteFor(null)).toBe(null);
  });

  test('占位符按传入值替换，缺值保留占位符', () => {
    expect(t('err.code', { code: 'busy' })).toContain('busy');
    expect(t('toast.withDetail', { message: 'M', detail: 'D' })).toContain('M');
  });

  test('打开会话的新文案中英齐全', () => {
    for (const key of ['tasks.openSessionNotFound', 'tasks.action.openingSession'] as const) {
      const zh = t(key);
      expect(zh.length).toBeGreaterThan(0);
      expect(setPanelLocale('en')).toBe(true);
      expect(t(key)).not.toBe(zh);
      expect(t(key).length).toBeGreaterThan(0);
      expect(setPanelLocale('zh-CN')).toBe(true);
    }
  });

  test('已完成会话标签与状态行中英齐全', () => {
    expect(t('tasks.completedTag')).toBe('已完成');
    expect(t('tasks.sessionWorking')).toBe('会话处理中');
    for (const key of ['tasks.completedTag', 'tasks.sessionWorking'] as const) {
      const zh = t(key);
      expect(setPanelLocale('en')).toBe(true);
      expect(t(key)).not.toBe(zh);
      expect(t(key).length).toBeGreaterThan(0);
      expect(setPanelLocale('zh-CN')).toBe(true);
    }
  });

  test('项目与工作空间标签中英齐全，且两种语言不是同一句', () => {
    for (const key of ['tasks.noProject', 'tasks.untitledProject', 'tasks.projectGroup', 'tasks.workspacePrefix', 'tasks.workspaceUntitled'] as const) {
      const zh = t(key, { name: 'N' });
      expect(setPanelLocale('en')).toBe(true);
      expect(t(key, { name: 'N' })).not.toBe(zh);
      expect(setPanelLocale('zh-CN')).toBe(true);
    }
  });

  test('目录下拉的三种说明中英各有独立文案', () => {
    for (const key of ['handoff.projectsEmpty', 'handoff.projectsError'] as const) {
      const zh = t(key);
      expect(zh.length).toBeGreaterThan(10);
      expect(setPanelLocale('en')).toBe(true);
      expect(t(key)).not.toBe(zh);
      expect(t(key).length).toBeGreaterThan(10);
      expect(setPanelLocale('zh-CN')).toBe(true);
    }
    expect(t('handoff.directoryUsed', { path: 'P' })).toBe('P（上次用过）');
    expect(setPanelLocale('en')).toBe(true);
    expect(t('handoff.directoryUsed', { path: 'P' })).toBe('P (used last time)');
  });

  test('CLI 设置区的文案中英齐全，且两种语言不是同一句', () => {
    const keys = [
      'action.settings', 'settings.region', 'settings.savedHint', 'autoUpdate.why', 'autostart.why',
      'consequence.autoUpdateOff', 'consequence.autostartOff', 'consequence.autostartUnavailable',
      'autoUpdate.label', 'autoUpdate.unsupported', 'autoUpdate.toastFailed',
    ] as const;
    for (const key of keys) {
      const zh = t(key, { reason: 'R' });
      expect(zh.length).toBeGreaterThan(0);
      expect(setPanelLocale('en')).toBe(true);
      expect(t(key, { reason: 'R' })).not.toBe(zh);
      expect(setPanelLocale('zh-CN')).toBe(true);
    }
  });

  test('运行中卡片的文案中英齐全，运行链接已改名', () => {
    const keys = [
      'tasks.runningFor', 'tasks.runActivity', 'tasks.byRuntime', 'tasks.viewRun', 'tasks.viewRunHint',
      'time.started', 'time.durationMinutes', 'time.durationHours', 'time.durationDays',
    ] as const;
    for (const key of keys) {
      const values = { duration: 'D', ago: 'A', name: 'N', path: 'P', n: 1 };
      const zh = t(key, values);
      expect(zh.length).toBeGreaterThan(0);
      expect(setPanelLocale('en')).toBe(true);
      expect(t(key, values)).not.toBe(zh);
      expect(setPanelLocale('zh-CN')).toBe(true);
    }
    expect(t('tasks.viewRun')).toBe('在璇玑平台查看运行 ↗');
    expect(t('tasks.runningFor', { duration: '12 分钟' })).toBe('已运行 12 分钟');
  });

  test('项目组工作台文案中英齐全', () => {
    const keys = [
      'group.invitesTitle', 'group.bindingsTitle', 'group.join', 'group.rejoin', 'group.openSession',
      'group.joinTitle', 'group.rejoinTitle', 'group.confirm', 'group.retryBind', 'group.loading',
      'group.loadFailed', 'group.invalidInvite', 'group.done',
    ] as const;
    for (const key of keys) {
      const zh = t(key);
      expect(zh.length).toBeGreaterThan(0);
      expect(setPanelLocale('en')).toBe(true);
      expect(t(key)).not.toBe(zh);
      expect(t(key).length).toBeGreaterThan(0);
      expect(setPanelLocale('zh-CN')).toBe(true);
    }
  });

  test('空间邀请文案中英齐全，且两种语言不是同一句', () => {
    const keys = [
      'wsinvite.title', 'wsinvite.accept', 'wsinvite.decline', 'wsinvite.invitedTitle',
      'wsinvite.role.owner', 'wsinvite.role.admin', 'wsinvite.role.member',
      'wsinvite.expiry.expiringSoon', 'wsinvite.expiry.withinHour', 'wsinvite.expiry.hours',
      'wsinvite.expiry.tomorrow', 'wsinvite.expiry.days',
      'wsinvite.toast.accepted', 'wsinvite.toast.declined', 'wsinvite.toast.alreadyMember',
      'wsinvite.toast.gone', 'wsinvite.toast.failed',
    ] as const;
    for (const key of keys) {
      const values = { inviter: 'I', count: 2, name: 'N' };
      const zh = t(key, values);
      expect(zh.length).toBeGreaterThan(0);
      expect(setPanelLocale('en')).toBe(true);
      expect(t(key, values)).not.toBe(zh);
      expect(t(key, values).length).toBeGreaterThan(0);
      expect(setPanelLocale('zh-CN')).toBe(true);
    }
  });
});
