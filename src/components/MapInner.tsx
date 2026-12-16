"use client";

import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import type { LatLng, LiveBus } from "@/lib/geo";

// Kathmandu — the seeded operator's home.
const CENTER: [number, number] = [85.324, 27.7172];

// Building palette: eight hue families (render, terracotta, ochre,
// sage, slate, dusty rose, teal concrete, warm grey) x three tones.
// Family is hashed from the OSM way id — heights repeat all over the
// valley, so height alone painted whole neighbourhoods one colour.
// Tone still follows height so tall blocks stay visually heavier.
const BUILDING_PALETTE: Array<[string, string, string]> = [
  ["#e3d3ae", "#eee0c2", "#c9b489"],
  ["#d98e63", "#e6a67f", "#b06f4c"],
  ["#dfae4e", "#ecc470", "#b8892f"],
  ["#8fae72", "#a6c386", "#6f8c57"],
  ["#7f97ad", "#9aafc2", "#5f7a90"],
  ["#c98d8d", "#dba6a6", "#a86f6f"],
  ["#7fb3ad", "#98c8c2", "#5f918c"],
  ["#b09a86", "#c3ae9a", "#8d7866"],
];

// Family comes from a golden-ratio hash of the OSM way id. Heights
// can't do it: almost every block in the valley is 3-4 storeys, so
// height buckets painted whole neighbourhoods one colour. Ids are
// consecutive within an import, so multiply the last three digits by
// phi before the modulo to scramble neighbours apart.
const BUILDING_FAMILY = [
  "match",
  [
    "%",
    [
      "floor",
      [
        "*",
        ["%", ["coalesce", ["id"], 0], 1000],
        0.618034,
      ],
    ],
    BUILDING_PALETTE.length,
  ],
  ...BUILDING_PALETTE.flatMap((tones, i) => [
    i,
    [
      "step",
      ["coalesce", ["get", "render_height"], 0],
      tones[0],
      12,
      tones[1],
      24,
      tones[2],
    ],
  ]),
  [
    "step",
    ["coalesce", ["get", "render_height"], 0],
    BUILDING_PALETTE[0][0],
    12,
    BUILDING_PALETTE[0][1],
    24,
    BUILDING_PALETTE[0][2],
  ],
] as unknown as maplibregl.ExpressionSpecification;

const STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    // OpenFreeMap planet with buildings and 3D
    openmaptiles: {
      type: "vector",
      url: "https://tiles.openfreemap.org/planet",
    },
    // Fallback raster for labels when tiles are missing (never blocked).
    fallback: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
    },
  },
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  sprite: "https://tiles.openfreemap.org/sprites/ofm_f384/ofm",
  layers: [
    // Ground with 3D buildings (visible from zoom 14).
    {
      id: "background",
      type: "background",
      paint: { "background-color": "#080b10" },
    },
    {
      id: "landcover",
      type: "fill",
      source: "openmaptiles",
      "source-layer": "landcover",
      paint: { "fill-color": "#284c32" },
    },
    {
      id: "roads",
      type: "line",
      source: "openmaptiles",
      "source-layer": "transportation",
      paint: {
        "line-color": "#39485c",
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          12,
          0.6,
          14,
          1.2,
          16,
          3,
          18,
          6,
        ],
        "line-opacity": 0.9,
      },
    },
    {
      id: "buildings-3d",
      type: "fill-extrusion",
      source: "openmaptiles",
      "source-layer": "building",
      minzoom: 14,
      filter: ["!", ["has", "hide_3d"]],
      paint: {
        "fill-extrusion-base": ["get", "render_min_height"],
        "fill-extrusion-height": ["get", "render_height"],
        // Real mapped facade colours win; everything else takes a
        // hashed family so the skyline varies block by block.
        "fill-extrusion-color": [
            "case",
            [
              "all",
              ["has", "colour"],
              ["==", ["slice", ["to-string", ["get", "colour"]], 0, 1], "#"],
            ],
            ["to-color", ["get", "colour"]],
            BUILDING_FAMILY,
          ],
        "fill-extrusion-opacity": 0.92,
      },
    },
    // Place + road labels. The planet tiles' label layers are called
    // "place" / "transportation_name" (not "place_label" as in the
    // OpenMapTiles demo schema) — a wrong name silently drops the layer.
    {
      id: "labels",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "place",
      minzoom: 6,
      layout: {
        "text-field": ["get", "name"],
        "text-size": 13,
        "text-font": ["Noto Sans Regular"],
      },
      paint: { "text-color": "#e9eff6", "text-halo-color": "#080b10", "text-halo-width": 2 },
    },
    {
      id: "road-labels",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "transportation_name",
      minzoom: 14,
      layout: {
        "text-field": ["get", "name"],
        "text-size": 11,
        "symbol-placement": "line",
        "text-font": ["Noto Sans Regular"],
      },
      paint: { "text-color": "#aebfd2", "text-halo-color": "#080b10", "text-halo-width": 1.5 },
    },
    // Buses are rendered from JS, not styles
  ],
};

