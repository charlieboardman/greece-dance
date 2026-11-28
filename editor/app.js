import { newPlacePath, recordId, hierarchyRecords, availableSubregions } from "./places.js";
import { mountLocationLookup } from "./location-lookup.js";

const $ = (id) => document.getElementById(id);
let csrf = "";
let snapshot = null;
let current = null;
let proposal = null;
let dirty = false;
let busy = false;
let serverBusy = true;
let pending = null;
let polling = false;
let locationLookup = null;
const storageKey = "dance-editor-draft-v1";
const villageLocationStorageKey = "national-dance-ministry-map-editor-last-village-location-v1";
const fields = ["name-en", "name-el", "color", "latitude", "longitude", "region", "subregion", "info-en", "info-el", "delete"];

function lastVillageLocation() {
  try {
    const location = JSON.parse(sessionStorage.getItem(villageLocationStorageKey));
    const region = snapshot.records.find(record => record.type === "region" && recordId(record) === location?.region);
    if (!region) return {};
    const subregion = snapshot.records.find(record => record.type === "subregion" && recordId(record) === location.subregion && record.metadata.region === location.region);
    return { metadata: { region: location.region, subregion: subregion ? location.subregion : null } };
  } catch { return {}; }
}
function rememberVillageLocation() {
  const change = pending?.change;
  if (change?.action === "create" && current?.type === "village") {
    // Use the confirmed submission, including when recovering a save after reload.
    try {
      sessionStorage.setItem(villageLocationStorageKey, JSON.stringify({ region: change.metadata.region, subregion: change.metadata.subregion }));
    } catch { /* Optional defaults must not interrupt successful save handling. */ }
  }
}

function persistDraft() {
  if (!current) return;
  const values = Object.fromEntries(fields.map(id => [id, $(id).type === "checkbox" ? $(id).checked : $(id).value]));
  sessionStorage.setItem(storageKey, JSON.stringify({ current, values, proposal, pending, dirty }));
}
function restoreDraft() {
  const saved = sessionStorage.getItem(storageKey);
  if (!saved) return;
  try {
    const draft = JSON.parse(saved);
    openRecord(draft.current, draft.current.creating);
    current = draft.current; // Preserve the loaded revision, never rebase a draft silently.
    fillLocations(draft.values.region, draft.values.subregion);
    for (const id of fields) {
      if ($(id).type === "checkbox") $(id).checked = draft.values[id];
      else $(id).value = draft.values[id];
    }
    proposal = draft.proposal; pending = draft.pending; dirty = draft.dirty;
    renderInfo();
    persistDraft();
    if (proposal) { $("preview").hidden = false; $("changes").textContent = "Your previous save is retained. Retry it to recover, or preview your draft again."; }
  } catch { status("Could not restore the saved draft.", true); }
}
function controls() {
  document.querySelectorAll("button").forEach(button => { button.disabled = busy || (serverBusy && button.closest("#workspace")); });
  document.querySelectorAll("#edit input, #edit select, #edit textarea").forEach(input => {
    input.disabled = busy || serverBusy || (input.id === "region" && current?.type === "region");
  });
  $("processing").hidden = !serverBusy;
  $("submit").textContent = busy || serverBusy ? "Please wait…" : "Save changes";
  locationLookup?.sync();
}
async function saved(operation) {
  const recordPath = pending?.change.path;
  rememberVillageLocation();
  pending = null; proposal = null; dirty = false;
  sessionStorage.removeItem(storageKey);
  await refresh();
  const record = snapshot.records.find(record => record.path === recordPath);
  if (record) openRecord(record);
  else { current = null; $("edit").hidden = true; $("preview").hidden = true; $("empty").hidden = false; }
  status("Saved and live. Refresh the map to see your changes.");
}
async function checkProcessing() {
  const result = await api(`status${pending ? `?id=${encodeURIComponent(pending.submissionId)}` : ""}`);
  const wasBusy = serverBusy;
  serverBusy = result.busy;
  controls();
  if (!serverBusy && pending && result.operation?.submissionId === pending.submissionId) {
    if (result.operation.state === "completed") await saved(result.operation);
    else if (result.operation.state === "failed") status(result.operation.error, true);
  } else if (wasBusy && !serverBusy && snapshot && !dirty && !pending) {
    const recordPath = current?.path;
    await refresh();
    const record = snapshot.records.find(record => record.path === recordPath);
    if (record) openRecord(record);
    else if (recordPath) { current = null; $("edit").hidden = true; $("preview").hidden = true; $("empty").hidden = false; }
  }
}
async function initialize() {
  await checkProcessing();
  while (serverBusy) { await new Promise(resolve => setTimeout(resolve, 1500)); await checkProcessing(); }
  await refresh(); restoreDraft(); await checkProcessing();
}

