import { z } from 'zod';

const DIGEST_LIMITS = Object.freeze({
  questions: 12,
  tracks: 12,
  news: 30,
  suggestions: 3,
  title: 120,
  aboutMin: 40,
  about: 800,
  question: 300,
  optionsMin: 2,
  options: 5,
  label: 60,
  effect: 200,
  trackTitle: 60,
  trackLine: 200,
  newsLine: 400,
  suggestion: 300,
});

const DIGEST_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

const optionSchema = z.object({ label: z.string(), effect: z.string().optional().catch(undefined) });

const questionSchema = z.object({
  directionId: z.string().optional().catch(undefined),
  id: z.string(),
  title: z.string(),
  about: z.string(),
  question: z.string(),
  options: z.array(optionSchema).catch([]),
  recommended: z.string().optional().catch(undefined),
  sessionId: z.string().optional().catch(undefined),
  at: z.number().finite(),
});

const links = {
  assignmentIds: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  reportIds: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  goal: z.string().trim().min(1).max(1000).optional(),
  sessionIds: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  poolIds: z.array(z.string().trim().min(1).max(200)).max(64).optional(),
  results: z.array(z.string().trim().min(1).max(1000)).max(20).optional(),
};
export const trackSchema = z.object({ id: z.string(), title: z.string(), line: z.string(), sessionId: z.string().optional().catch(undefined), ...links });

const newsSchema = z.object({ text: z.string(), at: z.number().finite() });

const lineQuestionSchema = z.union([
  z.string().transform((question) => ({ question, options: [], recommended: undefined })),
  z.object({ question: z.string(), options: z.array(z.string()).catch([]), recommended: z.string().optional().catch(undefined) }),
]);

const shortHash = (text) => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return (hash >>> 0).toString(36);
};

const digestSchema = z.object({
  questions: z.array(questionSchema).optional().catch(undefined),
  tracks: z.array(trackSchema).optional().catch(undefined),
  needsYou: z.array(lineQuestionSchema).catch([]),
  now: z.array(z.string()).catch([]),
  news: z.array(z.union([z.string().transform((text) => ({ text, at: undefined })), newsSchema])).catch([]),
  suggestions: z.array(z.string()).catch([]),
  updatedAt: z.number().finite(),
}).transform(({ questions, tracks, needsYou, now, news, suggestions, updatedAt }) => ({
  questions: questions ?? needsYou.map(({ question, options, recommended }) => {
    const card = {
      id: `q-${shortHash(question)}`,
      title: question,
      about: '',
      question: '',
      options: options.map((label) => ({ label })),
      at: updatedAt,
    };
    if (recommended) card.recommended = recommended;
    return card;
  }),
  tracks: tracks ?? now.map((line, index) => ({ id: `s-${index + 1}`, title: '', line })),
  news: news.map(({ text, at }) => ({ text, at: at ?? updatedAt })),
  suggestions,
  updatedAt,
}));

export const LEAD_BOT_KEYS = Object.freeze([
  'antenna', 'wizard', 'crown', 'halo', 'flag', 'bowler', 'horns', 'cat',
  'headphones', 'sprout', 'visor', 'cyclops', 'heart', 'bolt', 'antlers', 'tophat',
  'bear', 'bunny', 'chef', 'graduate', 'cowboy', 'signal', 'shades', 'glasses',
]);

export const LEAD_COLOR_KEYS = Object.freeze(['keyword', 'string', 'number', 'function', 'type']);
export const LEAD_NO_COLOR = 'none';
export const LEAD_HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

const leadMarkSchema = z.object({
  at: z.number().finite(),
});

const leadSchema = leadMarkSchema.extend({
  digest: digestSchema.optional().catch(undefined),
  dismissed: z.array(z.string()).catch([]).optional(),
  answered: z.array(z.string()).catch([]).optional(),
  avatar: z.object({ icon: z.string(), color: z.string().optional().catch(undefined) }).optional().catch(undefined),
});

const metadataSchema = z.object({ openchamber: z.object({ lead: leadSchema }) });

