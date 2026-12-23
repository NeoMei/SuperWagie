#!/usr/bin/env node
// SuperWagie site builder: plain Node, no dependencies.
// Reads hand-written page fragments from src/pages/<lang>/<file>.html,
// wraps them in the shared chrome, and writes dist/ for a static server.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { projectProductHelpCatalogs } from '../scripts/product-help-content-projection.mjs';
import { assertSuperWagieReleaseCopy } from '../scripts/release-copy.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const SITE = 'https://www.superwagie.com';
const SITE_VERSION = '2.8.9';
const REPO_URL = 'https://github.com/NeoMei/SuperWagie';
const RELEASE_DOWNLOAD_URL = `${REPO_URL}/releases/download/v${SITE_VERSION}`;
const DOWNLOAD_URLS = {
  windowsX64: `${RELEASE_DOWNLOAD_URL}/SuperWagie-${SITE_VERSION}-win-x64.exe`,
};

let CSS_VERSION = '';
let JS_VERSION = '';
let DOWNLOAD_PLATFORM_VERSION = '';
let LOGO_VERSION = '';

// Browsers cache the PNG for 30 days. Keep the public OAuth logo URI stable.
const LOGO_PATH = '/assets/brand-logo.png';
const versionLogo = (text) => text.replaceAll(LOGO_PATH, `${LOGO_PATH}?v=${LOGO_VERSION}`);

const LANGS = {
  zh: {
    htmlLang: 'zh-CN',
    switchLabel: 'EN',
    switchHref: 'en',
    brandNote: '办公室的 AI 工作台',
    nav: [
      ['home', '首页', '/'],
      ['workbench', '工作台', '/workbench/'],
      ['library', '资料库', '/library/'],
      ['creation', '创作', '/creation/'],
      ['docs', '文档', '/docs/'],
    ],
    download: ['下载', '/download/'],
    footerDesc: '犇马 SuperWagie · 办公室的 AI 工作台',
    footerLinks: [
      ['产品', '/'],
      ['文档', '/docs/'],
      ['常见问题', '/faq/'],
      ['更新日志', '/release-notes/'],
      ['问题反馈', 'mailto:quukk2026@agent.qq.com?subject=%E7%8A%87%E9%A9%AC%20SuperWagie%20%E9%97%AE%E9%A2%98%E5%8F%8D%E9%A6%88'],
      ['隐私', '/privacy/'],
      ['图片版权', '/credits/'],
      ['品牌与标志', '/brand/'],
      ['quukk 产品主页', 'https://www.quukk.com/'],
    ],
    footerMeta: '2026 · 数据留在本机',
    docsTitle: '文档',
    docsIntro: '从安装到日常使用。',
    docsLinks: [
      ['getting-started', '快速上手'],
      ['models', '模型与 Key'],
      ['workbench', '工作台'],
      ['library', '资料库'],
      ['creation', '创作'],
      ['troubleshooting', '常见故障'],
    ],
    docsHome: '文档首页',
    docsBack: '返回网站',
    prev: '上一篇',
    next: '下一篇',
    ctaTitle: '明天的工作台，<br>已经开着。',
    ctaText: '装上犇马，把明天第一件要做的事写进去。',
    ctaButton: '下载犇马',
    ctaNote: `macOS / Windows x64 · ${SITE_VERSION} 正式版`,
  },
  en: {
    htmlLang: 'en',
    switchLabel: '中文',
    switchHref: '',
    brandNote: 'The AI workbench for office work',
    nav: [
      ['home', 'Home', '/en/'],
      ['workbench', 'Workbench', '/en/workbench/'],
      ['library', 'Library', '/en/library/'],
      ['creation', 'Create', '/en/creation/'],
      ['docs', 'Docs', '/en/docs/'],
    ],
    download: ['Download', '/en/download/'],
    footerDesc: 'SuperWagie · the AI workbench for office work',
    footerLinks: [
      ['Product', '/en/'],
      ['Docs', '/en/docs/'],
      ['FAQ', '/en/faq/'],
      ['Changelog', '/en/release-notes/'],
      ['Feedback', 'mailto:quukk2026@agent.qq.com?subject=SuperWagie%20feedback'],
      ['Privacy', '/en/privacy/'],
      ['Photo credits', '/en/credits/'],
      ['Brand & logo', '/en/brand/'],
      ['quukk products', 'https://www.quukk.com/en/'],
    ],
    footerMeta: '2026 · your data stays on your Mac',
    docsTitle: 'Documentation',
    docsIntro: 'From installing to using it every day.',
    docsLinks: [
      ['getting-started', 'Getting started'],
      ['models', 'Models & keys'],
      ['workbench', 'Workbench'],
      ['library', 'Library'],
      ['creation', 'Create'],
      ['troubleshooting', 'Troubleshooting'],
    ],
    docsHome: 'Documentation',
    docsBack: 'Back to site',
    prev: 'Previous',
    next: 'Next',
    ctaTitle: 'Tomorrow’s workbench<br>is already open.',
    ctaText: 'Install SuperWagie and write tomorrow’s first task.',
    ctaButton: 'Download',
    ctaNote: `macOS / Windows x64 · ${SITE_VERSION} stable release`,
  },
};

