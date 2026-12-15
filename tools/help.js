import { ARTICLES, HELP_URL } from "../help/articles.js";
import { HILFE_INDEX } from "../help/hilfe-index.js";

export const SEARCH_PFLEGEWAECHTER_HELP = {
  type: "function",
  name: "search_pflegewaechter_help",
  description: "Search the official Pflegewaechter Help Center for account, care grade, objection, membership and coaching questions. Returns English answers when available and original article links.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "A few words for the help topic, such as reset password or reschedule coaching. Omit personal details." },
    },
    required: ["query"],
  },
};

const STOP_WORDS = new Set("a about an are can could did do does for from get had have how i in is it me my of on please should tell that the to was were what when where which who will with would you your".split(" "));
const SEARCH_TERMS = {
  "advance directive": ["patientenverfuegung"],
  allowance: ["pflegegeld"],
  appeal: ["widerspruch"],
  application: ["antrag"],
  assessment: ["begutachtung"],
  benefits: ["pflegeleistungen"],
  "care allowance": ["pflegegeld"],
  "care fund": ["pflegekasse"],
  "care grade": ["pflegegrad"],
  "care level": ["pflegegrad"],
  caregiver: ["angehoerige", "pflegeperson"],
  "case reference": ["aktenzeichen"],
  compensation: ["pflegeentschaedigung", "entschaedigung"],
  "day care": ["tagespflege"],
  deadline: ["frist"],
  denied: ["abgelehnt", "ablehnung"],
  equipment: ["pflegehilfsmittel", "hilfsmittel"],
  eligibility: ["voraussetzung", "anspruch"],
  "home adaptation": ["wohnraumanpassung"],
  "higher grade": ["hoeherstufung"],
  lawsuit: ["klage"],
  "missed call": ["anruf verpasst"],
  "night care": ["nachtpflege"],
  "nursing home": ["vollstationaere pflege", "pflegeheim"],
  objection: ["widerspruch"],
  password: ["passwort"],
  pension: ["rente"],
  "power of attorney": ["vorsorgevollmacht", "vollmacht"],
  "private insurance": ["privat", "medicproof"],
  "relief amount": ["entlastungsbetrag"],
  reimbursement: ["kostenerstattung"],
  relatives: ["angehoerige"],
  "respite care": ["verhinderungspflege", "ersatzpflege"],
  "short term care": ["kurzzeitpflege"],
  "social court": ["sozialgericht"],
  withdrawal: ["widerruf"],
};

function normalize(value) {
  return value.toLowerCase()
    .replaceAll("ä", "ae").replaceAll("ö", "oe").replaceAll("ü", "ue").replaceAll("ß", "ss")
    .normalize("NFD").replace(/\p{Diacritic}/gu, "")
    .match(/[a-z0-9]+/g)?.join(" ") ?? "";
}

function meaningfulWords(value) {
  return value.split(" ").filter((word) => word && !STOP_WORDS.has(word));
}

function includesPhrase(text, phrase) {
  return ` ${text} `.includes(` ${phrase} `);
}

const englishArticles = ARTICLES.map((article) => ({
  ...article,
  aliases: article.searches.map((alias) => meaningfulWords(normalize(alias)).join(" ")),
}));

const indexedArticles = HILFE_INDEX.map(({ path, title, description, tags }) => ({
  path,
  title,
  headline: normalize(title),
  metadata: normalize(`${path} ${description} ${tags}`),
}));

function englishScore(query, words, alias) {
  if (!alias) return 0;
  if (query === alias) return 100 + alias.length;
  const required = alias.split(" ");
  if (!required.every((word) => words.has(word))) return 0;
  // Give more weight to specificity than to the order of the words.
  return 10 * required.length + (includesPhrase(query, alias) ? 4 : 0) + alias.length / 100;
}

function indexScore({ headline, metadata }, terms) {
  return terms.reduce((score, alternatives) => {
    if (alternatives.some((term) => includesPhrase(headline, term))) return score + 5;
    if (alternatives.some((term) => headline.includes(term))) return score + 3;
    if (alternatives.some((term) => metadata.includes(term))) return score + 1;
    return score;
  }, 0);
}

function articleUrl(path) {
  return path ? `${HELP_URL}${path}/` : HELP_URL;
}

export function searchPflegewaechterHelp({ query }) {
  if (typeof query !== "string" || !query.trim() || query.length > 180) {
    return { error: { message: "Use a short help topic without personal details." } };
  }

  const normalized = normalize(query);
  const words = new Set(meaningfulWords(normalized));
  const search = meaningfulWords(normalized).join(" ");
  const ranked = englishArticles
    .map((article) => ({ article, score: Math.max(...article.aliases.map((alias) => englishScore(search, words, alias))) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];

  // If a general, single-word alias is the only match for a specific question,
  // use the full index to find articles instead of supplying an unrelated answer.
  const results = best && (best.score >= 20 || words.size === 1)
    ? [{ title: best.article.title, answer: best.article.answer, url: articleUrl(best.article.path) }]
    : [];

  const sources = results.map(({ title, url }) => ({ title, url }));
  if (!sources.length && search) {
    const translated = Object.entries(SEARCH_TERMS)
      .filter(([term]) => includesPhrase(normalized, term))
      .map(([, alternatives]) => alternatives);
    const terms = [[search], ...translated, ...[...words].filter((word) => word.length >= 4).map((word) => [word])];
    const matches = indexedArticles
      .map((article) => ({ article, score: indexScore(article, terms) }))
      .filter(({ score }) => score >= 3)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
    sources.push(...matches.map(({ article: { path, title } }) => ({ title, url: articleUrl(path) })));
  }

  return { results, sources, help_url: HELP_URL };
}