export const readLead = (metadata) => metadataSchema.safeParse(metadata).data?.openchamber.lead ?? null;

export const answeredKey = ({ id, at }) => `${id}@${at}`;

const answeredTest = (lead) => {
  const answered = new Set(lead.answered ?? []);
  return (question) => answered.has(answeredKey(question));
};

const ANSWERED_LIMIT = 50;

export const answeredAfter = (lead, add, remove) => {
  const current = new Set((lead.digest?.questions ?? []).map(answeredKey));
  const removed = new Set(remove);
  const added = new Set(add.filter((key) => current.has(key) && !removed.has(key)));
  const kept = (lead.answered ?? []).filter((key) => !removed.has(key) && !added.has(key));
  return [...kept, ...added].slice(-ANSWERED_LIMIT);
};

export const openDigest = (lead) => {
  if (!lead.digest) return undefined;
  const isAnswered = answeredTest(lead);
  return { ...lead.digest, questions: lead.digest.questions.filter((question) => !isAnswered(question)) };
};

const jsonListSchema = z.string().transform((text, context) => {
  try {
    return z.array(z.unknown()).parse(JSON.parse(text));
  } catch {
    context.addIssue({ code: 'custom', message: 'not a JSON list' });
    return z.NEVER;
  }
});

export const sectionInputSchema = z.union([z.array(z.unknown()), z.string(), z.null()]).optional();
export const DIGEST_SECTIONS = ['questions', 'tracks', 'news', 'suggestions'];

const listOf = (value) => {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value;
  if (!value.trim().startsWith('[')) return value.split(/\r?\n/);
  return jsonListSchema.safeParse(value.trim()).data ?? null;
};

const cleanLine = (item) => (item ?? '').replace(/^\s*[-*]\s+/, '').replace(/\s+/g, ' ').trim();
const sameText = (text) => text.toLowerCase().replace(/\s+/g, ' ').trim();

const overLimit = (what, text, limit) => (text.length > limit
  ? `${what} is ${text.length} characters; the limit is ${limit}: "${text.slice(0, 60)}…"`
  : null);

const readLines = (value, name, limit) => {
  const list = z.array(z.string()).safeParse(listOf(value));
  if (!list.success) return { error: `${name} must be a list of strings` };
  const items = list.data.map(cleanLine).filter(Boolean);
  const long = items.map((item) => overLimit(`A line of ${name}`, item, limit)).find(Boolean);
  return long ? { error: long } : { value: items };
};

const optionalText = z.string().nullish();
const closeInputSchema = z.object({ id: z.string(), close: z.literal(true) });
const optionInputSchema = z.union([
  z.string().transform((label) => ({ label, effect: undefined })),
  z.object({ label: z.string(), effect: optionalText }),
]);
const questionInputSchema = z.union([closeInputSchema, z.object({
  directionId: z.string().regex(DIGEST_ID).optional(),
  id: z.string(),
  title: optionalText,
  about: optionalText,
  question: optionalText,
  options: z.array(optionInputSchema).nullish(),
  recommended: optionalText,
  sessionId: optionalText,
})]);
const finish = closeInputSchema.extend({ ...links, line: z.string().trim().min(1).max(200).optional() });
const trackInputSchema = z.union([finish, z.object({ id: z.string(), title: optionalText, line: optionalText, sessionId: optionalText, ...links })]);

const invalidId = (id) => (DIGEST_ID.test(id) ? null : `"${id.slice(0, 60)}" is not an id: use lowercase letters, digits and hyphens, at most 40`);

