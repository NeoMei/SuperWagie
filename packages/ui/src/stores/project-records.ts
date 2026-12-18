import { z } from 'zod';
import type { ProjectEntry } from '@/lib/api/types';
import { createProjectIdFromPath } from '@/lib/projectId';

const HEX_COLOR_PATTERN = /^#(?:[\da-fA-F]{3}|[\da-fA-F]{6})$/;
const nonEmptyTrimmed = z.string().transform((value) => value.trim()).pipe(z.string().min(1));
const finiteNonNegative = z.number().refine((value) => Number.isFinite(value) && value >= 0);

export const normalizeDefaultModel = (value: string | null | undefined): string | undefined => {
  if (!value) return undefined;
  const trimmed = value.trim();
  const separatorIndex = trimmed.indexOf('/');
  if (separatorIndex <= 0 || separatorIndex >= trimmed.length - 1) return undefined;
  return trimmed;
};

export const normalizeIconBackground = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const trimmed = value.trim();
  return HEX_COLOR_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null;
};

const projectRecordSchema = z.object({
  path: nonEmptyTrimmed,
  membershipVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional().catch(undefined),
  label: nonEmptyTrimmed.optional().catch(undefined),
  icon: nonEmptyTrimmed.optional().catch(undefined),
  iconImage: z.union([
    z.null(),
    z.object({
      mime: nonEmptyTrimmed,
      updatedAt: z.number().refine(Number.isFinite).transform((value) => Math.max(0, Math.round(value))).pipe(z.number().positive()),
      source: z.enum(['custom', 'auto']),
    }),
  ]).optional().catch(undefined),
  color: nonEmptyTrimmed.optional().catch(undefined),
  defaultAgent: nonEmptyTrimmed.optional().catch(undefined),
  defaultModel: z.string().transform((value) => normalizeDefaultModel(value)).optional().catch(undefined),
  defaultVariant: nonEmptyTrimmed.optional().catch(undefined),
  iconBackground: z.union([
    z.null(),
    z.string().transform((value) => value.trim()).pipe(z.string().regex(HEX_COLOR_PATTERN)).transform((value) => value.toLowerCase()),
  ]).optional().catch(undefined),
  addedAt: finiteNonNegative.optional().catch(undefined),
  lastOpenedAt: finiteNonNegative.optional().catch(undefined),
  sidebarCollapsed: z.boolean().optional().catch(undefined),
});

type ParsedProjectRecord = z.infer<typeof projectRecordSchema>;

const legacyAutoProjectLabel = (derivedLabel: string): string => (
  derivedLabel.replace(/[-_]/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase())
);

const buildProjectEntries = (
  records: ReadonlyArray<ParsedProjectRecord | null>,
  normalizePath: (path: string) => string,
  deriveLabel: (path: string) => string,
): ProjectEntry[] => {
  const result: ProjectEntry[] = [];
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();

  for (const record of records) {
    if (!record) continue;
    const path = normalizePath(record.path);
    if (!path) continue;
    const id = createProjectIdFromPath(path);
    if (!id || seenIds.has(id) || seenPaths.has(path)) continue;
    seenIds.add(id);
    seenPaths.add(path);

    const project: ProjectEntry = { id, path };
    if (record.membershipVersion !== undefined) {
      project.membershipVersion = record.membershipVersion;
    }
    if (record.label) {
      const derivedLabel = deriveLabel(path);
      project.label = record.label === legacyAutoProjectLabel(derivedLabel)
        ? derivedLabel
        : record.label;
    }
    if (record.icon) project.icon = record.icon;
    if (record.iconImage !== undefined) project.iconImage = record.iconImage;
    if (record.color) project.color = record.color;
    if (record.defaultAgent) project.defaultAgent = record.defaultAgent;
    if (record.defaultModel) {
      project.defaultModel = record.defaultModel;
      if (record.defaultVariant) project.defaultVariant = record.defaultVariant;
    }
    if (record.iconBackground !== undefined) project.iconBackground = record.iconBackground;
    if (record.addedAt !== undefined) project.addedAt = record.addedAt;
    if (record.lastOpenedAt !== undefined) project.lastOpenedAt = record.lastOpenedAt;
    if (record.sidebarCollapsed !== undefined) project.sidebarCollapsed = record.sidebarCollapsed;
    result.push(project);
  }
  return result;
};

export const sanitizeProjectRecords = (
  value: ReadonlyArray<Partial<ProjectEntry>>,
  normalizePath: (path: string) => string,
  deriveLabel: (path: string) => string,
): ProjectEntry[] => {
  const parsed: Array<ParsedProjectRecord | null> = value.map((entry) => {
    const result = projectRecordSchema.safeParse(entry);
    return result.success ? result.data : null;
  });
  return buildProjectEntries(parsed, normalizePath, deriveLabel);
};

export const parsePersistedProjectRecords = (
  raw: string,
  normalizePath: (path: string) => string,
  deriveLabel: (path: string) => string,
): ProjectEntry[] => {
  try {
    const parsed = z.array(projectRecordSchema.nullable().catch(null)).safeParse(JSON.parse(raw));
    if (!parsed.success) return [];
    return buildProjectEntries(parsed.data, normalizePath, deriveLabel);
  } catch {
    return [];
  }
};