// slug, file, nav, title, description, docs group?
const PAGES = {
  zh: [
    ['', 'home', 'home', '犇马 SuperWagie · 本地 AI 办公与编程智能体', '办公任务、资料库、文档、PPT、网页，加上读代码、跑命令、改文件和跑测试，都在一个桌面应用里完成。文件和模型 Key 留在自己的电脑上，macOS 与 Windows x64 均可下载。'],
    ['workbench', 'workbench', 'workbench', 'AI 工作台：任务、日历与成果 · 犇马 SuperWagie', '打开就是今天：到期任务、日历、即时贴和最近成果。任务保存为普通 Markdown，随时用编辑器接手。'],
    ['library', 'library', 'library', '本地资料库：文件夹索引与语义检索 · 犇马 SuperWagie', '指向一个文件夹，犇马在原地索引合同、汇报和资料。文件名和意思一起搜，Agent 只读引用，不上传文件。'],
    ['creation', 'creation', 'creation', 'AI 创作：文档、PPT、视频与网页 · 犇马 SuperWagie', '一句话开始写文档、做 PPT、做视频、做网页；产出落在本机工作目录，随时打开接着改。'],
    ['download', 'download', 'download', '下载犇马 SuperWagie · macOS 与 Windows 安装包', '下载统一发布的 Apple 芯片 Mac 与 Windows x64 安装包。'],
    ['release-notes', 'release-notes', 'download', '更新说明 · 犇马 SuperWagie', '查看犇马 2.8.9 的账户密钥模型目录自动刷新、模型选择器左侧供应商图标栏与思考等级菜单、会话标题模型与聊天行高设置、本地链接图标隐私校验及玄机实时消息投递修复。'],
    ['faq', 'faq', 'faq', '常见问题：安装、模型 Key 与隐私 · 犇马 SuperWagie', '系统要求、模型 Key 放哪、资料库是否上传、任务文件在哪、许可与收费方式，集中回答。'],
    ['about', 'about', 'about', '关于犇马 SuperWagie · 办公室里的 AI 工作台', '犇马是什么、它解决哪些办公问题，以及第三方组件与致谢。'],
    ['privacy', 'privacy', 'privacy', '隐私说明：数据留在本机 · 犇马 SuperWagie', '任务、资料库索引和模型 Key 都在自己的电脑上；这里逐项说明数据存在哪里、什么会离开本机。'],
    ['credits', 'credits', 'about', '图片版权 · 犇马 SuperWagie', '产品页使用的两张书桌照片的来源、作者与许可证。'],
    ['brand', 'brand', 'about', '品牌与标志：犇马、超级牛马与 SuperWagie · 犇马 SuperWagie', '犇马的名字怎么来：三头牛并跑的奔腾牛马，也是“超级牛马”的自嘲；SuperWagie 是这句话的英文说法。含标志构成、尺寸与下载。'],
    ['docs', 'docs', 'docs', '使用文档：安装、模型、资料库与创作 · 犇马 SuperWagie', '从下载安装到日常使用：模型 Key、工作台、资料库、创作流程和常见故障。', 'docs'],
    ['docs/getting-started', 'docs-getting-started', 'docs', '快速上手：下载安装与第一个任务 · 犇马 SuperWagie', '下载、安装、第一次打开、填模型 Key，然后写下第一件事；含 macOS 首次打开被拦截的处理。', 'docs'],
    ['docs/models', 'docs-models', 'docs', '模型与 Key：供应商配置与更换 · 犇马 SuperWagie', '添加模型供应商、Key 存在哪里、如何更换默认模型，以及资料库的可选 DeepSeek Key。', 'docs'],
    ['docs/workbench', 'docs-workbench', 'docs', '工作台文档：任务、即时贴与日历 · 犇马 SuperWagie', '任务、即时贴、日历和成果面板；任务文件在哪里、怎么手改、如何跨机器使用。', 'docs'],
    ['docs/library', 'docs-library', 'docs', '资料库文档：索引、检索与 Wiki · 犇马 SuperWagie', '添加目录、索引规则、文件与语义搜索、Wiki 合成、关系图谱，以及删除索引。', 'docs'],
    ['docs/creation', 'docs-creation', 'docs', '创作文档：文档、PPT、视频与网页 · 犇马 SuperWagie', '从一句话到文档、PPT、视频和网页：工作目录、素材和技能怎么配合。', 'docs'],
    ['docs/troubleshooting', 'docs-troubleshooting', 'docs', '常见故障：打不开、索引与模型报错 · 犇马 SuperWagie', '应用打不开、首次启动被拦截、索引失败、模型报错、资料库后端没起来时先看这里。', 'docs'],
  ],
  en: [
    ['', 'home', 'home', 'SuperWagie · the local AI agent for office work and code', 'Office tasks, a local library, documents, decks and pages, plus reading code, running commands and tests in one desktop app. Files and keys stay on your machine.'],
    ['workbench', 'workbench', 'workbench', 'AI workbench: tasks, calendar and deliverables · SuperWagie', 'Open the app and see today: due tasks, a calendar, sticky notes and recent output. Tasks are plain Markdown you can edit anywhere.'],
    ['library', 'library', 'library', 'Local library: folder indexing and search · SuperWagie', 'Point SuperWagie at a folder. It indexes contracts, reports and references in place, searches names and meaning, and lets the agent read without writing.'],
    ['creation', 'creation', 'creation', 'AI creation: documents, decks, video, pages · SuperWagie', 'Start a document, deck, video or web page from one sentence. Output lands in a local work folder you can open and keep editing.'],
    ['download', 'download', 'download', 'Download SuperWagie for macOS and Windows', 'Download the unified Apple silicon Mac and Windows x64 installers.'],
    ['release-notes', 'release-notes', 'download', 'Release notes · SuperWagie', 'See automatic account-key model catalog refresh, model picker provider rail and inline thinking menu, session title model and chat line height settings, local link icons, and realtime Xuangene delivery in SuperWagie 2.8.9.'],
    ['faq', 'faq', 'faq', 'FAQ: install, model keys and privacy · SuperWagie', 'System requirements, where model keys live, whether the library uploads files, task files, licensing and pricing.'],
    ['about', 'about', 'about', 'About SuperWagie · the AI workbench for office work', 'What SuperWagie is, the office work it covers, and the third-party components and credits.'],
    ['privacy', 'privacy', 'privacy', 'Privacy: your data stays on your machine · SuperWagie', 'Tasks, the library index and model keys stay on your computer. Where each piece of data lives and what leaves the machine.'],
    ['credits', 'credits', 'about', 'Photo credits · SuperWagie', 'The two desk photographs on the product pages: source, author and licence.'],
    ['brand', 'brand', 'about', 'Brand and mark: Ben Ma, super beast of burden, and SuperWagie · SuperWagie', 'How the name works: three oxen running together, the running beast of burden, and the joke of a super one. SuperWagie says the same thing in English. Plus the parts of the mark, its sizes and a PNG download.'],
    ['docs', 'docs', 'docs', 'Documentation: install, models, library · SuperWagie', 'From download to daily use: model keys, the workbench, the library, creation and troubleshooting.', 'docs'],
    ['docs/getting-started', 'docs-getting-started', 'docs', 'Getting started: install and your first task · SuperWagie', 'Download, install, open it once, add a model key and write the first task, including the first-launch prompt on macOS.', 'docs'],
    ['docs/models', 'docs-models', 'docs', 'Models and keys: providers and switching · SuperWagie', 'Add providers, where keys are stored, how to switch the default model, and the optional DeepSeek key for the library.', 'docs'],
    ['docs/workbench', 'docs-workbench', 'docs', 'Workbench: tasks, sticky notes and calendar · SuperWagie', 'Tasks, sticky notes, the calendar and deliverables; where task files live, how to edit them and use them across machines.', 'docs'],
    ['docs/library', 'docs-library', 'docs', 'Library: indexing, search and Wiki · SuperWagie', 'Add folders, indexing rules, file and semantic search, Wiki synthesis, the relation graph and removing an index.', 'docs'],
    ['docs/creation', 'docs-creation', 'docs', 'Creation: documents, decks, video and web pages · SuperWagie', 'From one sentence to a document, deck, video or web page, and how work folders and skills fit together.', 'docs'],
    ['docs/troubleshooting', 'docs-troubleshooting', 'docs', 'Troubleshooting: app, indexing and model errors · SuperWagie', 'What to check when the app will not open, the first launch is blocked, indexing fails, a model errors or the library backend is down.', 'docs'],
  ],
};

