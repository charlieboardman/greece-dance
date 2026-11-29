// Optional editor assistance only: never used for validation, saving or publishing.
// All provider requests stay here, not in the browser or the content repository.
const USER_AGENT = "NationalDanceMinistryMap/0.1 (https://github.com/charlieboardman/greece-dance)";
const WIKIDATA = "https://www.wikidata.org/w/api.php";
const WIKIPEDIA = lang => `https://${lang}.wikipedia.org/w/api.php`;
const EARTH = "http://www.wikidata.org/entity/Q2";
const SETTLEMENT_TYPES = new Set(["Q486972", "Q515", "Q532", "Q3957"]);
const PLACE_TYPES = new Set([...SETTLEMENT_TYPES, "Q23442", "Q56061", "Q8502", "Q39816", "Q4421"]);
const WIKI_PLACE = /^(?:village|town|city|community|human settlement|settlement|suburb|municipal(?:ity| unit)|island|region|valley|mountain|forest|place in|οικισμός|χωριό|πόλη|κοινότητα|δήμος|νησί|περιοχή|κωμόπολη)(?=\s|$)/iu;

// Single broad geographic sanity window (Greece + surrounding historical areas:
// Balkans, Anatolia, Cyprus). User-defined regions/subregions are folk-dance
// groupings rather than modern borders, so disambiguation relies on proximity
// to existing mapped villages and optional hints rather than per-region hard
// exclusions.
const RESEARCH_AREA = [34, 19, 44.5, 45]; // south, west, north, east

const roundCoord = n => Math.round(n * 1e5) / 1e5;

export function inSearchArea(point) {
  if (!Number.isFinite(point?.latitude) || !Number.isFinite(point?.longitude)) return false;
  const [south, west, north, east] = RESEARCH_AREA;
  return point.latitude >= south && point.latitude <= north && point.longitude >= west && point.longitude <= east;
}

export function proximityScore(distanceKm) {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) return 0;
  return 50 / (1 + distanceKm / 50);
}

export function parseWikipediaUrl(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!/^https?:\/\//iu.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const match = url.hostname.toLowerCase().match(/^(en|el)(?:\.m)?\.wikipedia\.org$/u);
    if (!match || !url.pathname.startsWith("/wiki/")) return null;
    const raw = url.pathname.slice("/wiki/".length);
    if (!raw) return null;
    const title = decodeURIComponent(raw).replaceAll("_", " ").trim();
    return title ? { lang: match[1], title } : null;
  } catch { return null; }
}