type Props = { buses: LiveBus[]; me?: LatLng | null; followId?: string | null };

// Pseudo-3D vehicle: front face + side face + roof, drawn isometric so
// it reads as a vehicle sitting in the pitched map, not a flat dot.
// Colours come from CSS (.b-body/.b-roof/.b-side) so stale/following
// states recolour it without touching the markup.
const BUS_SVG = `<svg viewBox="0 0 48 44" width="48" height="44" aria-hidden="true">
  <ellipse cx="24" cy="40" rx="17" ry="3.5" fill="rgba(0,0,0,0.45)"/>
  <polygon class="b-roof" points="9,15 17,8 39,8 31,15"/>
  <polygon class="b-side" points="31,15 39,8 39,31 31,38"/>
  <rect class="b-body" x="9" y="15" width="22" height="23" rx="3"/>
  <rect x="12.5" y="18.5" width="15" height="7.5" rx="1.5" fill="#0b1620" opacity="0.88"/>
  <polygon points="33.5,16.5 37,13.5 37,20 33.5,23" fill="#0b1620" opacity="0.85"/>
  <rect x="12.5" y="28.5" width="15" height="2.4" rx="1.2" fill="#fbbf24"/>
  <circle cx="15" cy="34" r="1.9" fill="#fff3b0"/>
  <circle cx="25" cy="34" r="1.9" fill="#fff3b0"/>
  <circle cx="15" cy="39" r="3.2" fill="#11161f"/>
  <circle cx="15" cy="39" r="1.3" fill="#9fb2c5"/>
  <circle cx="35" cy="34" r="3.2" fill="#11161f"/>
  <circle cx="35" cy="34" r="1.3" fill="#9fb2c5"/>
</svg>`;

// Pseudo-3D rider pin: teardrop pin with a person glyph, ground
// shadow, and a CSS ping ring at the point.
const PERSON_SVG = `<span class="me-ping" aria-hidden="true"></span><svg viewBox="0 0 40 48" width="40" height="48" aria-hidden="true">
  <ellipse cx="20" cy="44" rx="10" ry="3" fill="rgba(0,0,0,0.45)"/>
  <path d="M20 2 C11.5 2 5.5 8.2 5.5 16.5 C5.5 27.5 20 40 20 40 C20 40 34.5 27.5 34.5 16.5 C34.5 8.2 28.5 2 20 2 Z" fill="#38bdf8" stroke="#082f45" stroke-width="1.4"/>
  <circle cx="20" cy="15.5" r="5" fill="#ffffff"/>
  <path d="M12.8 27.5 a7.4 7.4 0 0 1 14.4 0 z" fill="#ffffff"/>
</svg>`;