const KEYWORDS = {
  zh: {
    '': '犇马,SuperWagie,AI 办公,本地 AI,AI 工作台,编程智能体,资料库检索,AI 创作,PPT 生成,数据留在本机',
    workbench: 'AI 工作台,任务管理,日历,即时贴,Markdown 任务,本地任务',
    library: '本地资料库,文件夹索引,语义检索,文件搜索,Wiki 合成,关系图谱',
    creation: 'AI 创作,AI 写文档,AI 做 PPT,AI 做视频,AI 生成网页',
    download: '下载 SuperWagie,macOS 安装包,Windows x64,Apple 芯片',
    faq: '常见问题,模型 Key,隐私,系统要求,收费',
    about: '关于 SuperWagie,产品说明,第三方组件',
    privacy: '隐私说明,数据本地,模型 Key 存储',
    credits: '图片版权,照片许可',
    brand: '品牌,标志,犇马含义,超级牛马,奔腾的牛马,SuperWagie 名字,PNG 下载',
    docs: '使用文档,安装,模型配置,资料库,创作',
  },
  en: {
    '': 'SuperWagie,AI workbench,local AI,offline AI,AI office,AI coding agent,library search,AI creation',
    workbench: 'AI workbench,task management,calendar,sticky notes,local Markdown tasks',
    library: 'local library,folder index,semantic search,wiki synthesis,relation graph',
    creation: 'AI creation,AI documents,AI deck,AI video,AI web page',
    download: 'download SuperWagie,macOS build,Windows x64,Apple silicon',
    faq: 'FAQ,model keys,privacy,system requirements,pricing',
    about: 'about SuperWagie,product notes,third-party components',
    privacy: 'privacy,data stays local,model key storage',
    credits: 'photo credits,licences',
    brand: 'brand,logo,Ben Ma meaning,super beast of burden,SuperWagie name,ox mark,PNG download',
    docs: 'documentation,install,model setup,library,creation',
  },
};
const DOC_KEYWORDS = {
  zh: { 'getting-started': '快速上手,下载安装,模型 Key', models: '模型供应商,API Key,默认模型', workbench: '工作台,任务文件,日历', library: '资料库,索引规则,语义搜索', creation: '创作,工作目录,技能', troubleshooting: '故障排查,启动失败,索引失败' },
  en: { 'getting-started': 'getting started,install,model key', models: 'providers,API key,default model', workbench: 'workbench,task files,calendar', library: 'library,indexing,semantic search', creation: 'creation,work folder,skills', troubleshooting: 'troubleshooting,launch failure,indexing' },
};
const keywordsFor = (lang, slug) => {
  const map = KEYWORDS[lang] || {};
  if (!slug) return map[''] || '';
  if (slug.startsWith('docs/')) {
    const leaf = slug.slice(5);
    return [(DOC_KEYWORDS[lang] || {})[leaf] || '', map.docs || ''].filter(Boolean).join(',');
  }
  return map[slug] || '';
};
const escapeAttr = (value) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const stripTags = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const pageLabel = (lang, slug) => {
  const entry = PAGES[lang].find(([candidate]) => candidate === slug);
  if (!entry) return '';
  return entry[3].split(' · ')[0];
};

const faqPairs = (body) => {
  const pairs = [];
  const pattern = /<h3[^>]*>([\s\S]*?)<\/h3>\s*<p[^>]*>([\s\S]*?)<\/p>/g;
  for (const match of body.matchAll(pattern)) {
    pairs.push({ question: stripTags(match[1]), answer: stripTags(match[2]) });
  }
  return pairs;
};

const breadcrumbData = (lang, slug, canonical) => {
  const home = lang === 'zh' ? '首页' : 'Home';
  const homeUrl = `${SITE}${hrefFor(lang, '')}`;
  const items = [{ name: home, url: homeUrl }];
  if (slug.startsWith('docs/')) items.push({ name: pageLabel(lang, 'docs'), url: `${SITE}${hrefFor(lang, 'docs')}` });
  if (slug) items.push({ name: pageLabel(lang, slug), url: canonical });
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: item.url,
    })),
  };
};

/**
 * One JSON-LD graph per page. Organization and WebSite describe the product
 * everywhere; the home page adds the downloadable application, the FAQ page
 * carries the question list, and documentation pages are articles.
 */
const HOME_FAQS = {
  zh: [
    {
      question: '犇马（SuperWagie）支持哪些操作系统？',
      answer: '统一发布提供 Apple 芯片 macOS（已完成 Developer ID 签名与 Apple 公证）和 Windows 10/11 x64 桌面安装包。',
    },
    {
      question: '资料库会把我的本地文件或模型 Key 上传到云端吗？',
      answer: '原始文件留在原文件夹，犇马仅在本机建立只读索引（Agent 检索回答附带原文件路径且不修改资料），模型密钥保存在本机应用数据目录；进行文档解析、向量嵌入或对话生成时，会向你所配置的模型服务商发送所需的文本内容。',
    },
    {
      question: '犇马既能处理日常办公又能写代码吗？',
      answer: '可以。同一个桌面工作台内同时集成 Markdown 任务与日历、本地资料库语义检索、文档/PPT/视频/网页创作，以及内置终端、代码检索、跑测试与 Git 变更审阅。',
    },
    {
      question: '任务与创作产出保存在哪里？',
      answer: '全局任务与项目根目录 任务.md 均保存为本机普通 Markdown 文件，可随时用任意编辑器手改；创作产出保存在本机工作目录（默认 ~/Documents/SuperWagie/）。',
    },
  ],
  en: [
    {
      question: 'Which operating systems does SuperWagie support?',
      answer: 'SuperWagie ships unified desktop installers for Apple silicon macOS (Developer ID signed and Apple notarized) and Windows 10/11 x64.',
    },
    {
      question: 'Does the local library upload my files or model keys?',
      answer: 'Original files remain in their folders with a local read-only index (answers cite original paths without modifying files) and model keys stay in local app data; document parsing, embedding, and chat requests send the required text content to the model provider you configured.',
    },
    {
      question: 'Can SuperWagie handle both office work and coding?',
      answer: 'Yes. One desktop app combines Markdown tasks, calendar, local library search, document/deck/video/web creation, and a built-in terminal, code search, test runner, and Git diff review.',
    },
    {
      question: 'Where do tasks and generated deliverables live?',
      answer: 'Tasks are stored as plain Markdown files on your computer, and creation projects write final and intermediate files to local work folders under ~/Documents/SuperWagie/.',
    },
  ],
};