const cleanQuery = text => String(text || "").normalize("NFKC").replace(/[^\p{L}\p{N}\s'-]/gu, " ").replace(/\s+/gu, " ").trim();
const fold = text => String(text || "").normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("en").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const hasGreek = text => /\p{Script=Greek}/u.test(text || "");

// Genitive Greek prefecture / regional-unit / island qualifiers commonly appended
// to Greek Wikipedia & Wikidata village titles (e.g. "Διλινάτα Κεφαλληνίας").
const GREEK_REGION_QUALIFIERS = new Set([
  "κεφαλληνιας", "κεφαλονιας", "ημαθιας", "πιεριας", "θεσσαλονικης", "χαλκιδικης",
  "σερρων", "κιλκις", "πελλας", "φλωρινας", "καστοριας", "κοζανης", "γρεβενων",
  "δραμας", "καβαλας", "ξανθης", "ροδοπης", "εβρου", "λαρισας", "μαγνησιας",
  "τρικαλων", "καρδιτσας", "ιωαννινων", "θεσπρωτιας", "πρεβεζας", "αρτας",
  "αιτωλοακαρνανιας", "φθιωτιδας", "φωκιδας", "ευρυτανιας", "βοιωτιας", "ευβοιας",
  "αττικης", "κορινθιας", "αργολιδας", "αρκαδιας", "αχαιας", "ηλειας", "μεσσηνιας",
  "λακωνιας", "χανιων", "ρεθυμνου", "ρεθυμνης", "ηρακλειου", "λασιθιου", "κερκυρας",
  "λευκαδας", "ζακυνθου", "λεσβου", "χιου", "σαμου", "ικαριας", "λημνου", "θασου",
  "κυκλαδων", "δωδεκανησου", "ροδου", "κω", "καλυμνου", "καρπαθου", "ναξου",
  "παρου", "ανδρου", "τηνου", "συρου", "μηλου", "θηρας", "σαντορινης", "αμοργου",
  "σποραδων", "σκιαθου", "σκοπελου", "αλοννησου", "σκυρου", "αιγινας", "σαλαμινας",
  "κυθηρων", "κρητης", "μακεδονιας", "θρακης", "ηπειρου", "θεσσαλιας", "πελοποννησου"
]);

export function cleanPlaceName(raw, { lang = "en", adminLabels = [] } = {}) {
  let text = String(raw || "").trim();
  if (!text) return "";
  // Strip trailing parenthetical disambiguator, e.g. "Dilinata (Kefalonia)".
  text = text.replace(/\s*\([^)]*\)\s*$/u, "").trim();
  // Strip trailing comma qualifier, e.g. "Agia Marina, Imathia".
  const comma = text.indexOf(",");
  if (comma > 0) text = text.slice(0, comma).trim();
  if (lang === "el") {
    const adminFolded = new Set(adminLabels.map(l => fold(l)).filter(Boolean));
    const words = text.split(/\s+/u);
    while (words.length > 1) {
      const last = fold(words[words.length - 1]);
      if (GREEK_REGION_QUALIFIERS.has(last) || adminFolded.has(last)) {
        words.pop();
      } else {
        break;
      }
    }
    text = words.join(" ");
  }
  return text;
}

const EL_MAP = {
  α: "a", β: "v", γ: "g", δ: "d", ε: "e", ζ: "z", η: "i", θ: "th",
  ι: "i", κ: "k", λ: "l", μ: "m", ν: "n", ξ: "x", ο: "o", π: "p",
  ρ: "r", σ: "s", ς: "s", τ: "t", υ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o"
};
const VOICELESS_AFTER_U = new Set(["θ", "κ", "ξ", "π", "σ", "τ", "φ", "χ", "ψ"]);

export function transliterateGreek(text) {
  const input = String(text || "").normalize("NFKD").replace(/\p{M}/gu, "");
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const lower = ch.toLocaleLowerCase("el");
    const next = (input[i + 1] || "").toLocaleLowerCase("el");
    const prev = (input[i - 1] || "").toLocaleLowerCase("el");
    const isUpper = ch !== lower;
    const isWordStart = i === 0 || !/\p{L}/u.test(prev);
    const applyCase = s => (isUpper && s ? s[0].toUpperCase() + s.slice(1) : s);
    const pair = lower + next;
    if (pair === "ου") { out += applyCase("ou"); i++; continue; }
    if (pair === "αι") { out += applyCase("ai"); i++; continue; }
    if (pair === "ει") { out += applyCase("ei"); i++; continue; }
    if (pair === "οι") { out += applyCase("oi"); i++; continue; }
    if (pair === "αυ" || pair === "ευ") {
      const after = (input[i + 2] || "").toLocaleLowerCase("el");
      const v = VOICELESS_AFTER_U.has(after) ? "f" : "v";
      out += applyCase((lower === "α" ? "a" : "e") + v);
      i++; continue;
    }
    if (pair === "μπ") { out += applyCase(isWordStart ? "b" : "mp"); i++; continue; }
    if (pair === "ντ") { out += applyCase(isWordStart ? "d" : "nt"); i++; continue; }
    if (pair === "γκ" || pair === "γγ") { out += applyCase(isWordStart ? "g" : "ng"); i++; continue; }
    if (EL_MAP[lower]) { out += applyCase(EL_MAP[lower]); continue; }
    out += ch;
  }
  return out.trim();
}

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < b.length; j++) next.push(Math.min(next[j] + 1, row[j + 1] + 1, row[j] + (a[i] !== b[j])));
    row = next;
  }
  return row[b.length];
}
export function nameScore(query, names) {
  const q = fold(query);
  if (!q) return 0;
  return Math.max(0, ...names.filter(n => typeof n === "string").map(name => {
    const n = fold(name);
    if (q === n) return 1;
    // Allow a geographic qualifier after a name, not an arbitrary mention in prose.
    const prefix = n.split(" ").slice(0, q.split(" ").length).join(" ");
    if (q === prefix) return .95;
    const d = Math.min(editDistance(q, n), editDistance(q, prefix));
    return d <= Math.min(3, Math.floor(q.length / 4)) ? 1 - d / Math.max(q.length, 1) : 0;
  }));
}
function leadAliasScore(query, title, snippet = "") {
  // Wikipedia search can match a historical name in an article's opening
  // parenthesis, e.g. "Topolovgrad (... Greek: Καβακλί Kavakli)". Do not accept
  // arbitrary mentions elsewhere in an article about a different place.
  const plain = snippet.replace(/<[^>]*>/gu, "");
  if (!plain.startsWith(title)) return 0;
  const names = plain.slice(title.length).match(/^\s*\((.{0,400}?)\)/u)?.[1];
  return names && ` ${fold(names)} `.includes(` ${fold(query)} `) ? .9 : 0;
}
function cleanSummary(extract, description = "") {
  const text = String(extract || "").replace(/\s+/gu, " ").trim();
  if (!text) return "";
  const clipped = text.length > 220 ? `${text.slice(0, 217).replace(/\s+\S*$/u, "")}…` : text;
  return fold(clipped) === fold(description) ? "" : clipped;
}
function claims(entity, property) {
  const statements = (entity?.claims?.[property] || []).filter(c => c.rank !== "deprecated" && c.mainsnak?.snaktype !== "novalue" && c.mainsnak?.datavalue);
  const preferred = statements.filter(c => c.rank === "preferred");
  return (preferred.length ? preferred : statements).map(c => c.mainsnak.datavalue.value);
}
function points(entity) {
  return claims(entity, "P625").filter(p => p.globe === EARTH && Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
}
function distance(a, b) {
  const r = Math.PI / 180;
  const h = Math.sin((a.latitude - b.latitude) * r / 2) ** 2 + Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin((a.longitude - b.longitude) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export class LocationLookupError extends Error {}

export function createLocationLookup({ fetch: request = globalThis.fetch, now = Date.now, timeoutMs = 25000, requestTimeoutMs = 5000, maxRequests = 36 } = {}) {
  const cache = new Map();
  const cooldowns = new Map();
  let active = 0;

  return async function lookup({ query, region, subregion = null, hint = "", greekQuery = "", includeWikipedia = false }, records = []) {
    if (typeof hint !== "string" || hint.length > 200 || typeof greekQuery !== "string" || greekQuery.length > 200) {
      throw new LocationLookupError("Search fields must be at most 200 characters.");
    }
    const directUrl = parseWikipediaUrl(hint) || parseWikipediaUrl(query);
    if (!directUrl && /^https?:\/\//iu.test(hint.trim())) {
      throw new LocationLookupError("Paste an English or Greek Wikipedia article URL (en.wikipedia.org or el.wikipedia.org).");
    }
    const name = cleanQuery(query);
    const cleanGreek = cleanQuery(greekQuery);
    const primaryQuery = name || cleanGreek;
    if (!directUrl && (!primaryQuery || primaryQuery.length > 200 || primaryQuery.split(" ").length > 12)) {
      throw new LocationLookupError("Enter a place name of up to 200 characters.");
    }
    if (active >= 2) throw new LocationLookupError("Location search is busy. Try again shortly, or enter the location manually.");
    active++;
    const signal = AbortSignal.timeout(timeoutMs);
    let calls = 0;
    const entities = new Map();
    const warnings = new Set();
    const candidates = [];
    let wikipediaSearched = false;
    const cleanHint = directUrl ? "" : cleanQuery(hint);
    const searchNames = [...new Set([name, cleanGreek].filter(Boolean))];
    const crossLangNames = new Set();
    const hintTokens = [...new Set(fold(cleanHint).split(" ").filter(t => t.length >= 2))];
    const bestNameScore = names => Math.max(0, ...[...searchNames, ...crossLangNames].map(q => nameScore(q, names)));
    const computeHintBoost = text => {
      if (!hintTokens.length) return 0;
      const hay = ` ${fold(text)} `;
      const matched = hintTokens.filter(t => hay.includes(` ${t}`)).length;
      return matched ? Math.round((matched / hintTokens.length) * 35) : 0;
    };
    async function api(endpoint, params) {
      signal.throwIfAborted();
      const url = new URL(endpoint);
      url.search = new URLSearchParams({ format: "json", formatversion: "2", maxlag: "5", ...params });
      const cached = cache.get(url.href);
      if (cached && cached.expires > now()) return cached.data;
      if ((cooldowns.get(url.host) || 0) > now()) throw new Error("Provider is cooling down");
      if (++calls > maxRequests) throw new Error("Lookup request budget reached");
      const response = await request(url, {
        headers: { Accept: "application/json", "User-Agent": USER_AGENT },
        redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)])
      });
      if (!response.ok) {
        if (response.status === 429 || response.status === 503) {
          const retry = response.headers?.get("retry-after");
          const wait = /^\d+$/u.test(retry || "") ? Number(retry) * 1000 : Date.parse(retry) - now();
          cooldowns.set(url.host, now() + Math.max(60000, Number.isFinite(wait) ? wait : 0));
        }
        throw new Error("Provider unavailable");
      }
      const data = await response.json();
      if (data.error) {
        if (data.error.code === "maxlag" || data.error.code === "ratelimited") cooldowns.set(url.host, now() + 60000);
        throw new Error("Provider error");
      }
      // Bounded, short-lived cache. Failed responses are never cached.
      cache.delete(url.href);
      cache.set(url.href, { expires: now() + 10 * 60000, data });
      while (cache.size > 128) cache.delete(cache.keys().next().value);
      return data;
    }
    async function stage(provider, task) {
      try { await task(); } catch { warnings.add(`${provider} search was incomplete. You can retry or enter the location manually.`); }
    }
    async function getEntities(ids) {
      const missing = [...new Set(ids)].filter(id => /^Q\d+$/u.test(id) && !entities.has(id));
      for (let i = 0; i < Math.min(missing.length, 80); i += 40) {
        const data = await api(WIKIDATA, { action: "wbgetentities", ids: missing.slice(i, i + 40).join("|"), props: "labels|aliases|descriptions|claims", languages: "en|el" });
        for (const [id, entity] of Object.entries(data.entities || {})) entities.set(id, entity);
      }
    }
    async function placeTypes(items) {
      let ids = items.flatMap(e => claims(e, "P31").map(c => c.id));
      // A bounded subclass walk handles country-specific village/municipality types.
      for (let depth = 0; depth < 3; depth++) {
        ids = [...new Set(ids)].filter(id => id && !PLACE_TYPES.has(id)).slice(0, 40);
        if (!ids.length) break;
        await getEntities(ids);
        ids = ids.flatMap(id => claims(entities.get(id), "P279").map(c => c.id));
      }
    }
    function isPlace(entity, types = PLACE_TYPES) {
      const visit = (id, seen = new Set()) => {
        if (types.has(id)) return true;
        if (!id || seen.has(id) || seen.size > 80) return false;
        seen.add(id);
        return claims(entities.get(id), "P279").some(c => visit(c.id, seen));
      };
      return claims(entity, "P31").some(c => visit(c.id));
    }
    function entityNames(e) {
      return [
        e?.labels?.en?.value, e?.labels?.el?.value,
        ...(e?.aliases?.en || []).map(a => a.value),
        ...(e?.aliases?.el || []).map(a => a.value)
      ];
    }
    async function addEntities(ids, matches = new Map()) {
      await getEntities(ids);
      const items = ids.map(id => entities.get(id)).filter(e => e && points(e).some(p => inSearchArea(p)));
      await stage("Wikidata", () => placeTypes(items));
      const p131Ids = items.flatMap(e => claims(e, "P131").map(c => c.id)).filter(Boolean);
      const p17Ids = items.flatMap(e => claims(e, "P17").map(c => c.id)).filter(Boolean);
      await stage("Wikidata", () => getEntities([...p131Ids, ...p17Ids]));
      // Walk P131 one more hop (e.g. municipality -> regional unit) for clearer disambiguation.
      const parentP131Ids = [...new Set(p131Ids.flatMap(id => claims(entities.get(id), "P131").map(c => c.id)).filter(Boolean))].slice(0, 40);
      if (parentP131Ids.length) await stage("Wikidata", () => getEntities(parentP131Ids));
      for (const e of items) {
        const score = bestNameScore([...entityNames(e), matches.get(e.id)]);
        if (!isPlace(e) || !score) continue;
        if (new Set(points(e).map(p => `${p.latitude},${p.longitude}`)).size > 1) {
          warnings.add("A Wikidata place had conflicting coordinates and was skipped. Check Wikipedia or enter its location manually.");
          continue;
        }
        const immediateAdmin = claims(e, "P131").map(c => entities.get(c.id)).filter(Boolean);
        const parentAdmin = immediateAdmin.flatMap(a => claims(a, "P131").map(c => entities.get(c.id)).filter(Boolean));
        const countries = claims(e, "P17").map(c => entities.get(c.id)).filter(Boolean);
        const context = [...immediateAdmin, ...parentAdmin, ...countries]
          .map(a => a.labels?.en?.value || a.labels?.el?.value).filter(Boolean);
        const adminSearchText = [...immediateAdmin, ...parentAdmin, ...countries]
          .flatMap(a => [a.labels?.en?.value, a.labels?.el?.value]).filter(Boolean).join(" ");
        const description = [e.descriptions?.en?.value || e.descriptions?.el?.value, ...new Set(context)].filter(Boolean).join(" · ");
        if (score >= 0.9) {
          if (e.labels?.en?.value) crossLangNames.add(cleanQuery(e.labels.en.value));
          if (e.labels?.el?.value) crossLangNames.add(cleanQuery(e.labels.el.value));
        }
        const adminElLabels = [...immediateAdmin, ...parentAdmin, ...countries]
          .map(a => a.labels?.el?.value).filter(Boolean);
        const rawEn = e.labels?.en?.value || matches.get(e.id) || e.labels?.el?.value || primaryQuery;
        const rawEl = e.labels?.el?.value || "";
        const suggestedGreek = cleanPlaceName(rawEl, { lang: "el", adminLabels: adminElLabels });
        const suggestedName = !hasGreek(rawEn)
          ? cleanPlaceName(rawEn, { lang: "en" })
          : (suggestedGreek ? transliterateGreek(suggestedGreek) : "");
        for (const point of points(e).filter(p => inSearchArea(p))) candidates.push({
          id: `${e.id}:${point.latitude}:${point.longitude}`, entityId: e.id,
          name: rawEn, greek: rawEl, suggestedName, suggestedGreek,
          description, summary: "",
          latitude: roundCoord(point.latitude), longitude: roundCoord(point.longitude), score, settlement: isPlace(e, SETTLEMENT_TYPES),
          hintText: [e.labels?.en?.value, e.labels?.el?.value, e.descriptions?.en?.value, e.descriptions?.el?.value, adminSearchText].filter(Boolean).join(" "),
          source: "Wikidata", url: `https://www.wikidata.org/wiki/${e.id}`
        });
      }
    }
    async function wikidata() {
      const queries = [];
      const primaryLang = hasGreek(primaryQuery) ? "el" : "en";
      queries.push([primaryQuery, primaryLang, "20"]);
      if (cleanGreek && cleanGreek !== primaryQuery) queries.push([cleanGreek, "el", "20"]);
      if (name && name !== primaryQuery) queries.push([name, hasGreek(name) ? "el" : "en", "20"]);
      if (hasGreek(primaryQuery)) queries.push([primaryQuery, "en", "15"]);
      if (cleanHint) queries.push([`${primaryQuery} ${cleanHint}`, primaryLang, "15"]);
      const seen = new Set();
      for (const [search, language, limit] of queries) {
        const key = `${language}:${search}`;
        if (!search || seen.has(key)) continue;
        seen.add(key);
        const data = await api(WIKIDATA, { action: "wbsearchentities", search, language, uselang: "en", type: "item", limit });
        const hits = data.search || [];
        await addEntities(hits.map(h => h.id), new Map(hits.map(h => [h.id, h.match?.text || h.label])));
      }
      if (cleanHint) {
        const hinted = await api(WIKIDATA, { action: "query", list: "search", srsearch: `${primaryQuery} ${cleanHint} haswbstatement:P625`, srnamespace: "0", srlimit: "15" });
        await addEntities((hinted.query?.search || []).map(h => h.title));
      }
      // Irrelevant unfiltered hits must not suppress broader search.
      if (!candidates.length || includeWikipedia) {
        const fallbackQueries = [...new Set([
          primaryQuery,
          primaryQuery.split(" ").map(w => `${w}~2`).join(" "),
          ...(cleanGreek && cleanGreek !== primaryQuery ? [cleanGreek] : [])
        ])];
        for (const q of fallbackQueries) {
          const result = await api(WIKIDATA, { action: "query", list: "search", srsearch: `${q} haswbstatement:P625`, srnamespace: "0", srlimit: "15" });
          await addEntities((result.query?.search || []).map(h => h.title));
        }
      }
    }
    const wikiProps = lang => ({
      prop: "coordinates|langlinks|pageprops|description|extracts",
      ppprop: "wikibase_item|disambiguation",
      coprimary: "primary", coprop: "globe|type|country", colimit: "max",
      lllang: lang === "el" ? "en" : "el", lllimit: "max",
      exintro: "1", explaintext: "1", exsentences: "2", exlimit: "max"
    });
    async function wikiPages(lang, titles) {
      const pages = [];
      for (let i = 0; i < Math.min(titles.length, 80); i += 40) {
        const data = await api(WIKIPEDIA(lang), { action: "query", titles: titles.slice(i, i + 40).join("|"), redirects: "1", ...wikiProps(lang) });
        pages.push(...(data.query?.pages || []).filter(p => !p.missing).map(p => ({ ...p })));
        if (data.continue) warnings.add("Some Wikipedia results were omitted. Try a more specific place name.");
      }
      return pages;
    }
    async function addPages(pages, lang, linkedFromDisambiguation = false, { direct = false } = {}) {
      const located = pages.filter(p =>
        p.pageprops?.disambiguation === undefined &&
        p.coordinates?.some(c => c.primary && (!c.globe || c.globe === "earth") && (direct || inSearchArea({ latitude: c.lat, longitude: c.lon })))
      );
      // IDs are an exact cross-reference, never a join on a similar place name.
      await stage("Wikidata", async () => {
        await getEntities(located.map(p => p.pageprops?.wikibase_item).filter(Boolean));
        await placeTypes(located.map(p => entities.get(p.pageprops?.wikibase_item)).filter(Boolean));
      });
      for (const p of located) {
        const entity = entities.get(p.pageprops?.wikibase_item);
        if (!direct && !(entity ? isPlace(entity) : WIKI_PLACE.test(p.description || ""))) continue;
        const score = direct
          ? 1
          : bestNameScore([p.title, p.redirectTitle, ...entityNames(entity)]) ||
            Math.max(0, ...searchNames.map(q => leadAliasScore(q, p.title, p.snippet))) ||
            (linkedFromDisambiguation ? .7 : 0);
        if (!score) continue;
        const point = p.coordinates.find(c => c.primary && (!c.globe || c.globe === "earth") && (direct || inSearchArea({ latitude: c.lat, longitude: c.lon })));
        if (direct && !inSearchArea({ latitude: point.lat, longitude: point.lon })) {
          warnings.add("This Wikipedia page is outside the usual map research area—check its coordinates carefully.");
        }
        const description = p.description || entity?.descriptions?.en?.value || entity?.descriptions?.el?.value || "Geographic place";
        const summary = cleanSummary(p.extract, description);
        const enName = lang === "en"
          ? p.title
          : p.langlinks?.find(l => l.lang === "en")?.title || entity?.labels?.en?.value || p.title;
        const elName = lang === "el"
          ? p.title
          : p.langlinks?.find(l => l.lang === "el")?.title || entity?.labels?.el?.value || "";
        // Prefer unqualified Wikidata Greek label when shorter than a disambiguated Wikipedia title.
        const preferredEl = (entity?.labels?.el?.value && (!elName || entity.labels.el.value.length < elName.length))
          ? entity.labels.el.value
          : elName;
        const suggestedGreek = cleanPlaceName(preferredEl, { lang: "el" });
        const preferredEn = (entity?.labels?.en?.value && !hasGreek(entity.labels.en.value) && (!enName || entity.labels.en.value.length < enName.length))
          ? entity.labels.en.value
          : enName;
        const suggestedName = !hasGreek(preferredEn)
          ? cleanPlaceName(preferredEn, { lang: "en" })
          : (suggestedGreek ? transliterateGreek(suggestedGreek) : "");
        if (score >= 0.9) {
          if (enName && !hasGreek(enName)) crossLangNames.add(cleanQuery(enName));
          if (elName && hasGreek(elName)) crossLangNames.add(cleanQuery(elName));
        }
        candidates.push({
          id: `${lang}:${p.pageid}`, entityId: p.pageprops?.wikibase_item || null,
          name: enName, greek: elName, suggestedName, suggestedGreek,
          description, summary, latitude: roundCoord(point.lat), longitude: roundCoord(point.lon), score,
          settlement: entity ? isPlace(entity, SETTLEMENT_TYPES) : /^(village|town|city|community|human settlement|settlement|suburb|οικισμός|χωριό|πόλη)(?=\s|$)/iu.test(p.description || ""),
          hintText: [p.title, p.redirectTitle, enName, elName, description, summary].filter(Boolean).join(" "),
          source: lang === "el" ? "Greek Wikipedia" : "Wikipedia",
          url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(p.title.replaceAll(" ", "_"))}`
        });
      }
    }
    async function traverseDisambiguation(disambiguationPages) {
      // Two disambiguation pages, one level deep, at most 80 linked titles each.
      for (const page of disambiguationPages.slice(0, 2)) {
        const targets = page._lang === "el"
          ? [["el", page.title], ["en", page.langlinks?.find(l => l.lang === "en")?.title]]
          : [["en", page.title], ["el", page.langlinks?.find(l => l.lang === "el")?.title]];
        for (const [lang, title] of targets) {
          if (!title) continue;
          const data = await api(WIKIPEDIA(lang), { action: "query", titles: title, prop: "links", plnamespace: "0", pllimit: "80" });
          const titles = (data.query?.pages?.[0]?.links || []).map(l => l.title);
          if (data.continue) warnings.add("Some Wikipedia matches were omitted. Try a more specific place name.");
          if (titles.length) await addPages(await wikiPages(lang, titles), lang, true);
        }
      }
    }
    async function wikipediaDirect() {
      wikipediaSearched = true;
      const pages = await wikiPages(directUrl.lang, [directUrl.title]);
      if (!pages.length) {
        warnings.add("That Wikipedia page could not be found. Check the URL or try searching by name.");
        return;
      }
      const disambig = pages.filter(p => p.pageprops?.disambiguation !== undefined);
      if (disambig.length) {
        warnings.add("That Wikipedia link is a disambiguation page. Choose one of the specific places below.");
        await traverseDisambiguation(disambig.map(p => ({ ...p, _lang: directUrl.lang })));
        return;
      }
      await addPages(pages, directUrl.lang, false, { direct: true });
      if (!candidates.length) {
        warnings.add("That Wikipedia page has no coordinates. Try another article or enter the location manually.");
      }
    }
    async function searchWikiLang(lang, queries, disambiguation) {
      for (const q of [...new Set(queries.filter(Boolean))]) {
        const data = await api(WIKIPEDIA(lang), { action: "query", list: "search", srsearch: q, srnamespace: "0", srlimit: "15", srprop: "snippet|redirecttitle" });
        const titles = (data.query?.search || []).map(p => p.title);
        if (!titles.length) continue;
        const pages = await wikiPages(lang, titles);
        for (const page of pages) {
          const hit = data.query.search.find(h => h.title === page.title);
          page.snippet = hit?.snippet; page.redirectTitle = hit?.redirecttitle;
        }
        await addPages(pages, lang);
        for (const p of pages.filter(p => p.pageprops?.disambiguation !== undefined && bestNameScore([p.title]))) {
          disambiguation.set(`${lang}:${p.pageid}`, { ...p, _lang: lang });
        }
      }
    }
    async function wikipedia() {
      wikipediaSearched = true;
      const disambiguation = new Map();
      const latinTerm = name && !hasGreek(name) ? name : [...crossLangNames].find(n => n && !hasGreek(n)) || "";
      const greekTerm = cleanGreek || (hasGreek(name) ? name : "") || [...crossLangNames].find(n => n && hasGreek(n)) || "";

      if (greekTerm || hasGreek(cleanHint)) {
        const elBase = greekTerm || cleanHint;
        await searchWikiLang("el", [
          greekTerm && cleanHint ? `${greekTerm} ${cleanHint}` : "",
          elBase,
          elBase.split(" ").map(w => `${w}~2`).join(" ")
        ], disambiguation);
      }

      // Re-check discovered English term after Greek search so Greek-only queries also search English Wikipedia.
      const enBase = latinTerm || [...crossLangNames].find(n => n && !hasGreek(n)) || (!hasGreek(primaryQuery) ? primaryQuery : "");
      if (enBase) {
        await searchWikiLang("en", [
          cleanHint ? `${enBase} ${cleanHint}` : "",
          enBase,
          enBase.split(" ").map(w => `${w}~2`).join(" ")
        ], disambiguation);
      }

      // Re-check discovered Greek term after English search so English-only queries also search Greek Wikipedia.
      if (!greekTerm && !hasGreek(cleanHint)) {
        const discoveredGreek = [...crossLangNames].find(n => n && hasGreek(n));
        if (discoveredGreek) {
          await searchWikiLang("el", [
            cleanHint ? `${discoveredGreek} ${cleanHint}` : "",
            discoveredGreek
          ], disambiguation);
        }
      }
      await traverseDisambiguation([...disambiguation.values()]);
    }
    try {
      if (directUrl) {
        await stage("Wikipedia", wikipediaDirect);
      } else {
        await stage("Wikidata", wikidata);
        if (!candidates.length || includeWikipedia || cleanHint) await stage("Wikipedia", wikipedia);
      }
      const hasCoords = r => r.type === "village" && Number.isFinite(r.metadata?.latitude) && Number.isFinite(r.metadata?.longitude);
      const subregionAnchors = subregion
        ? records.filter(r => hasCoords(r) && r.metadata.region === region && r.metadata.subregion === subregion)
        : [];
      const regionAnchors = records.filter(r => hasCoords(r) && r.metadata.region === region);
      const anchors = subregionAnchors.length ? subregionAnchors : regionAnchors;
      const anchorScope = subregionAnchors.length ? "subregion" : "region";
      const anchorWeight = subregionAnchors.length ? 1 : 0.8;

      const unique = new Map();
      for (const c of candidates) {
        const key = c.entityId || c.id;
        const existing = unique.get(key);
        // Keep each provider's coordinates intact; no name-based cross-provider merge.
        if (!existing || (!existing.greek && c.greek) || (!existing.summary && c.summary)) {
          unique.set(key, existing ? {
            ...existing,
            greek: existing.greek || c.greek,
            suggestedGreek: existing.suggestedGreek || c.suggestedGreek,
            suggestedName: existing.suggestedName || c.suggestedName,
            summary: existing.summary || c.summary,
            hintText: `${existing.hintText} ${c.hintText}`
          } : c);
        }
      }
      const scored = [...unique.values()].map(c => {
        let nearest = null;
        let proximity = 0;
        if (anchors.length) {
          let bestAnchor = null;
          let minKm = Infinity;
          for (const a of anchors) {
            const km = distance(c, a.metadata);
            if (km < minKm) { minKm = km; bestAnchor = a; }
          }
          proximity = proximityScore(minKm) * anchorWeight;
          nearest = {
            name: bestAnchor.metadata.names?.en || bestAnchor.metadata.names?.el || "",
            distanceKm: Math.round(minKm),
            scope: anchorScope
          };
        }
        const hintBoost = computeHintBoost(c.hintText);
        const total = c.score * 100 + (c.settlement ? 10 : 0) + proximity + hintBoost;
        return { ...c, nearest, total };
      });
      const ranked = scored.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "en"));
      return {
        candidates: ranked.slice(0, 8).map(({ score, settlement, entityId, hintText, total, ...c }) => c),
        wikipediaSearched,
        warnings: [...warnings],
        limited: ranked.length > 8
      };
    } finally { active--; }
  };
}