function status(message, error = false) { $("status").textContent = message; $("status").classList.toggle("error", error); }
function invalidate() { proposal = null; pending = null; $("preview").hidden = true; dirty = true; }
async function api(endpoint, body, signal) {
  const response = await fetch(`/api/editor/${endpoint}`, {
    method: body === undefined ? "GET" : "POST", credentials: "same-origin",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(35000)]) : AbortSignal.timeout(body === undefined ? 15000 : 120000),
    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401) { $("login").hidden = false; $("workspace").hidden = true; }
    const error = new Error(result.error || "The request failed."); error.status = response.status; throw error;
  }
  return result;
}
async function perform(task) {
  if (busy) return;
  busy = true;
  controls();
  try { await task(); } catch (error) {
    if (error.status === 423) serverBusy = true;
    status(error.message, true);
  }
  finally { busy = false; controls(); }
}
function displayRecords() {
  const query = $("search").value.trim().toLocaleLowerCase();
  $("records").replaceChildren();
  for (const { record, depth } of hierarchyRecords(snapshot.records)) {
    if (query && !`${record.path} ${record.metadata.names.en} ${record.metadata.names.el}`.toLocaleLowerCase().includes(query)) continue;
    const option = new Option(`${"\u00a0\u00a0".repeat(depth)}${record.metadata.names.en} · ${record.type}`, record.path);
    option.dataset.type = record.type;
    $("records").append(option);
  }
  $("records").value = current?.path || "";
}
function fillSubregions(selected = $("subregion").value) {
  $("subregion").replaceChildren(new Option("None", ""));
  for (const record of availableSubregions(snapshot.records, $("region").value)) {
    $("subregion").append(new Option(record.metadata.names.en, recordId(record)));
  }
  $("subregion").value = [...$("subregion").options].some(option => option.value === selected) ? selected : "";
}
function fillLocations(region = $("region").value, subregion = $("subregion").value) {
  $("region").replaceChildren(new Option("Select a region…", ""));
  for (const record of snapshot.records.filter(r => r.type === "region").sort((a,b) => a.metadata.names.en.localeCompare(b.metadata.names.en, "en"))) {
    $("region").append(new Option(record.metadata.names.en, recordId(record)));
  }
  if (region) {
    if (![...$("region").options].some(option => option.value === region)) $("region").append(new Option("Previously selected region (unavailable)", region));
    $("region").value = region;
  } else {
    $("region").value = "";
  }
  fillSubregions(subregion);
  if (subregion && ![...$("subregion").options].some(option => option.value === subregion)) {
    $("subregion").append(new Option("Previously selected subregion (unavailable)", subregion));
    $("subregion").value = subregion;
  }
}
async function refresh() {
  snapshot = await api("content"); displayRecords(); fillLocations();
}
function canDiscard() { return !dirty || window.confirm("Discard this unsent draft and select another record?"); }
function openRecord(record, creating = false) {
  sessionStorage.removeItem(storageKey);
  current = { ...record, creating, base: snapshot.revision };
  $("edit").reset();
  $("edit").hidden = false; $("empty").hidden = true;
  $("heading").textContent = `${creating ? "Add" : "Edit"} ${record.type}`;
  $("location-fields").hidden = record.type === "region";
  $("region").disabled = record.type === "region";
  $("subregion-label").hidden = record.type !== "village";
  $("color-label").hidden = record.type !== "region";
  $("village-fields").hidden = record.type !== "village";
  $("latitude").required = $("longitude").required = record.type === "village";
  $("delete-label").hidden = creating;
  $("name-en").value = record.metadata?.names?.en || "";
  $("name-el").value = record.metadata?.names?.el || "";
  $("color").value = record.metadata?.color || "#336699";
  $("latitude").value = record.metadata?.latitude ?? "";
  $("longitude").value = record.metadata?.longitude ?? "";
  for (const language of ["en", "el"]) $(`info-${language}`).value = record.info?.[language] || "";
  fillLocations(record.metadata?.region || "", record.metadata?.subregion || ""); renderInfo(); invalidate(); dirty = false; locationLookup?.sync();
}
function changeFromForm() {
  let path = current.path;
  if (current.creating) {
    path = newPlacePath(current.type, $("name-en").value, snapshot.records);
  }
  const action = current.creating ? "create" : $("delete").checked ? "delete" : "update";
  if (action === "delete") return { action, path };
  const metadata = { names: { en: $("name-en").value.trim(), el: $("name-el").value.trim() } };
  if (current.type !== "region") metadata.region = $("region").value;
  if (current.type === "village") metadata.subregion = $("subregion").value || null;
  if (current.type === "region") metadata.color = $("color").value;
  if (current.type === "village") Object.assign(metadata, { latitude: Number($("latitude").value), longitude: Number($("longitude").value) });
  return { action, path, metadata, ...(current.type === "village" ? { info: { en: $("info-en").value, el: $("info-el").value } } : {}) };
}
const renderer = new window.marked.Renderer();
const escape = (text) => text.replace(/[&<>"']/gu, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
renderer.html = ({ text }) => escape(text);
renderer.image = ({ text }) => escape(text);
function renderInfo() {
  for (const language of ["en", "el"]) {
    const text = $(`info-${language}`).value || $("info-en").value;
    $(`render-${language}`).innerHTML = window.DOMPurify.sanitize(window.marked.parse(text, { renderer, async: false }));
  }
}
function previewText(filename, text) {
  if (text === null) return "(Not present)";
  if (!filename.endsWith(".json")) return text;
  const metadata = JSON.parse(text);
  const nameFor = (collection, id) => snapshot.records.find(record => record.path === `${collection}/${id}`)?.metadata.names.en || "Unavailable";
  const lines = [`English name: ${metadata.names.en}`, `Greek name: ${metadata.names.el}`];
  if (metadata.region) lines.push(`Region: ${nameFor("regions", metadata.region)}`);
  if ("subregion" in metadata) lines.push(`Subregion: ${metadata.subregion === null ? "None" : nameFor("subregions", metadata.subregion)}`);
  if (metadata.color) lines.push(`Color: ${metadata.color}`);
  if ("latitude" in metadata) lines.push(`Latitude: ${metadata.latitude}`, `Longitude: ${metadata.longitude}`);
  return lines.join("\n");
}
function showChanges(changes) {
  $("changes").replaceChildren();
  for (const change of changes) {
    const details = document.createElement("details"); details.open = true;
    const summary = document.createElement("summary"); const field = change.path.split("/").at(-1);
    const label = field === "info.en.md" ? "English info" : field === "info.el.md" ? "Greek info" : "Details";
    summary.textContent = `${$("name-en").value.trim()} · ${label}`;
    const pair = document.createElement("div"); pair.className = "pair";
    for (const [label, text] of [["Before", change.before], ["After", change.after]]) {
      const column = document.createElement("div");
      const heading = document.createElement("h3"); heading.textContent = label;
      const pre = document.createElement("pre"); pre.textContent = previewText(change.path, text);
      column.append(heading, pre); pair.append(column);
    }
    details.append(summary, pair); $("changes").append(details);
  }
  $("preview").hidden = false;
  $("preview").scrollIntoView({ block: "start", behavior: "smooth" });
}

$("login").addEventListener("submit", (event) => {
  event.preventDefault(); perform(async () => {
    ({ csrf } = await api("login", { password: new FormData(event.target).get("password") }));
    event.target.reset(); $("login").hidden = true; $("workspace").hidden = false; $("logout").hidden = false;
    status("Loading the latest map content…");
    await initialize();
    if ($("status").textContent === "Loading the latest map content…") status("");
  });
});
$("logout").addEventListener("click", () => {
  if (!canDiscard()) return;
  perform(async () => { await api("logout", {}); sessionStorage.removeItem(storageKey); sessionStorage.removeItem(villageLocationStorageKey); dirty = false; location.reload(); });
});
$("refresh").addEventListener("click", () => perform(async () => {
  await refresh(); proposal = null; $("preview").hidden = true;
  status("Latest map content loaded. Your draft and its original version are kept. If there is a conflict, reopen the record to start from the latest version.");
}));
$("search").addEventListener("input", () => displayRecords());
$("records").addEventListener("change", () => {
  if (busy || serverBusy || !canDiscard()) { $("records").value = current?.path || ""; return; }
  openRecord(snapshot.records.find((record) => record.path === $("records").value));
});
for (const type of ["region", "subregion", "village"]) $("new-" + type).addEventListener("click", () => {
  if (!canDiscard()) return;
  if (type !== "region" && !snapshot.records.some((r) => r.type === "region")) return status("Add a region first.", true);
  openRecord(type === "village" ? { type, ...lastVillageLocation() } : { type }, true);
});
$("region").addEventListener("change", () => { fillSubregions(); invalidate(); persistDraft(); });
$("edit").addEventListener("input", event => {
  if (fields.includes(event.target.id)) { invalidate(); renderInfo(); persistDraft(); }
});
locationLookup = mountLocationLookup({
  request: (body, signal) => api("find-location", body, signal),
  context: () => ({
    query: $("name-en").value.trim(),
    greekQuery: $("name-el").value.trim(),
    region: $("region").value,
    subregion: $("subregion").value || null
  }),
  nearbyVillages: () => {
    if (!snapshot?.records) return [];
    const region = $("region").value;
    const subregion = $("subregion").value || null;
    const hasCoords = r => r.type === "village" && Number.isFinite(r.metadata?.latitude) && Number.isFinite(r.metadata?.longitude);
    const inSub = subregion
      ? snapshot.records.filter(r => hasCoords(r) && r.metadata.region === region && r.metadata.subregion === subregion)
      : [];
    const list = inSub.length ? inSub : snapshot.records.filter(r => hasCoords(r) && r.metadata.region === region);
    return list.map(r => ({
      name: r.metadata.names?.en || r.metadata.names?.el || "",
      latitude: r.metadata.latitude,
      longitude: r.metadata.longitude
    }));
  },
  editable: () => current?.type === "village" && !busy && !serverBusy && !$("delete").checked && !$("workspace").hidden
});
$("edit").addEventListener("submit", (event) => {
  event.preventDefault(); perform(async () => {
    const request = { base: current.base, change: changeFromForm() };
    const preview = await api("preview", request);
    // Keep exactly the data previewed, even if the form changes while the request runs.
    if (JSON.stringify(request.change) !== JSON.stringify(changeFromForm())) return status("The draft changed during preview. Preview it again.");
    proposal = { ...request, previewHash: preview.previewHash, submissionId: crypto.randomUUID() };
    showChanges(preview.changes); persistDraft(); status("Review the changes below, then save them.");
  });
});
$("submit").addEventListener("click", () => perform(async () => {
  if (!proposal) return;
  const submitted = proposal;
  pending = submitted; persistDraft();
  status("Saving and publishing your changes…");
  const result = await api("submit", submitted);
  await saved(result);
}));
window.addEventListener("beforeunload", (event) => { if (dirty) { event.preventDefault(); event.returnValue = ""; } });
try {
  ({ csrf } = await api("session")); $("workspace").hidden = false; $("logout").hidden = false;
  await perform(initialize);
} catch (error) { $("login").hidden = false; status(error.message); }
setInterval(async () => {
  if (busy || polling || $("workspace").hidden) return;
  polling = true;
  try { await checkProcessing(); }
  catch (error) { serverBusy = true; controls(); status("Could not check save status. Reconnecting; your draft is kept.", true); }
  finally { polling = false; }
}, 2000);
