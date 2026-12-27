import { describe, expect, test } from 'bun:test';

import {
  isXuangeneProjectGroupSession,
  xuangeneProjectGroupMemberId,
  xuangeneProjectGroupSessionTitle,
} from './projectGroupSession';

const MEMBER_ID = 'ccbac319-dda8-421b-900d-126ca5bef53c';
const metadata = {
  openchamber: {
    xuangene: {
      projectGroup: { groupId: 'grp-1', memberId: MEMBER_ID, workspaceId: 'ws-1' },
    },
  },
};

const session = (title: string, meta: typeof metadata | null = metadata) => ({
  title,
  metadata: meta ?? undefined,
});

describe('xuangeneProjectGroupSessionTitle', () => {
  test('strips the old member id prefix from a project-group session', () => {
    expect(xuangeneProjectGroupSessionTitle(session(`${MEMBER_ID} [quukk项目组]开发工程师`)))
      .toBe('[quukk项目组]开发工程师');
  });

  test('leaves an already clean project-group title unchanged', () => {
    expect(xuangeneProjectGroupSessionTitle(session('[quukk项目组]开发工程师')))
      .toBe('[quukk项目组]开发工程师');
  });

  test('does not touch ordinary sessions', () => {
    expect(xuangeneProjectGroupSessionTitle(session(`${MEMBER_ID} Fix login`, null)))
      .toBe(`${MEMBER_ID} Fix login`);
  });

  test('only strips the prefix matching metadata memberId, not any uuid', () => {
    expect(xuangeneProjectGroupSessionTitle(session('11111111-1111-4111-8111-11111111111a [项目]角色')))
      .toBe('11111111-1111-4111-8111-11111111111a [项目]角色');
    expect(xuangeneProjectGroupSessionTitle(session(`${MEMBER_ID}`))).toBe(MEMBER_ID);
  });

  test('empty titles stay empty for the caller fallback', () => {
    expect(xuangeneProjectGroupSessionTitle(session(`${MEMBER_ID} `))).toBe('');
  });
});

describe('xuangeneProjectGroupMemberId', () => {
  test('reads the member id only from the project-group metadata shape', () => {
    expect(xuangeneProjectGroupMemberId(metadata)).toBe(MEMBER_ID);
    expect(xuangeneProjectGroupMemberId(undefined)).toBeNull();
    expect(xuangeneProjectGroupMemberId({ openchamber: { xuangene: { taskId: 'tsk_01' } } })).toBeNull();
    expect(xuangeneProjectGroupMemberId({ openchamber: { xuangene: { projectGroup: {} } } })).toBeNull();
  });

  test('detects a project-group session for reveal targeting', () => {
    expect(isXuangeneProjectGroupSession({ metadata })).toBe(true);
    expect(isXuangeneProjectGroupSession({ metadata: { openchamber: { work: { state: 'open' } } } })).toBe(false);
    expect(isXuangeneProjectGroupSession(null)).toBe(false);
  });
});
