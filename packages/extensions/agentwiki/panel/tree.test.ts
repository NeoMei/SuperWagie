import { describe, expect, it } from 'bun:test';
import { setLang, t } from './i18n.ts';
import {
  buildDiscussPagePrompt,
  buildPageWebUrl,
  buildProjectSyncPrompt,
  buildReviewWebUrl,
  buildSpaceTree,
  buildSpaceWebUrl,
} from './tree.ts';

describe('agentwiki panel tree and prompt helpers', () => {
  it('builds a nested folder tree with recursive page counts and root pages', () => {
    const tree = buildSpaceTree(
      [
        { id: 'f_root', parentId: null, name: 'Guides' },
        { id: 'f_child', parentId: 'f_root', name: 'Onboarding' },
        { id: 'f_orphan', parentId: 'missing_parent', name: 'Archive' },
      ],
      [
        { id: 'p_1', spaceId: 'sp_1', folderId: 'f_child', title: 'Quick Start' },
        { id: 'p_2', spaceId: 'sp_1', folderId: 'f_root', title: 'Overview' },
        { id: 'p_3', spaceId: 'sp_1', folderId: null, title: 'README' },
      ],
    );

    expect(tree.roots.map((n) => n.folder.name)).toEqual(['Archive', 'Guides']);
    const guides = tree.roots.find((n) => n.folder.id === 'f_root')!;
    expect(guides.totalPages).toBe(2);
    expect(guides.children[0]?.folder.id).toBe('f_child');
    expect(guides.children[0]?.totalPages).toBe(1);
    expect(tree.rootPages.map((p) => p.title)).toEqual(['README']);
  });

  it('builds valid AgentWiki web URLs and localized prompts', () => {
    expect(buildSpaceWebUrl('https://agentwiki.quukk.com/', 'sp_1')).toBe('https://agentwiki.quukk.com/spaces/sp_1');
    expect(buildPageWebUrl('https://agentwiki.quukk.com', 'sp_1', 'pg_1')).toBe('https://agentwiki.quukk.com/spaces/sp_1/pages/pg_1');
    expect(buildReviewWebUrl('https://agentwiki.quukk.com', 'sp_1', 'cs_1')).toBe('https://agentwiki.quukk.com/spaces/sp_1/reviews/cs_1');

    const zhSync = buildProjectSyncPrompt('/repo/app', { id: 'sp_1', name: 'Core' }, 'zh');
    expect(zhSync).toContain('local_scan_sources');
    expect(zhSync).toContain('knowledge_prepare');
    expect(zhSync).toContain('knowledge_confirm_and_sync');
    expect(zhSync).toContain('sp_1');

    const enDiscuss = buildDiscussPagePrompt(
      { id: 'pg_1', spaceId: 'sp_1', title: 'Auth Spec', content: 'body' },
      { id: 'sp_1', name: 'Core' },
      'en',
    );
    expect(enDiscuss).toContain('Auth Spec');
    expect(enDiscuss).toContain('wiki_get_page');

    setLang('en-US');
    expect(t('connectBtn')).toBe('Connect AgentWiki');
    setLang('zh-CN');
    expect(t('connectBtn')).toBe('一键接入 AgentWiki');
  });
});
