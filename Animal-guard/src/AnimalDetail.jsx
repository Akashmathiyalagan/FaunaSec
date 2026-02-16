import { useEffect, useState } from "react";
import { ref, onValue } from "firebase/database";
import { useNavigate, useParams } from "react-router-dom";
import { db } from "./firebase";
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Polygon,
  useMap,
} from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "./dashboard.css";

/* Leaflet icon fix */
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl:
    "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  iconUrl:
    "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl:
    "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
});

/* Re-center map when a marker is clicked */
function MapFly({ center }) {
  const map = useMap();
  useEffect(() => {
    if (center) map.flyTo(center, 15, { duration: 0.8 });
  }, [center, map]);
  return null;
}

export default function AnimalDetail() {
  const { animal } = useParams();
  const navigate = useNavigate();

  const [events, setEvents] = useState([]);      // each detection event
  const [cameras, setCameras] = useState({});     // cam metadata with lat/lon
  const [boundaries, setBoundaries] = useState({});  // saved boundaries
  const [flyTo, setFlyTo] = useState(null);       // marker to fly to

  /* ---- Firebase listeners ---- */
  useEffect(() => {
    const logsRef = ref(db, "detection_logs");
    const detRef = ref(db, "detections");
    const camRef = ref(db, "cameras");

    let logsData = {};
    let detsData = {};

    function rebuild() {
      const all = [];

      // From detection_logs
      Object.values(logsData).forEach((det) => {
        if (!det || !det.time) return;
        const animals = Array.isArray(det.animal_detected)
          ? det.animal_detected
          : [det.animal_detected];

        if (animals.some((a) => a.toLowerCase() === animal)) {
          all.push({
            camera: det.camera || "unknown",
            time: det.time,
            lat: det.lat ?? null,
            lon: det.lon ?? null,
          });
        }
      });

      // From legacy detections
      Object.entries(detsData).forEach(([camId, det]) => {
        if (!det || !det.time) return;
        const animals = Array.isArray(det.animal_detected)
          ? det.animal_detected
          : [det.animal_detected];

        if (animals.some((a) => a.toLowerCase() === animal)) {
          // only add if not already present from logs at same time+cam
          const dup = all.some(
            (e) => e.camera === camId && e.time === det.time
          );
          if (!dup) {
            all.push({
              camera: camId,
              time: det.time,
              lat: null,
              lon: null,
            });
          }
        }
      });

      // Sort newest first
      all.sort((a, b) => new Date(b.time) - new Date(a.time));
      setEvents(all);
    }

    const unsubLogs = onValue(logsRef, (snap) => {
      logsData = snap.val() || {};
      rebuild();
    });
    const unsubDets = onValue(detRef, (snap) => {
      detsData = snap.val() || {};
      rebuild();
    });
    const unsubCams = onValue(camRef, (snap) => {
      setCameras(snap.val() || {});
    });
    const bndRef = ref(db, "boundaries");
    const unsubBnd = onValue(bndRef, (snap) => {
      setBoundaries(snap.val() || {});
    });

    return () => {
      unsubLogs();
      unsubDets();
      unsubCams();
      unsubBnd();
    };
  }, [animal]);

  /* ---- Resolve marker locations: prefer event lat/lon, fallback to camera lat/lon ---- */
  function getLocation(ev) {
    if (ev.lat && ev.lon) return { lat: ev.lat, lon: ev.lon };
    const cam = cameras[ev.camera];
    if (cam?.lat && cam?.lon) return { lat: cam.lat, lon: cam.lon };
    return null;
  }

  /* Build unique marker list (deduplicate by camera) */
  const markerMap = {};
  events.forEach((ev) => {
    const loc = getLocation(ev);
    if (!loc) return;
    if (!markerMap[ev.camera]) {
      markerMap[ev.camera] = { ...loc, camera: ev.camera, count: 0 };
    }
    markerMap[ev.camera].count += 1;
  });
  const markers = Object.values(markerMap);

  /* Default center: first marker or fallback */
  const defaultCenter =
    markers.length > 0
      ? [markers[0].lat, markers[0].lon]
      : [10.0, 76.3]; // fallback

  /* Open native map app */
  function openInMaps(lat, lon) {
    window.open(
      `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`,
      "_blank"
    );
  }

  return (
    <div className="dashboard">
      {/* ---- TOP BAR ---- */}
      <div className="topbar">
        <div className="title" style={{ textTransform: "capitalize" }}>
          🐾 {animal} — Detection Details
        </div>
        <button className="back-btn" onClick={() => navigate("/logs")}>
          ⬅ BACK TO LOGS
        </button>
      </div>

      {/* ---- CONTENT ---- */}
      <div className="detail-content">
        {/* ---- MAP ---- */}
        <div className="detail-map-container panel">
          <h3 style={{ marginBottom: 10 }}>📍 Detection Map</h3>
          <div className="detail-map-wrapper">
            <MapContainer
              center={defaultCenter}
              zoom={13}
              style={{ width: "100%", height: "100%" }}
              scrollWheelZoom={true}
            >
              <TileLayer
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                attribution="&copy; OpenStreetMap contributors"
              />
              <MapFly center={flyTo} />

              {/* Saved boundaries (read-only) */}
              {Object.entries(boundaries).map(([id, bnd]) =>
                bnd.coords ? (
                  <Polygon
                    key={id}
                    positions={bnd.coords}
                    pathOptions={{
                      color: "#00ff9c",
                      weight: 2,
                      fillOpacity: 0.12,
                      dashArray: "6 4",
                    }}
                  >
                    <Popup><strong>{bnd.name}</strong></Popup>
                  </Polygon>
                ) : null
              )}

              {markers.map((m) => (
                <Marker key={m.camera} position={[m.lat, m.lon]}>
                  <Popup>
                    <strong>{m.camera}</strong>
                    <br />
                    Detections: {m.count}
                    <br />
                    <button
                      className="map-open-btn"
                      onClick={() => openInMaps(m.lat, m.lon)}
                    >
                      📍 Open in Google Maps
                    </button>
                  </Popup>
                </Marker>
              ))}
            </MapContainer>
          </div>
        </div>

        {/* ---- EVENT LIST ---- */}
        <div className="detail-events panel">
          <h3 style={{ marginBottom: 10 }}>
            📋 Detection History ({events.length})
          </h3>

          <div className="detail-event-list">
            {events.length === 0 && (
              <p style={{ opacity: 0.6 }}>No detections recorded yet.</p>
            )}

            {events.map((ev, i) => {
              const loc = getLocation(ev);
              return (
                <div key={i} className="detail-event-card">
                  <div className="detail-event-top">
                    <span className="detail-event-cam">📷 {ev.camera}</span>
                    <span className="detail-event-time">
                      🕒 {new Date(ev.time).toLocaleString()}
                    </span>
                  </div>

                  {loc && (
                    <div className="detail-event-actions">
                      <button
                        className="detail-btn locate"
                        onClick={() => setFlyTo([loc.lat, loc.lon])}
                      >
                        🗺️ Show on Map
                      </button>
                      <button
                        className="detail-btn gmaps"
                        onClick={() => openInMaps(loc.lat, loc.lon)}
                      >
                        📍 Google Maps
                      </button>
                    </div>
                  )}

                  {!loc && (
                    <span className="detail-event-noloc">
                      No location data
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