const readQuestion = (input) => {
  if ('close' in input) return { value: input };
  const name = `Question ${input.id}`;
  const title = cleanLine(input.title);
  const about = cleanLine(input.about);
  const question = cleanLine(input.question);
  const aboutRule = 'say which part of the product this is about and what is being done, for a reader who was not in this session';
  if (!title) return { error: `${name} has no title: say in plain words what is being decided` };
  if (!about) return { error: `${name} has no about: ${aboutRule}` };
  if (about.length < DIGEST_LIMITS.aboutMin) return { error: `${name}: its about is ${about.length} characters, and it takes at least ${DIGEST_LIMITS.aboutMin}: ${aboutRule}` };
  if (!question) return { error: `${name} has no question: the one sentence the user answers` };
  const options = new Map();
  for (const option of input.options ?? []) {
    const label = cleanLine(option.label);
    const effect = cleanLine(option.effect);
    if (label && !options.has(label)) options.set(label, effect ? { label, effect } : { label });
  }
  if (options.size < DIGEST_LIMITS.optionsMin) return { error: `${name} needs at least ${DIGEST_LIMITS.optionsMin} options the user can pick, each { label, effect }` };
  if (options.size > DIGEST_LIMITS.options) return { error: `${name} takes at most ${DIGEST_LIMITS.options} options` };
  const long = [
    overLimit(`The title of ${name.toLowerCase()}`, title, DIGEST_LIMITS.title),
    overLimit(`The about of ${name.toLowerCase()}`, about, DIGEST_LIMITS.about),
    overLimit(`The question of ${name.toLowerCase()}`, question, DIGEST_LIMITS.question),
    ...[...options.values()].flatMap(({ label, effect }) => [
      overLimit(`An option label of ${name.toLowerCase()}`, label, DIGEST_LIMITS.label),
      overLimit(`An option effect of ${name.toLowerCase()}`, effect ?? '', DIGEST_LIMITS.effect),
    ]),
  ].find(Boolean);
  if (long) return { error: long };
  const recommended = cleanLine(input.recommended);
  if (recommended && !options.has(recommended)) return { error: `${name}: recommended must be one of its option labels, word for word: "${recommended.slice(0, 40)}"` };
  const sessionId = cleanLine(input.sessionId);
  const value = { id: input.id, title, about, question, options: [...options.values()] };
  if (recommended) value.recommended = recommended;
  if (input.directionId) value.directionId = input.directionId;
  if (sessionId) value.sessionId = sessionId;
  return { value };
};

const readTrack = (input) => {
  if ('close' in input) return { value: input };
  const title = cleanLine(input.title);
  const line = cleanLine(input.line);
  if (!title) return { error: `Track ${input.id} has no title: name the work in plain words` };
  if (!line) return { error: `Track ${input.id} has no line: one plain line saying where it stands` };
  const long = overLimit(`The title of track ${input.id}`, title, DIGEST_LIMITS.trackTitle) ?? overLimit(`The line of track ${input.id}`, line, DIGEST_LIMITS.trackLine);
  if (long) return { error: long };
  const sessionId = cleanLine(input.sessionId);
  const value = { id: input.id, title, line };
  if (input.goal) value.goal = input.goal;
  if (input.assignmentIds) value.assignmentIds = input.assignmentIds;
  if (input.reportIds) value.reportIds = input.reportIds;
  if (input.sessionIds) value.sessionIds = input.sessionIds;
  if (input.poolIds) value.poolIds = input.poolIds;
  if (input.results) value.results = input.results;
  if (sessionId) value.sessionId = sessionId;
  return { value };
};

const readChanges = (value, schema, read, invalidListMessage) => {
  const list = z.array(schema).safeParse(listOf(value));
  if (!list.success) return { error: invalidListMessage };
  const changes = [];
  const seen = new Set();
  for (const input of list.data) {
    const idError = invalidId(input.id);
    if (idError) return { error: idError };
    if (seen.has(input.id)) return { error: `${input.id} is named twice in one call` };
    seen.add(input.id);
    const parsed = read(input);
    if ('error' in parsed) return parsed;
    changes.push(parsed.value);
  }
  return { value: changes };
};