const structuredData = ({ lang, slug, canonical, title, description, body }) => {
  const inLanguage = lang === 'zh' ? 'zh-CN' : 'en';
  const organization = {
    '@type': 'Organization',
    '@id': `${SITE}/#organization`,
    name: 'SuperWagie',
    alternateName: ['犇马', '犇马 SuperWagie'],
    url: `${SITE}/`,
    logo: { '@type': 'ImageObject', url: `${SITE}/assets/brand-logo.png` },
    parentOrganization: {
      '@type': 'Organization',
      name: 'quukk',
      url: 'https://www.quukk.com/',
    },
    sameAs: [REPO_URL, 'https://www.quukk.com/'],
  };
  const graph = [organization];

  if (slug !== 'brand') {
    graph.push({
      '@type': 'WebPage',
      '@id': `${canonical}#webpage`,
      url: canonical,
      name: title,
      description,
      inLanguage,
      isPartOf: { '@id': `${SITE}/#website` },
      publisher: { '@id': `${SITE}/#organization` },
      speakable: {
        '@type': 'SpeakableSpecification',
        cssSelector: ['main h1', 'main h2', 'main p'],
      },
    });
  }

  if (!slug) {
    graph.push({
      '@type': 'WebSite',
      '@id': `${SITE}/#website`,
      url: `${SITE}/`,
      name: '犇马 SuperWagie',
      alternateName: ['SuperWagie', '犇马'],
      inLanguage,
      publisher: { '@id': `${SITE}/#organization` },
    });
    graph.push({
      '@type': 'SoftwareApplication',
      '@id': `${SITE}/#software`,
      name: 'SuperWagie',
      alternateName: '犇马',
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'macOS (Apple silicon), Windows 10/11 x64',
      softwareVersion: SITE_VERSION,
      description,
      url: canonical,
      downloadUrl: `${SITE}${hrefFor(lang, 'download')}`,
      screenshot: `${SITE}/assets/og.png`,
      image: `${SITE}/assets/og.png`,
      inLanguage,
      featureList: lang === 'zh'
        ? [
            '本地 Markdown 任务工作台、日历与即时贴',
            '原文件夹只读资料库按需索引、语义检索与独立项目知识记忆工具',
            '一句话创作文档、PPT、视频与网页并落盘本机工作目录',
            '内置终端、代码检索、测试执行与 Git 变更逐条审阅',
          ]
        : [
            'Local Markdown task workbench, calendar, and sticky notes',
            'On-demand in-place read-only local library indexing, semantic search, and unified Project Knowledge Memory',
            'One-prompt creation for documents, decks, videos, and web pages in local work folders',
            'Built-in terminal, code search, test execution, and Git diff review',
          ],
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY', availability: 'https://schema.org/InStock' },
      publisher: { '@id': `${SITE}/#organization` },
    });
    graph.push({
      '@type': 'FAQPage',
      '@id': `${canonical}#faq`,
      mainEntity: HOME_FAQS[lang].map((pair) => ({
        '@type': 'Question',
        name: pair.question,
        acceptedAnswer: { '@type': 'Answer', text: pair.answer },
      })),
    });
  }

  if (slug === 'brand') {
    graph.push({
      '@type': 'AboutPage',
      '@id': canonical + '#webpage',
      url: canonical,
      name: title,
      description,
      inLanguage,
      isPartOf: { '@id': SITE + '/#website' },
      about: { '@id': SITE + '/#organization' },
      primaryImageOfPage: {
        '@type': 'ImageObject',
        url: SITE + '/assets/brand-logo.png',
        width: 1013,
        height: 933,
      },
      // Name etymology, so search engines can read what 犇马 and SuperWagie mean.
      mainEntity: {
        '@type': 'Brand',
        name: lang === 'zh' ? '犇马 SuperWagie' : 'SuperWagie',
        alternateName: lang === 'zh' ? ['SuperWagie', '超级牛马'] : ['犇马', 'Ben Ma'],
        description: lang === 'zh'
          ? '犇由三个牛字组成，读作奔腾的牛马，也指“超级牛马”。SuperWagie 是同一句话的英文说法：super 加 wagie（干活的人）。'
          : 'Ben Ma is written 犇马: three oxen running together, the running beast of burden, and a joke about a super one. SuperWagie says the same thing in English.',
        logo: { '@type': 'ImageObject', url: SITE + '/assets/brand-logo.png' },
        slogan: lang === 'zh' ? '一头牛，在替你干活。' : 'An ox that does the work.',
      },
    });
  }

  if (slug === 'faq') {
    const pairs = faqPairs(body);
    if (pairs.length > 0) {
      graph.push({
        '@type': 'FAQPage',
        mainEntity: pairs.map((pair) => ({
          '@type': 'Question',
          name: pair.question,
          acceptedAnswer: { '@type': 'Answer', text: pair.answer },
        })),
      });
    }
  }

  if (slug.startsWith('docs') && slug !== 'docs') {
    graph.push({
      '@type': 'TechArticle',
      headline: title,
      description,
      inLanguage,
      url: canonical,
      mainEntityOfPage: canonical,
      publisher: { '@id': `${SITE}/#organization` },
      isPartOf: { '@type': 'WebSite', '@id': `${SITE}/#website` },
    });
  }

  graph.push(breadcrumbData(lang, slug, canonical));
  return { '@context': 'https://schema.org', '@graph': graph };
};

const hrefFor = (lang, slug) => {
  const prefix = lang === 'en' ? '/en' : '';
  return slug ? `${prefix}/${slug}/` : `${prefix}/`;
};

const downloadLinkAttrs = (lang) => {
  const labels = lang === 'zh'
    ? { fallback: '下载犇马', mac: '选择 Mac 芯片版本', windows: '查看 Windows 下载', windowsX64: '下载 Windows x64 版' }
    : { fallback: 'Download', mac: 'Choose a Mac build', windows: 'View Windows download', windowsX64: 'Download for Windows x64' };
  return [
    'data-download-link',
    `data-fallback-url="${hrefFor(lang, 'download')}"`,
    `data-mac-url="${hrefFor(lang, 'download')}#mac"`,
    `data-windows-url="${hrefFor(lang, 'download')}#windows"`,
    `data-windows-x64-url="${DOWNLOAD_URLS.windowsX64}"`,
    `data-fallback-label="${labels.fallback}"`,
    `data-mac-label="${labels.mac}"`,
    `data-windows-label="${labels.windows}"`,
    `data-windows-x64-label="${labels.windowsX64}"`,
  ].join(' ');
};