export default function MapInner({ buses, me, followId }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef<
    Map<string, { marker: maplibregl.Marker; el: HTMLDivElement }>
  >(new Map());
  const meMarker = useRef<maplibregl.Marker | null>(null);
  const fitted = useRef(false);

  useEffect(() => {
    if (!ref.current || map.current) return;
    // Terrain source must be set after map init; we use the style above
    // which declares it, then enable terrain on the map.
    const m = new maplibregl.Map({
      container: ref.current,
      style: STYLE as unknown as maplibregl.StyleSpecification, // type mismatch is minor
      center: CENTER,
      zoom: 15,
      // Tilted from the start so the 3D buildings/terrain are actually
      // visible; at pitch 0 the extrusion layer is invisible head-on.
      pitch: 55,
      bearing: -17.6,
    });

    // Tile/style failures used to fail silently into a blank canvas.
    m.on("error", (e) => {
      console.error("Map error:", e.error);
    });

    // No DEM terrain: the sketchy DEM hosts (404s outside their home
    // regions, tab crashes drawing the mesh on software GL) cost more
    // than they add in a flat valley. The 3D comes from extruded
    // buildings at pitch 55, which renders everywhere.

    m.addControl(
      new maplibregl.NavigationControl({ showCompass: false }),
      "bottom-right"
    );

    map.current = m;
    return () => {
      m.remove();
      map.current = null;
      markers.current.clear();
      meMarker.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const seen = new Set<string>();

    for (const b of buses) {
      seen.add(b.vehicleId);
      const stale = b.ageSeconds > 60;
      const cls =
        "bus-marker" +
        (stale ? " stale" : "") +
        (b.vehicleId === followId ? " following" : "");
      let entry = markers.current.get(b.vehicleId);

      if (!entry) {
        const el = document.createElement("div");
        el.className = cls;
        el.innerHTML = BUS_SVG;
        const label = document.createElement("span");
        label.className = "bus-label";
        label.textContent = b.label;
        el.appendChild(label);
        const mk = new maplibregl.Marker({ element: el, anchor: "bottom" })
          .setLngLat([b.lng, b.lat])
          .addTo(m);
        entry = { marker: mk, el };
        markers.current.set(b.vehicleId, entry);
      } else {
        entry.marker.setLngLat([b.lng, b.lat]);
        entry.el.className = cls;
      }
    }

    for (const [id, entry] of markers.current) {
      if (!seen.has(id)) {
        entry.marker.remove();
        markers.current.delete(id);
      }
    }

    if (!fitted.current && buses.length > 0) {
      fitted.current = true;
      m.flyTo({
        center: [buses[0].lng, buses[0].lat],
        zoom: 15.5,
        pitch: 55,
        duration: 900,
      });
    }
  }, [buses, followId]);

  // "Follow" a bus from the departure list: move the camera once, when
  // the selection changes — not on every poll, so panning still works.
  const lastFollow = useRef<string | null>(null);
  useEffect(() => {
    if (!followId || followId === lastFollow.current) return;
    const target = buses.find((b) => b.vehicleId === followId);
    if (!target) return;
    lastFollow.current = followId;
    map.current?.flyTo({
      center: [target.lng, target.lat],
      zoom: 15.5,
      duration: 900,
    });
  }, [followId, buses]);

  useEffect(() => {
    const m = map.current;
    if (!m || !me) return;
    if (!meMarker.current) {
      const el = document.createElement("div");
      el.className = "me-marker";
      el.innerHTML = PERSON_SVG;
      meMarker.current = new maplibregl.Marker({ element: el, anchor: "bottom" })
        .setLngLat([me.lng, me.lat])
        .addTo(m);
      m.flyTo({ center: [me.lng, me.lat], zoom: 16, duration: 800 });
    } else {
      meMarker.current.setLngLat([me.lng, me.lat]);
    }
  }, [me]);

  return <div ref={ref} className="map" />;
}