export const parseDigestInput = (input) => {
  const questions = readChanges(input.questions, questionInputSchema, readQuestion, 'questions is a list of { id, title, about, question, options, recommended } or { id, close: true }');
  if ('error' in questions) return questions;
  const tracks = readChanges(input.tracks, trackInputSchema, readTrack, 'tracks is a list of { id, title, line, sessionId } or { id, close: true }');
  if ('error' in tracks) return tracks;
  const news = readLines(input.news, 'news', DIGEST_LIMITS.newsLine);
  if ('error' in news) return news;
  const suggestions = readLines(input.suggestions, 'suggestions', DIGEST_LIMITS.suggestion);
  if ('error' in suggestions) return suggestions;
  if (suggestions.value.length > DIGEST_LIMITS.suggestions) return { error: `suggestions takes at most ${DIGEST_LIMITS.suggestions} items; keep only what matters most` };
  const givesSuggestions = input.suggestions !== undefined && input.suggestions !== null;
  return { changes: { questions: questions.value, tracks: tracks.value, news: news.value, suggestions: givesSuggestions ? suggestions.value : null } };
};

const openIds = (items) => items.map(({ id }) => id).join(', ') || 'none';

const withChange = (items, next) => (
  items.some(({ id }) => id === next.id) ? items.map((item) => (item.id === next.id ? next : item)) : [...items, next]
);

const sameCard = (left, right) => (
  left.title === right.title && left.about === right.about && left.question === right.question
  && left.recommended === right.recommended && left.sessionId === right.sessionId && left.directionId === right.directionId
  && left.options.length === right.options.length
  && left.options.every((option, index) => option.label === right.options[index]?.label && option.effect === right.options[index]?.effect)
);

export const applyDigestChanges = (lead, changes, at) => {
  const stored = lead.digest;
  const isAnswered = answeredTest(lead);
  let questions = stored?.questions ?? [];
  for (const change of changes.questions) {
    const previous = questions.find(({ id }) => id === change.id);
    if ('close' in change) {
      if (!previous) return { error: `There is no question ${change.id}. Open questions: ${openIds(questions.filter((question) => !isAnswered(question)))}` };
      questions = questions.filter(({ id }) => id !== change.id);
      continue;
    }
    const keepsRevision = previous && !isAnswered(previous) && sameCard(previous, change);
    questions = withChange(questions, { ...change, at: keepsRevision ? previous.at : at });
  }
  const answeredRemoved = questions.filter(isAnswered).map(({ id }) => id);
  questions = questions.filter((question) => !isAnswered(question));
  const storedKeys = new Set(questions.map(answeredKey));
  const answered = (lead.answered ?? []).filter((entry) => storedKeys.has(entry));
  if (questions.length > DIGEST_LIMITS.questions) return { error: `That would leave ${questions.length} open questions; the queue takes at most ${DIGEST_LIMITS.questions}. Close the ones that no longer need the user` };

  let tracks = stored?.tracks ?? [];
  for (const change of changes.tracks) {
    if (!('close' in change)) {
      tracks = withChange(tracks, change);
      continue;
    }
    if (!tracks.some(({ id }) => id === change.id)) return { error: `There is no track ${change.id}. Tracks in the digest: ${openIds(tracks)}` };
    tracks = tracks.filter(({ id }) => id !== change.id);
  }
  if (tracks.length > DIGEST_LIMITS.tracks) return { error: `That would leave ${tracks.length} tracks; the digest takes at most ${DIGEST_LIMITS.tracks}. Close the finished ones` };

  const news = [...(stored?.news ?? [])];
  const known = new Set(news.map(({ text }) => sameText(text)));
  for (const text of changes.news) {
    if (known.has(sameText(text))) continue;
    known.add(sameText(text));
    news.push({ text, at });
  }

  const refused = new Set((lead.dismissed ?? []).map(sameText));
  const offered = changes.suggestions ?? stored?.suggestions ?? [];
  return {
    digest: { questions, tracks, news: news.slice(-DIGEST_LIMITS.news), suggestions: offered.filter((item) => !refused.has(sameText(item))), updatedAt: at },
    answered: answered.length === (lead.answered ?? []).length ? null : answered,
    answeredRemoved,
    droppedSuggestions: (changes.suggestions ?? []).filter((item) => refused.has(sameText(item))),
  };
};

export const digestPatch = ({ digest, answered }) => {
  const lead = { digest: { ...digest, needsYou: null, now: null } };
  if (answered) lead.answered = answered;
  return { openchamber: { lead } };
};
