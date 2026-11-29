// Lazy-loaded MapLibre mini-map for visual disambiguation of location lookup candidates.
// Uses only same-origin vendored MapLibre GL JS and /map-data/ tiles (zero external requests).
let maplibrePromise = null;

async function loadMapLibre() {
  if (!maplibrePromise) {
    maplibrePromise = Promise.all([
      import("/vendor/maplibre-gl.mjs"),
      import("/map-styles.js")
    ]).then(([ml, styles]) => {
      ml.setWorkerUrl(new URL("/vendor/maplibre-gl-worker.mjs", window.location.href).href);
      return { ml, styles };
    });
  }
  return maplibrePromise;
}

function distanceKm(a, b) {
  const r = Math.PI / 180;
  const h = Math.sin((a.latitude - b.latitude) * r / 2) ** 2 +
    Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin((a.longitude - b.longitude) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function createLookupMap(container) {
  const canvas = document.createElement("div");
  canvas.className = "lookup-map-canvas";
  const legend = document.createElement("p");
  legend.className = "lookup-map-legend muted";
  legend.textContent = "Numbered pins are search matches; teal dots are your already-mapped villages in this area. Click a pin to highlight its entry.";
  container.append(canvas, legend);

  let ml = null;
  let map = null;
  let failed = false;
  let candidateMarkers = [];
  let nearbyMarkers = [];
  let currentCandidates = [];
  let activeIndex = -1;

  function clearMarkers() {
    for (const marker of [...candidateMarkers, ...nearbyMarkers]) marker.remove();
    candidateMarkers = [];
    nearbyMarkers = [];
    currentCandidates = [];
    activeIndex = -1;
  }

  async function ensureMap() {
    if (failed) return null;
    if (map) return map;
    try {
      const loaded = await loadMapLibre();
      ml = loaded.ml;
      map = new ml.Map({
        container: canvas,
        style: loaded.styles.createMapStyle("streets", { language: "en" }),
        center: [23.0, 39.2],
        zoom: 6,
        maxZoom: 16,
        attributionControl: false
      });
      map.addControl(new ml.NavigationControl({ showCompass: false }), "top-right");
      map.on("error", () => { /* Ignore tile fetch errors when offline or unproxied. */ });
      return map;
    } catch {
      failed = true;
      container.hidden = true;
      return null;
    }
  }

  function setActive(index) {
    activeIndex = index;
    candidateMarkers.forEach((marker, i) => {
      const el = marker.getElement();
      el.classList.toggle("is-active", i === index);
      el.style.zIndex = i === index ? "20" : "10";
    });
  }

  return {
    async show(candidates, nearbyVillages = [], onSelect = () => {}) {
      clearMarkers();
      if (!candidates.length || failed) {
        container.hidden = true;
        return false;
      }
      container.hidden = false;
      const instance = await ensureMap();
      if (!instance) return false;
      currentCandidates = candidates;

      for (const village of nearbyVillages) {
        if (!Number.isFinite(village.latitude) || !Number.isFinite(village.longitude)) continue;
        const dot = document.createElement("div");
        dot.className = "lookup-nearby-dot";
        dot.title = `${village.name} (already mapped)`;
        const marker = new ml.Marker({ element: dot })
          .setLngLat([village.longitude, village.latitude])
          .addTo(instance);
        nearbyMarkers.push(marker);
      }

      candidates.forEach((candidate, index) => {
        const pin = document.createElement("button");
        pin.type = "button";
        pin.className = "lookup-pin";
        pin.textContent = String(index + 1);
        pin.title = `${index + 1}. ${candidate.name}`;
        pin.setAttribute("aria-label", `Highlight match ${index + 1}: ${candidate.name}`);
        pin.addEventListener("click", (event) => {
          event.stopPropagation();
          setActive(index);
          onSelect(index);
        });
        const marker = new ml.Marker({ element: pin })
          .setLngLat([candidate.longitude, candidate.latitude])
          .addTo(instance);
        candidateMarkers.push(marker);
      });

      instance.resize();
      const bounds = new ml.LngLatBounds();
      for (const c of candidates) bounds.extend([c.longitude, c.latitude]);
      // Include nearby mapped anchors within 120 km of any candidate for broader regional context.
      for (const v of nearbyVillages) {
        if (candidates.some(c => distanceKm(c, v) <= 120)) bounds.extend([v.longitude, v.latitude]);
      }
      if (candidates.length === 1 && bounds.getNorthEast().lng === bounds.getSouthWest().lng && bounds.getNorthEast().lat === bounds.getSouthWest().lat) {
        instance.jumpTo({ center: [candidates[0].longitude, candidates[0].latitude], zoom: 7 });
      } else {
        instance.fitBounds(bounds, { padding: 40, maxZoom: 7.5, duration: 0 });
      }
      return true;
    },

    focus(index) {
      if (!map || index < 0 || index >= currentCandidates.length) return;
      if (activeIndex !== index) setActive(index);
      const c = currentCandidates[index];
      map.easeTo({ center: [c.longitude, c.latitude], zoom: Math.max(map.getZoom(), 8.5), duration: 300 });
    },

    clear() {
      clearMarkers();
      container.hidden = true;
    }
  };
}
