export interface SkillDeletionLocation {
  scope: 'user' | 'project';
  source: 'opencode' | 'claude' | 'agents';
  installationId?: string | undefined;
}

export function assertValidSkillFolderName(skillName: string): void;

export function selectedSkillDirectory(
  location: SkillDeletionLocation,
  name: string,
  project: string | null | undefined,
  config: string,
): string | null;

export function defaultSkillDeletionDirectory(
  name: string,
  project: string | null | undefined,
  location: SkillDeletionLocation,
  config: string,
): string;
