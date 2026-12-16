"use client";

import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import type { LatLng, LiveBus } from "@/lib/geo";

// Kathmandu — the seeded operator's home.
const CENTER: [number, number] = [85.324, 27.7172];

const STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    // OpenFreeMap planet with buildings and 3D
    openmaptiles: {
      type: "vector",
      url: "https://tiles.openfreemap.org/planet",
    },
    // Terrain for elevation. The MapLibre demotiles host only covers
    // some regions (404s for Nepal); AWS's terrarium tiles are global.
    // Encoding must be a real one ("terrarium") — anything else fails
    // style validation and the whole basemap never loads.
    terrain: {
      type: "raster-dem",
      tiles: [
        "https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png",
      ],
      tileSize: 256,
      encoding: "terrarium",
      attribution: "Terrain: AWS / OpenStreetMap data",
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
        "fill-extrusion-color": "hsl(35,8%,85%)",
        "fill-extrusion-opacity": 0.85,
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
      layout: { "text-field": ["get", "name"], "text-size": 13 },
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
      },
      paint: { "text-color": "#aebfd2", "text-halo-color": "#080b10", "text-halo-width": 1.5 },
    },
    // Buses are rendered from JS, not styles
  ],
};

type Props = { buses: LiveBus[]; me?: LatLng | null; followId?: string | null };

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

    // Enable 3D terrain once the style has loaded. Calling setTerrain()
    // synchronously here throws "Style is not done loading" whenever the
    // tiles/fonts are slower than this effect — which takes the whole page
    // down with it — so defer to the load event and never let it break
    // the map.
    m.on("load", () => {
      try {
        m.setTerrain({ source: "terrain", exaggeration: 1.2 });
      } catch {
        /* terrain is decoration; a flat 3D-building map still works */
      }
    });

    m.addControl(
      new maplibregl.NavigationControl({ showCompass: false }),
      "bottom-right"
    );

    // Add 3D extrusion layer for buildings
    m.on("styledata", () => {
      if (!m.getLayer("buildings-3d")) {
        m.addLayer({
          id: "buildings-3d",
          type: "fill-extrusion",
          source: "openmaptiles",
          "source-layer": "building",
          minzoom: 14,
          filter: ["!", ["has", "hide_3d"]],
          paint: {
            "fill-extrusion-base": ["get", "render_min_height"],
            "fill-extrusion-height": ["get", "render_height"],
            "fill-extrusion-color": "hsl(35,8%,85%)",
            "fill-extrusion-opacity": 0.85,
          },
        });
      }
    });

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
        const label = document.createElement("span");
        label.className = "bus-label";
        label.textContent = b.label;
        el.appendChild(label);
        const mk = new maplibregl.Marker({ element: el })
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
      meMarker.current = new maplibregl.Marker({ element: el })
        .setLngLat([me.lng, me.lat])
        .addTo(m);
      m.flyTo({ center: [me.lng, me.lat], zoom: 16, duration: 800 });
    } else {
      meMarker.current.setLngLat([me.lng, me.lat]);
    }
  }, [me]);

  return <div ref={ref} className="map" />;
}