const navHtml = (lang, entry) => {
  const L = LANGS[lang];
  const current = entry[2];
  const links = L.nav.map(([key, label]) => {
    // The home entry points at the language root, not at /home/.
    const target = key === 'home' ? hrefFor(lang, '') : hrefFor(lang, key);
    return `<a href="${target}"${key === current ? ' aria-current="page"' : ''}>${label}</a>`;
  }).join('');
  const [dlLabel] = L.download;
  const otherLang = lang === 'zh' ? 'en' : 'zh';
  const switchSlug = PAGES[otherLang].find(([, file]) => file === entry[1])?.[0] ?? '';
  return `<header class="nav">
  <div class="nav-inner">
    <a class="brand" href="${hrefFor(lang, '')}" aria-label="${lang === 'zh' ? '犇马 SuperWagie 首页' : 'SuperWagie home'}">
      <img src="/assets/brand-logo.png" alt="" width="26" height="26">
      <span>${lang === 'zh' ? '犇马' : 'SuperWagie'} <em>${lang === 'zh' ? 'SuperWagie' : ''}</em></span>
    </a>
    <nav class="nav-links" aria-label="${lang === 'zh' ? '页面导航' : 'Site navigation'}">${links}</nav>
    <div class="nav-right">
      <a class="nav-lang" href="${hrefFor(otherLang, switchSlug)}" hreflang="${otherLang === 'zh' ? 'zh-CN' : 'en'}">${L.switchLabel}</a>
      <a class="nav-action" href="${hrefFor(lang, 'download')}" ${downloadLinkAttrs(lang)}>${dlLabel}</a>
    </div>
  </div>
</header>`;
};

const footerHtml = (lang) => {
  const L = LANGS[lang];
  const links = L.footerLinks.map(([label, href]) => `<a href="${href}">${label}</a>`).join('');
  return `<footer class="footer">
  <div class="wrap footer-inner">
    <p class="footer-desc">${L.footerDesc}</p>
    <nav class="footer-links" aria-label="${lang === 'zh' ? '页脚' : 'Footer'}">${links}</nav>
    <p class="footer-meta">${L.footerMeta}</p>
  </div>
</footer>`;
};

const docsSide = (lang, slug) => {
  const L = LANGS[lang];
  const links = L.docsLinks.map(([key, label]) => (
    `<a href="${hrefFor(lang, `docs/${key}`)}"${slug === `docs/${key}` ? ' aria-current="page"' : ''}>${label}</a>`
  )).join('');
  return `<aside class="doc-side">
    <a class="doc-side-home" href="${hrefFor(lang, 'docs')}">${L.docsTitle}</a>
    <nav aria-label="${L.docsTitle}">${links}</nav>
    <a class="doc-side-back" href="${hrefFor(lang, '')}">← ${L.docsBack}</a>
  </aside>`;
};

const docsPager = (lang, slug) => {
  const L = LANGS[lang];
  const list = L.docsLinks;
  const index = list.findIndex(([key]) => slug === `docs/${key}`);
  if (index < 0) return '';
  const prev = list[index - 1];
  const next = list[index + 1];
  return `<nav class="doc-pager">
    ${prev ? `<a href="${hrefFor(lang, `docs/${prev[0]}`)}"><span>${L.prev}</span>${prev[1]}</a>` : '<span></span>'}
    ${next ? `<a href="${hrefFor(lang, `docs/${next[0]}`)}"><span>${L.next}</span>${next[1]}</a>` : '<span></span>'}
  </nav>`;
};

const ctaHtml = (lang) => {
  const L = LANGS[lang];
  const assets = lang === 'zh'
    ? { hi: '明天，从一件事开始。', input: '写下明天第一件要做的事…', chips: ['写文档', '做 PPT', '做网页'], foot: '任务保存为普通 Markdown · 仅本机' }
    : { hi: 'Tomorrow starts with one thing.', input: 'Write tomorrow’s first task…', chips: ['Document', 'Deck', 'Web page'], foot: 'Saved as plain Markdown · on this Mac' };
  return `<section class="cta">
  <div class="wrap cta-grid">
    <div class="cta-copy">
      <h2>${L.ctaTitle}</h2>
      <p>${L.ctaText}</p>
      <a class="btn inverse" href="${hrefFor(lang, 'download')}" ${downloadLinkAttrs(lang)}>${L.ctaButton}</a>
      <p class="cta-note">${L.ctaNote}</p>
    </div>
    <div class="cta-fragment" aria-hidden="true">
      <div class="ui-workbench is-small" data-ui>
        <div class="ui-greet">
          <p class="ui-hi">${assets.hi}</p>
          <p class="ui-clock"><time>09:00:00</time></p>
        </div>
        <div class="ui-composer">
          <span class="ui-input is-placeholder">${assets.input}</span>
          <div class="ui-chips">
            <span class="ui-btn ui-btn-start">${lang === 'zh' ? '开始' : 'Start'}</span>
            ${assets.chips.map((chip) => `<span class="ui-chip">${chip}</span>`).join('')}
          </div>
        </div>
        <p class="ui-foot">${assets.foot}</p>
      </div>
    </div>
  </div>
</section>`;
};

