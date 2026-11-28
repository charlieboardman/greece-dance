// Self-contained, optional village-form assistance. The editor owns draft/save state;
// this module emits one normal input event only after an explicit candidate choice.
import { createLookupMap } from "./lookup-map.js";

export function mountLocationLookup({ request, context, editable, nearbyVillages = () => [] }) {
  const $ = id => document.getElementById(id);
  const root = $("location-lookup");
  const controlsRow = document.createElement("div");
  controlsRow.className = "lookup-controls";
  const hintLabel = document.createElement("label");
  hintLabel.className = "lookup-hint-label";
  hintLabel.setAttribute("for", "lookup-hint");
  const hintTitle = document.createElement("span");
  hintTitle.textContent = "Narrow search ";
  const hintSmall = document.createElement("small");
  hintSmall.textContent = "Optional: municipality, regional unit, or a Wikipedia URL";
  const hint = document.createElement("input");
  hint.type = "search"; hint.id = "lookup-hint"; hint.maxLength = 200;
  hint.placeholder = "e.g. Imathia, Veroia, or https://en.wikipedia.org/wiki/…";
  hintLabel.append(hintTitle, hintSmall, hint);
  const find = document.createElement("button");
  find.type = "button"; find.id = "find-location"; find.textContent = "Find location";
  controlsRow.append(hintLabel, find);

  const message = document.createElement("p");
  message.id = "lookup-status"; message.setAttribute("role", "status");
  const mapContainer = document.createElement("div");
  mapContainer.id = "lookup-map"; mapContainer.hidden = true;
  const mapPreview = createLookupMap(mapContainer);

  const results = document.createElement("ul"); results.id = "lookup-results";
  const englishLabel = document.createElement("label"); englishLabel.className = "check";
  const english = document.createElement("input"); english.type = "checkbox"; english.id = "lookup-use-english";
  englishLabel.append(english, "Also use the suggested English name");
  const greekLabel = document.createElement("label"); greekLabel.className = "check";
  const greek = document.createElement("input"); greek.type = "checkbox"; greek.id = "lookup-use-greek";
  greekLabel.append(greek, "Also use the suggested Greek name (may include a region or a modern name)");
  const more = document.createElement("button"); more.type = "button"; more.id = "lookup-more";
  more.className = "secondary"; more.textContent = "Search more matches, including Wikipedia";
  root.append(controlsRow, message, mapContainer, englishLabel, greekLabel, results, more);

  let controller = null;
  let generation = 0;
  let applying = false;
  let resultKey = "";
  let resultItems = [];

  const key = () => JSON.stringify([context(), hint.value.trim(), ...["name-el", "latitude", "longitude"].map(id => $(id).value)]);
  const clear = ({ resetHint = false } = {}) => {
    generation++;
    controller?.abort(); controller = null;
    if (resetHint) hint.value = "";
    results.replaceChildren(); resultItems = [];
    mapPreview.clear();
    more.hidden = true; englishLabel.hidden = true; greekLabel.hidden = true;
    message.textContent = ""; resultKey = "";
    sync();
  };
  function sync() {
    const disabled = !editable();
    if (disabled && controller) clear();
    hint.disabled = disabled || !!controller;
    find.disabled = disabled || !!controller;
    more.disabled = disabled || !!controller;
    english.disabled = disabled;
    greek.disabled = disabled;
    results.querySelectorAll("button").forEach(button => { button.disabled = disabled; });
    root.setAttribute("aria-busy", String(!!controller));
    find.textContent = controller ? "Finding places…" : "Find location";
  }
  function link(text, href) {
    const a = document.createElement("a"); a.textContent = text;
    a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer";
    return a;
  }
  function highlightItem(index, { scroll = false } = {}) {
    resultItems.forEach((li, i) => li.classList.toggle("is-active", i === index));
    if (scroll && resultItems[index]) {
      resultItems[index].scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }
  function formatNearest(nearest) {
    if (!nearest || !Number.isFinite(nearest.distanceKm)) return "";
    const km = nearest.distanceKm < 1 ? "<1 km" : `~${nearest.distanceKm} km`;
    const scope = nearest.scope === "subregion" ? "same subregion" : "same region";
    return nearest.name ? `${km} from ${nearest.name} (${scope})` : `${km} from nearest mapped village (${scope})`;
  }
  function show(candidates) {
    results.replaceChildren();
    resultItems = [];
    const enEmpty = !$("name-en").value.trim();
    english.checked = enEmpty;
    englishLabel.hidden = !enEmpty || !candidates.some(c => c.name && c.name !== c.greek);
    greek.checked = !$("name-el").value.trim();
    greekLabel.hidden = !candidates.some(c => c.greek);
    candidates.forEach((candidate, index) => {
      const li = document.createElement("li");
      const header = document.createElement("div");
      header.className = "lookup-result-header";
      const badge = document.createElement("span");
      badge.className = "lookup-badge";
      badge.textContent = String(index + 1);
      const title = document.createElement("strong");
      title.textContent = [candidate.name, candidate.greek].filter(Boolean).join(" · ");
      header.append(badge, title);

      const metaParts = [candidate.description, formatNearest(candidate.nearest)].filter(Boolean);
      const detail = document.createElement("p");
      detail.className = "lookup-meta";
      detail.textContent = metaParts.join(" · ");

      const summary = candidate.summary ? document.createElement("p") : null;
      if (summary) {
        summary.className = "lookup-summary muted";
        summary.textContent = candidate.summary;
      }

      const coordinates = document.createElement("p");
      coordinates.textContent = `${candidate.latitude}, ${candidate.longitude}${candidate.greek ? "" : " · No Greek name available"}`;

      const actions = document.createElement("div"); actions.className = "lookup-actions";
      const use = document.createElement("button"); use.type = "button"; use.textContent = "Use these coordinates";
      use.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!editable() || controller || resultKey !== key()) return clear();
        applying = true;
        $("latitude").value = candidate.latitude;
        $("longitude").value = candidate.longitude;
        if (!englishLabel.hidden && english.checked && candidate.name) $("name-en").value = candidate.name;
        if (greek.checked && candidate.greek) $("name-el").value = candidate.greek;
        // Normal input handling invalidates previews and persists the complete draft.
        $("latitude").dispatchEvent(new Event("input", { bubbles: true }));
        applying = false;
        clear();
        message.textContent = "Location filled. Check the coordinates and names before saving.";
      });
      const map = new URL("https://www.openstreetmap.org/");
      map.search = new URLSearchParams({ mlat: candidate.latitude, mlon: candidate.longitude });
      map.hash = `map=12/${candidate.latitude}/${candidate.longitude}`;
      actions.append(use, link(candidate.source, candidate.url), link("View on map ↗", map.href));

      li.addEventListener("click", () => {
        highlightItem(index);
        mapPreview.focus(index);
      });
      li.addEventListener("mouseenter", () => {
        highlightItem(index);
        mapPreview.focus(index);
      });

      li.append(header, detail, ...(summary ? [summary] : []), coordinates, actions);
      results.append(li);
      resultItems.push(li);
    });

    if (candidates.length) {
      mapPreview.show(candidates, nearbyVillages(), (index) => highlightItem(index, { scroll: true }));
    } else {
      mapPreview.clear();
    }
  }
  async function search(includeWikipedia = false) {
    if (!editable() || controller) return;
    clear();
    const input = context();
    const hintValue = hint.value.trim();
    if (!input.query.trim() && !input.greekQuery.trim() && !hintValue) {
      message.textContent = "Enter an English or Greek place name, or paste a Wikipedia URL first.";
      return;
    }
    const started = ++generation;
    const startedKey = key();
    controller = new AbortController();
    sync(); message.textContent = "Searching Wikidata and Wikipedia…";
    try {
      const result = await request({ ...input, hint: hintValue, includeWikipedia }, controller.signal);
      if (started !== generation || startedKey !== key() || !editable()) return;
      resultKey = startedKey;
      show(result.candidates);
      more.hidden = result.wikipediaSearched;
      message.textContent = [result.candidates.length
        ? "Choose a place after checking its location. Nothing is filled automatically."
        : "No matching places found. Try narrowing with a municipality, pasting a Wikipedia URL, or entering coordinates manually.",
      result.limited ? "Showing the first eight matches; try narrowing the search with a municipality or Wikipedia URL." : "",
      ...(result.warnings || [])].filter(Boolean).join(" ");
    } catch (error) {
      if (started !== generation) return;
      message.textContent = error.message || "Lookup unavailable. You can enter the location manually.";
    } finally {
      if (started === generation) { controller = null; sync(); }
    }
  }
  find.addEventListener("click", () => search());
  more.addEventListener("click", () => search(true));
  hint.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); search(); }
  });
  hint.addEventListener("input", () => {
    if (resultKey || controller) clear();
  });
  $("edit").addEventListener("reset", () => clear({ resetHint: true }));
  for (const event of ["input", "change"]) $("edit").addEventListener(event, e => {
    if (!applying && ["name-en", "name-el", "region", "subregion", "latitude", "longitude", "delete"].includes(e.target.id)) clear();
  });
  clear({ resetHint: true });
  return { sync, clear };
}
