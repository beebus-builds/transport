"use client";

import dynamic from "next/dynamic";

const Map = dynamic(() => import("./MapInner"), {
  ssr: false,
  loading: () => <div className="map" />,
});

export default Map;
