import { z } from 'zod';

import type { Metadata, Session } from '@/lib/opencode/model';

const projectGroupSchema = z.object({
  openchamber: z.object({
    xuangene: z.object({
      projectGroup: z.object({
        memberId: z.string().min(1),
      }),
    }),
  }),
});

export const xuangeneProjectGroupMemberId = (metadata: Metadata | undefined): string | null => {
  const parsed = projectGroupSchema.safeParse(metadata);
  return parsed.success ? parsed.data.openchamber.xuangene.projectGroup.memberId : null;
};

export const isXuangeneProjectGroupSession = (session: Pick<Session, 'metadata'> | null | undefined): boolean => (
  xuangeneProjectGroupMemberId(session?.metadata) !== null
);

/** Old project-group sessions stored the member id as their title prefix. */
export const xuangeneProjectGroupSessionTitle = (session: Pick<Session, 'title' | 'metadata'>): string => {
  const memberId = xuangeneProjectGroupMemberId(session.metadata);
  if (!memberId) return session.title;
  const prefix = `${memberId} `;
  return session.title.startsWith(prefix) ? session.title.slice(prefix.length).trim() : session.title;
};