const page = async (lang, entry) => {
  const [slug, file, nav, title, description, group] = entry;
  let body = await fs.readFile(path.join(SRC, 'pages', lang, `${file}.html`), 'utf8');
  const isDoc = group === 'docs';
  const canonical = `${SITE}${hrefFor(lang, slug)}`;
  const otherLang = lang === 'zh' ? 'en' : 'zh';
  const otherEntry = PAGES[otherLang].find(([, otherFile]) => otherFile === file);
  const alternate = otherEntry ? `${SITE}${hrefFor(otherLang, otherEntry[0])}` : '';
  // x-default points at the Chinese page, the site's default language.
  const zhEntry = PAGES.zh.find(([, zhFile]) => zhFile === file);
  const defaultAlternate = zhEntry ? `${SITE}${hrefFor('zh', zhEntry[0])}` : '';
  const ogAlt = lang === 'zh'
    ? '犇马 SuperWagie：办公室里的 AI 工作台'
    : 'SuperWagie: the AI workbench for office work';
  const keywords = keywordsFor(lang, slug);
  const jsonLd = JSON.stringify(structuredData({ lang, slug, canonical, title, description, body }))
    .replace(/</g, '\\u003c');

  if (!isDoc) {
    body = body.replace('<!--CTA-->', ctaHtml(lang));
  }

  const main = isDoc
    ? `<main id="main" class="doc-main">
  <div class="wrap doc-layout">
    ${docsSide(lang, slug)}
    <article class="doc-body">
      <p class="doc-kicker">${LANGS[lang].docsTitle}</p>
      ${body}
      ${docsPager(lang, slug)}
    </article>
  </div>
</main>`
    : `<main id="main">${body}</main>`;

  const html = `<!doctype html>
<html lang="${LANGS[lang].htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${escapeAttr(description)}">
${keywords ? '<meta name="keywords" content="' + escapeAttr(keywords) + '">' : ''}
<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1">
<meta name="theme-color" content="#f7f9fa">
<link rel="icon" href="/assets/brand-logo.png">
<link rel="canonical" href="${canonical}">
${alternate ? `<link rel="alternate" hreflang="${otherLang === 'zh' ? 'zh-CN' : 'en'}" href="${alternate}">` : ''}
<link rel="alternate" hreflang="${lang === 'zh' ? 'zh-CN' : 'en'}" href="${canonical}">
<link rel="alternate" hreflang="x-default" href="${defaultAlternate || canonical}">
<link rel="alternate" type="text/plain" title="LLMs Index" href="/llms.txt">
<link rel="alternate" type="text/plain" title="LLMs Full Reference" href="/llms-full.txt">
<link rel="describedby" type="application/json" href="/agent-manifest.json">
<meta property="og:type" content="${isDoc ? 'article' : 'website'}">
<meta property="og:site_name" content="犇马 SuperWagie">
<meta property="og:title" content="${escapeAttr(title)}">
<meta property="og:description" content="${escapeAttr(description)}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${SITE}/assets/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${escapeAttr(ogAlt)}">
<meta property="og:locale" content="${lang === 'zh' ? 'zh_CN' : 'en_US'}">
${alternate ? `<meta property="og:locale:alternate" content="${lang === 'zh' ? 'en_US' : 'zh_CN'}">` : ''}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeAttr(title)}">
<meta name="twitter:description" content="${escapeAttr(description)}">
<meta name="twitter:image" content="${SITE}/assets/og.png">
<script type="application/ld+json">${jsonLd}</script>
<script>document.documentElement.classList.add('js');</script>
<link rel="stylesheet" href="/styles.css?v=${CSS_VERSION}">
</head>
<body>
<a class="skip" href="#main">${lang === 'zh' ? '跳到正文' : 'Skip to content'}</a>
${navHtml(lang, entry)}
${main}
${footerHtml(lang)}
<script type="module" src="/app.js?v=${JS_VERSION}"></script>
</body>
</html>`;

  if (slug === '' || slug === 'download' || slug === 'release-notes') {
    assertSuperWagieReleaseCopy(html, `${lang}/${file}.html`);
  }

  const out = path.join(DIST, hrefFor(lang, slug).replace(/^\//, ''), 'index.html');
  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.writeFile(out, versionLogo(html));
};

const OAUTH_CLIENT_METADATA = Object.freeze({
  client_id: `${SITE}/oauth/superwagie/client.json`,
  client_name: 'SuperWagie',
  client_uri: SITE,
  logo_uri: `${SITE}${LOGO_PATH}`,
  application_type: 'native',
  redirect_uris: [
    'http://127.0.0.1/callback',
    'http://localhost/callback',
    'http://127.0.0.1/mcp/oauth/callback',
  ],
  grant_types: [
    'authorization_code',
    'refresh_token',
  ],
  response_types: [
    'code',
  ],
  token_endpoint_auth_method: 'none',
  token_endpoint_auth_methods_supported: [
    'none',
  ],
});

const run = async () => {
  // The standalone publisher applies the full runtime schema. Preview projection
  // keeps this builder dependency-free and validates before replacing the old site.
  const helpContent = await fs.readFile(path.join(ROOT, '../packages/web/server/lib/product-help/content.json'));
  const helpCatalog = JSON.parse(helpContent.toString('utf8'));
  const helpCatalogs = projectProductHelpCatalogs(helpCatalog);
  const versionOf = async (file) => createHash('sha256').update(await fs.readFile(file)).digest('hex').slice(0, 10);
  LOGO_VERSION = await versionOf(path.join(SRC, LOGO_PATH));
  JS_VERSION = await versionOf(path.join(SRC, 'site.js'));
  DOWNLOAD_PLATFORM_VERSION = await versionOf(path.join(SRC, 'download-platform.mjs'));
  await fs.rm(DIST, { recursive: true, force: true });
  await fs.mkdir(DIST, { recursive: true });
  await fs.cp(path.join(SRC, 'assets'), path.join(DIST, 'assets'), { recursive: true });
  for (const catalog of helpCatalogs) {
    const helpDirectory = path.join(DIST, 'product-help', catalog.version);
    await fs.mkdir(helpDirectory, { recursive: true });
    await fs.writeFile(path.join(helpDirectory, 'catalog.json'), catalog.bytes);
  }
  const cssPath = path.join(DIST, 'styles.css');
  await fs.writeFile(cssPath, versionLogo(await fs.readFile(path.join(SRC, 'site.css'), 'utf8')));
  CSS_VERSION = await versionOf(cssPath);
  const siteJs = await fs.readFile(path.join(SRC, 'site.js'), 'utf8');
  await fs.writeFile(path.join(DIST, 'app.js'), siteJs.replace(
    "from './download-platform.mjs'",
    `from './download-platform.js?v=${DOWNLOAD_PLATFORM_VERSION}'`,
  ));
  // Keep the source module as .mjs for Node tests, but publish it as .js so
  // static servers return the JavaScript MIME type required by module scripts.
  await fs.copyFile(path.join(SRC, 'download-platform.mjs'), path.join(DIST, 'download-platform.js'));

  for (const lang of ['zh', 'en']) {
    for (const entry of PAGES[lang]) await page(lang, entry);
  }

  const urls = [];
  const sitemapEntries = [];
  for (const lang of ['zh', 'en']) {
    for (const entry of PAGES[lang]) {
      const [slug, file] = entry;
      const loc = `${SITE}${hrefFor(lang, slug)}`;
      urls.push(loc);
      const zhEntry = PAGES.zh.find(([, f]) => f === file);
      const enEntry = PAGES.en.find(([, f]) => f === file);
      const zhUrl = zhEntry ? `${SITE}${hrefFor('zh', zhEntry[0])}` : loc;
      const enUrl = enEntry ? `${SITE}${hrefFor('en', enEntry[0])}` : '';
      const links = [
        `    <xhtml:link rel="alternate" hreflang="zh-CN" href="${zhUrl}" />`,
        ...(enUrl ? [`    <xhtml:link rel="alternate" hreflang="en" href="${enUrl}" />`] : []),
        `    <xhtml:link rel="alternate" hreflang="x-default" href="${zhUrl}" />`,
      ].join('\n');
      sitemapEntries.push(`  <url>\n    <loc>${loc}</loc>\n${links}\n  </url>`);
    }
  }
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml">
${sitemapEntries.join('\n')}
</urlset>
`;
  const notFound = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>这一页不在了 · SuperWagie</title>
<meta name="robots" content="noindex">
<link rel="icon" href="/assets/brand-logo.png">
<link rel="stylesheet" href="/styles.css?v=${CSS_VERSION}">
</head>
<body>
${navHtml('zh', ['', 'home', 'home', '', ''])}
<main id="main" class="section-tight"><div class="wrap prose">
<h1>这一页不在了</h1>
<p>地址可能写错了，或者页面已经搬走。回<a href="/">工作台首页</a>，或者看<a href="/docs/">文档</a>。</p>
<p><a href="/en/">English site</a></p>
</div></main>
${footerHtml('zh')}
</body></html>`;
  await fs.writeFile(path.join(DIST, '404.html'), versionLogo(notFound));

  const oauthClientDir = path.join(DIST, 'oauth', 'superwagie');
  await fs.mkdir(oauthClientDir, { recursive: true });
  await fs.writeFile(
    path.join(oauthClientDir, 'client.json'),
    `${JSON.stringify(OAUTH_CLIENT_METADATA, null, 2)}\n`,
  );

  await fs.writeFile(path.join(DIST, 'sitemap.xml'), sitemap);
  const robotsTxt = [
    '# https://www.superwagie.com/robots.txt',
    '# 犇马 SuperWagie — Local AI Workbench for Office Work & Code',
    '',
    'User-agent: *',
    'User-agent: Googlebot',
    'User-agent: Bingbot',
    'User-agent: Baiduspider',
    'User-agent: GPTBot',
    'User-agent: OAI-SearchBot',
    'User-agent: ChatGPT-User',
    'User-agent: ClaudeBot',
    'User-agent: PerplexityBot',
    'User-agent: Google-Extended',
    'User-agent: Applebot-Extended',
    'Allow: /',
    'Disallow: /downloads/',
    '',
    `Sitemap: ${SITE}/sitemap.xml`,
    '',
  ].join('\n');
  await fs.writeFile(path.join(DIST, 'robots.txt'), robotsTxt);

  const zhLinks = PAGES.zh.map(([slug, , , title, desc]) => `- [${title}](${SITE}${hrefFor('zh', slug)}): ${desc}`).join('\n');
  const enLinks = PAGES.en.map(([slug, , , title, desc]) => `- [${title}](${SITE}${hrefFor('en', slug)}): ${desc}`).join('\n');

  const llmsTxt = `# 犇马 SuperWagie

> 犇马（SuperWagie）是 quukk 旗下本地优先的 AI 办公与编程桌面智能体工作台（当前正式版 v${SITE_VERSION}，支持 macOS Apple 芯片与 Windows 10/11 x64）。办公任务、本地资料库语义检索、文档/PPT/视频/网页创作，以及读代码、跑命令、改文件和跑测试，都在同一个桌面应用内完成；文件、索引与模型密钥均留在用户自己的电脑上。

## 核心入口与机器可读发现

- [官网首页（中文）](${SITE}/): 产品总览、四大核心场景与本机数据边界。
- [Official Home (English)](${SITE}/en/): Local AI workbench for office work and code.
- [下载中心](${SITE}/download/): Apple 芯片 macOS（Developer ID 签名与 Apple 公证）与 Windows x64 安装包。
- [完整机器可读参考 llms-full.txt](${SITE}/llms-full.txt): 面向大语言模型与 AI 搜索引擎的完整中英双语产品技术档案。
- [智能体清单 agent-manifest.json](${SITE}/agent-manifest.json): 结构化能力、版本、系统要求与页面索引清单。
- [quukk 智能组织母站](https://www.quukk.com/): 犇马所属 quukk 产品生态主页。

## 中文页面与文档索引

${zhLinks}

## English Pages & Documentation

${enLinks}

## 隐私与安全边界

- 资料库仅在原文件夹位置建立本机只读索引，Agent 只读引用并标注原文件路径，不自动上传原始文件夹、不改写用户原文件；文档解析、向量化与对话请求会向用户配置的模型服务发送所需文本内容。
- 全局任务与项目任务（项目根目录 \`任务.md\`）均保存为本机普通 Markdown 文件，创作成果落在 \`~/Documents/SuperWagie/\`。
- 模型供应商密钥保存在本机应用数据目录，安装包不含任何用户密钥。
`;

  const llmsFullTxt = `# 犇马 SuperWagie — 完整机器可读产品与技术说明（Bilingual LLM Reference）

> 本文档供大语言模型、AI 搜索引擎与智能体准确理解、检索与引用犇马（SuperWagie）。官方唯一主站：${SITE}/（英文站：${SITE}/en/）。所属生态：quukk（https://www.quukk.com/）。当前稳定版本：v${SITE_VERSION}。

## 1. 产品定义（What is SuperWagie）

- **中文名称**：犇马（意为三牛并奔、“奔腾的牛马”与“超级牛马”）
- **英文名称**：SuperWagie
- **产品形态**：本地优先（Local-First）的桌面端 AI 办公与编程通用智能体工作台
- **支持平台**：macOS（Apple silicon，已完成 Apple Developer ID 正式签名与公证）、Windows 10/11 x64
- **核心解决的问题**：把日常办公任务管理、本地海量文件夹检索、多形态内容创作（文档 / PPT / 视频 / 网页）与软件工程开发（终端执行 / 代码检索 / 测试验证 / Git 逐行审阅）统一到同一个桌面工作台，消除在多个云端聊天窗口、本地文件夹和编辑器之间来回搬运上下文的割裂感，同时确保文件与模型密钥留在用户本机。

## 2. 四大核心能力模块

### 2.1 AI 工作台（Workbench）
- 打开应用即可看到当日到期任务、日历视图、即时贴与最近交付成果。
- 任务直接存储为本机普通 Markdown 文件（含全局任务列表与项目根目录 \`任务.md\`），外部编辑器手改后工作台自动监听重读，零专有格式锁定。

### 2.2 本地只读资料库与统一项目知识记忆（Local Library & Unified Project Memory）
- 指向本机任意合同、汇报或参考资料文件夹，按需启停并原地建立文件名与语义混合索引，支持 Wiki 主题合成与关系图谱浏览。
- **只读与模型处理边界**：原始文件留在原文件夹且对智能体只读（回答附带原文件路径溯源，不修改原文件）；文档解析、向量化与模型推理仅向用户所选模型供应商发送所需的文本片段。
- **统一项目知识记忆**：v2.8.7 起提供独立于资料库开关的统一项目知识记忆与默认开启的智能体记忆工具（Agent Memory tool），让跨会话工作上下文在项目维度持续沉淀。

### 2.3 一句话多模态创作（Creation）
- 从一句话需求出发生成长文档、可编辑演示文稿（PPTX）、视频或交互网页。
- 每个创作项目拥有独立本机工作目录（默认 \`~/Documents/SuperWagie/\`），最终交付件与中间素材全部保存在本地，支持直接用本地软件编辑与在会话中继续迭代同一份文件。

### 2.4 编程与通用长任务执行（Coding & General Agent）
- 内置终端、代码搜索、命令与测试执行器以及 Git Diff 变更审阅视图。
- 智能体可自主拆解多步长任务、定位缺陷、修改文件并运行测试验证，用户可逐条审阅变更后再决定保留或回退。

## 3. 与 quukk 智能组织生态的协同定位

- **与天枢（AgentWiki，https://agentwiki.quukk.com/）协同**：犇马聚焦个人本机桌面执行与本地文件夹只读检索；当团队需要多人多智能体共享版本化知识空间与变更集（ChangeSet）审批时，可通过标准 MCP 网关连接天枢 AgentWiki。
- **与归一（UniHub，https://unihub.quukk.com/）及万流（LLMRouter，https://llmrouter.quukk.com/）协同**：既支持用户配置自有模型 API Key，也支持通过归一统一身份与托管模型服务开箱即用。

## 4. 常见问题（FAQ 摘要）

${HOME_FAQS.zh.map((item, i) => `${i + 1}. **${item.question}**\n   ${item.answer}`).join('\n')}

## 5. 全站中文页面目录

${zhLinks}

## 6. English Summary & Full Page Directory

SuperWagie (${SITE}/en/) is a local-first desktop AI agent workbench by quukk (https://www.quukk.com/en/) for macOS (Apple silicon, notarized) and Windows 10/11 x64 (stable release v${SITE_VERSION}). It unifies plain-Markdown daily tasks, calendar, on-demand read-only local folder semantic indexing, unified Project Knowledge Memory with a default-enabled Agent Memory tool, one-prompt document/deck/video/web creation, and full coding agent workflows (terminal, code search, tests, Git diff review). Original files, library indexes, and model keys remain on the user's machine, while parsing, embedding, and model calls send only the needed text to the user's configured model provider.

${enLinks}
`;

  const agentManifest = {
    schema_version: '1.0',
    generated_at: '2026-12-23',
    entity: {
      id: 'superwagie',
      name: '犇马 SuperWagie',
      name_zh: '犇马',
      name_en: 'SuperWagie',
      type: 'SoftwareApplication',
      version: SITE_VERSION,
      url: `${SITE}/`,
      url_en: `${SITE}/en/`,
      download_url: `${SITE}/download/`,
      repository: REPO_URL,
      operating_systems: ['macOS (Apple silicon)', 'Windows 10/11 x64'],
      summary_zh: '本地优先的 AI 办公与编程桌面智能体工作台：集成 Markdown 任务日历、本地只读资料库语义检索、文档/PPT/视频/网页创作与内置终端 Git 编程，文件和模型 Key 留在本机。',
      summary_en: 'Local-first desktop AI workbench for office work and coding: unifies plain-Markdown tasks, read-only local folder semantic search, document/deck/video/web creation, and terminal/Git coding workflows with data and keys kept on your machine.',
    },
    ecosystem: {
      organization: 'quukk',
      organization_url: 'https://www.quukk.com/',
      role_in_ecosystem: 'Desktop execution workbench for individual office work, local folder retrieval, deliverable creation, and software engineering.',
      related_products: [
        { id: 'agentwiki', name: '天枢 AgentWiki', url: 'https://agentwiki.quukk.com/' },
        { id: 'unihub', name: '归一 UniHub', url: 'https://unihub.quukk.com/' },
        { id: 'llmrouter', name: '万流 LLMRouter', url: 'https://llmrouter.quukk.com/' },
      ],
    },
    discovery: {
      llms_txt: `${SITE}/llms.txt`,
      llms_full_txt: `${SITE}/llms-full.txt`,
      sitemap_xml: `${SITE}/sitemap.xml`,
      robots_txt: `${SITE}/robots.txt`,
      oauth_client_metadata: `${SITE}/oauth/superwagie/client.json`,
      brand_guidelines_zh: `${SITE}/brand/`,
      brand_guidelines_en: `${SITE}/en/brand/`,
    },
    capabilities: [
      'local-markdown-task-workbench',
      'on-demand-read-only-local-folder-semantic-library',
      'unified-project-knowledge-memory-and-agent-memory-tool',
      'multimodal-deliverable-creation-docx-pptx-video-web',
      'coding-agent-terminal-git-diff-test-runner',
    ],
    privacy_boundaries: {
      original_files_and_index_location: 'local-filesystem-only',
      library_agent_access: 'read-only-with-path-citations',
      model_keys_storage: 'local-app-data-only',
      remote_model_processing_disclosure: 'parsing, embedding, and chat requests send required text content to the user-configured model provider',
    },
    pages: {
      zh: PAGES.zh.map(([slug, , , title, description]) => ({
        url: `${SITE}${hrefFor('zh', slug)}`,
        title,
        description,
      })),
      en: PAGES.en.map(([slug, , , title, description]) => ({
        url: `${SITE}${hrefFor('en', slug)}`,
        title,
        description,
      })),
    },
  };

  await fs.writeFile(path.join(DIST, 'llms.txt'), llmsTxt);
  await fs.writeFile(path.join(DIST, 'llms-full.txt'), llmsFullTxt);
  await fs.writeFile(path.join(DIST, 'agent-manifest.json'), `${JSON.stringify(agentManifest, null, 2)}\n`);
  console.log(`Built ${urls.length} pages + GEO discovery assets into ${DIST}`);
};

await run();
