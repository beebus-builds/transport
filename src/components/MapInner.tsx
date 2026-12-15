"use client";

import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import type { LatLng, LiveBus } from "@/lib/geo";

// Kathmandu — the seeded operator's home.
const CENTER: [number, number] = [85.324, 27.7172];

const STYLE = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
    },
  },
  layers: [{ id: "osm", type: "raster", source: "osm" }],
} as const;

type Props = { buses: LiveBus[]; me?: LatLng | null };

export default function MapInner({ buses, me }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef<
    Map<string, { marker: maplibregl.Marker; el: HTMLDivElement }>
  >(new Map());
  const meMarker = useRef<maplibregl.Marker | null>(null);
  const fitted = useRef(false);

  useEffect(() => {
    if (!ref.current || map.current) return;
    const m = new maplibregl.Map({
      container: ref.current,
      style: STYLE as unknown as maplibregl.StyleSpecification,
      center: CENTER,
      zoom: 11.5,
    });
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
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const seen = new Set<string>();

    for (const b of buses) {
      seen.add(b.vehicleId);
      const stale = b.ageSeconds > 60;
      let entry = markers.current.get(b.vehicleId);

      if (!entry) {
        const el = document.createElement("div");
        el.className = "bus-marker" + (stale ? " stale" : "");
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
        entry.el.className = "bus-marker" + (stale ? " stale" : "");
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
        zoom: 13.5,
        duration: 900,
      });
    }
  }, [buses]);

  useEffect(() => {
    const m = map.current;
    if (!m || !me) return;
    if (!meMarker.current) {
      const el = document.createElement("div");
      el.className = "me-marker";
      meMarker.current = new maplibregl.Marker({ element: el })
        .setLngLat([me.lng, me.lat])
        .addTo(m);
      m.flyTo({ center: [me.lng, me.lat], zoom: 14, duration: 800 });
    } else {
      meMarker.current.setLngLat([me.lng, me.lat]);
    }
  }, [me]);

  return <div ref={ref} className="map" />;
}
