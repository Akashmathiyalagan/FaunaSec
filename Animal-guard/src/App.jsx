import React, { useEffect, useState, useRef, useCallback, useMemo } from "react";
import "./dashboard.css";
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  useMap,
  Polygon,
} from "react-leaflet";
import L from "leaflet";
import { useNavigate } from "react-router-dom";
import "leaflet/dist/leaflet.css";
import { useDashboardLogic, YOLO_STREAM_BASE } from "./logic.jsx";
import { getDatabase, ref, set, onValue } from "firebase/database";
import { signOut } from "firebase/auth";
import { auth } from "./firebase";

/* =======================
   LEAFLET ICON FIX
======================= */
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl:
    "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  iconUrl:
    "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl:
    "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
});

/* =======================
   MAP CONTROLLER
======================= */
function MapController({ location }) {
  const map = useMap();

  useEffect(() => {
    setTimeout(() => {
      map.invalidateSize();
      if (location) {
        map.setView([location.lat, location.lon], 16);
      }
    }, 200);
  }, [location, map]);

  return null;
}

/* =======================
   LOCATION PICKER (click map to set camera coords)
======================= */
function LocationPicker({ active, onPick }) {
  const map = useMap();

  useEffect(() => {
    if (!active) return;

    map.getContainer().style.cursor = "crosshair";

    function onClick(e) {
      onPick({ lat: e.latlng.lat, lon: e.latlng.lng });
      map.getContainer().style.cursor = "";
    }

    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
      map.getContainer().style.cursor = "";
    };
  }, [active, map, onPick]);

  return null;
}

/* =======================
   CUSTOM POLYGON DRAW CONTROL
======================= */
function DrawBoundaryControl({ onComplete, onDrawingChange }) {
  const map = useMap();
  const [drawing, setDrawingState] = useState(false);

  const setDrawing = useCallback((val) => {
    setDrawingState(val);
    onDrawingChange?.(val);
  }, [onDrawingChange]);
  const pointsRef = useRef([]);
  const polylineRef = useRef(null);
  const markersRef = useRef([]);
  const containerRef = useRef(null);

  // Prevent clicks on the control from reaching the Leaflet map
  useEffect(() => {
    const el = containerRef.current;
    if (el) {
      L.DomEvent.disableClickPropagation(el);
    }
  }, []);

  const cleanup = useCallback(() => {
    if (polylineRef.current) {
      map.removeLayer(polylineRef.current);
      polylineRef.current = null;
    }
    markersRef.current.forEach(m => map.removeLayer(m));
    markersRef.current = [];
    pointsRef.current = [];
  }, [map]);

  const finishDrawing = useCallback(() => {
    const pts = pointsRef.current;
    if (pts.length >= 3) {
      onComplete(pts.map(p => [p.lat, p.lng]));
    }
    cleanup();
    setDrawing(false);
    map.getContainer().style.cursor = "";
  }, [map, onComplete, cleanup]);

  useEffect(() => {
    if (!drawing) return;

    map.getContainer().style.cursor = "crosshair";

    function onClick(e) {
      pointsRef.current.push(e.latlng);

      // Add a small circle marker for each vertex
      const marker = L.circleMarker(e.latlng, {
        radius: 5, color: "#2196F3", fillColor: "#2196F3", fillOpacity: 1,
      }).addTo(map);
      markersRef.current.push(marker);

      // Update preview polyline
      if (polylineRef.current) map.removeLayer(polylineRef.current);
      if (pointsRef.current.length > 1) {
        polylineRef.current = L.polyline(
          [...pointsRef.current, pointsRef.current[0]],
          { color: "#2196F3", weight: 2, dashArray: "6 4" }
        ).addTo(map);
      }
    }

    function onDblClick(e) {
      L.DomEvent.stopPropagation(e);
      L.DomEvent.preventDefault(e);
      finishDrawing();
    }

    function onKeyDown(e) {
      if (e.key === "Escape") {
        cleanup();
        setDrawing(false);
        map.getContainer().style.cursor = "";
      }
    }

    map.on("click", onClick);
    map.on("dblclick", onDblClick);
    map.doubleClickZoom.disable();
    document.addEventListener("keydown", onKeyDown);

    return () => {
      map.off("click", onClick);
      map.off("dblclick", onDblClick);
      map.doubleClickZoom.enable();
      document.removeEventListener("keydown", onKeyDown);
      map.getContainer().style.cursor = "";
    };
  }, [drawing, map, finishDrawing, cleanup]);

  return (
    <div className="draw-boundary-btn-container" ref={containerRef}>
      {!drawing ? (
        <button
          className="draw-boundary-btn"
          onClick={(e) => {
            e.stopPropagation();
            setDrawing(true);
          }}
          title="Draw boundary"
        >
          ⬠
        </button>
      ) : (
        <div className="draw-boundary-hint">
          Click to add points. Double-click to finish. Esc to cancel.
          <button
            className="draw-boundary-btn finish"
            onClick={(e) => {
              e.stopPropagation();
              finishDrawing();
            }}
          >
            ✓
          </button>
        </div>
      )}
    </div>
  );
}

/* =======================
   THREAT LEVEL
======================= */
function getThreatLevel(animal) {
  if (!animal) return "none";
  const a = animal.toLowerCase();

  // Non-animal detections (e.g. person) — no threat
  const ignore = ["person", "human", "people", "car", "vehicle", "bicycle", "motorcycle", "truck", "bus"];
  if (ignore.some(x => a.includes(x))) return "none";

  const high = ["elephant", "tiger", "leopard", "bear"];
  const medium = ["deer", "boar"];

  if (high.some(x => a.includes(x))) return "high";
  if (medium.some(x => a.includes(x))) return "medium";
  return "low";
}

const THREAT_COLORS = {
  high: "#ef4444",     // red — dangerous animal
  medium: "#f59e0b",   // amber — moderate threat
  low: "#3b82f6",      // blue — low threat
  none: "#22c55e",     // green — online, no detection
  offline: "#6b7280",  // gray — camera offline
};

const THREAT_PRIORITY = { high: 3, medium: 2, low: 1, none: 0 };

function higherThreat(a, b) {
  return (THREAT_PRIORITY[a] || 0) >= (THREAT_PRIORITY[b] || 0) ? a : b;
}

/* --- Ray-casting point-in-polygon test --- */
function pointInPolygon(lat, lon, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [yi, xi] = polygon[i];
    const [yj, xj] = polygon[j];
    if (((yi > lon) !== (yj > lon)) &&
        (lat < (xj - xi) * (lon - yi) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

/* --- Build pulsing radar marker icon --- */
function coloredIcon(color, threat = "none") {
  // Only pulse for active detections, not for idle/offline
  const shouldPulse = threat === "high" || threat === "medium" || threat === "low";
  const pulseSpeed = threat === "high" ? "1s" : threat === "medium" ? "1.6s" : "2.2s";
  return L.divIcon({
    html: `
      <div class="pulse-pin" style="--pin-color: ${color}">
        ${shouldPulse ? `<div class="pulse-ring" style="animation-duration: ${pulseSpeed}"></div>` : ''}
        ${shouldPulse ? `<div class="pulse-ring pulse-ring-2" style="animation-duration: ${pulseSpeed}"></div>` : ''}
        <div class="pulse-core"></div>
      </div>
    `,
    className: "",
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    popupAnchor: [0, -18],
  });
}

/* =======================
   CAMERA ONLINE CHECK
======================= */
function isCameraOnline(camId, cameraStatus) {
  const info = cameraStatus?.[camId];
  if (!info?.last_seen) return false;
  return Date.now() / 1000 - info.last_seen < 30;
}

/* =======================
   MAIN APP
======================= */
export default function App() {
  const {
    firebaseStatus,
    cameras,
    detections,
    cameraStatus,
    recentEvents,
    lastIntel,
    notifications,
    snapshots,
    dismissNotification,
    clearNotifications,
  } = useDashboardLogic();

  const navigate = useNavigate();
  const db = getDatabase();

  // Request browser notification permission
  useEffect(() => {
    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }
  }, []);

  const [selectedLocation, setSelectedLocation] = useState(null);
  const [selectedCamera, setSelectedCamera] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showAddCamera, setShowAddCamera] = useState(false);
  const [showAddPhone, setShowAddPhone] = useState(false);
  const [boundaries, setBoundaries] = useState({});
  const [isDrawing, setIsDrawing] = useState(false);
  const [pickingLocation, setPickingLocation] = useState(false);

  // Periodic tick to expire stale detections (re-renders every 10s)
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const interval = setInterval(() => setTick(t => t + 1), 10000);
    return () => clearInterval(interval);
  }, []);

  /* --- Compute threat levels for each camera and boundary --- */
  const { cameraThreatMap, boundaryThreatMap } = useMemo(() => {
    const camThreats = {}; // { CAM_ID: "high" | "medium" | "low" | "none" }
    const bndThreats = {}; // { BND_ID: "high" | "medium" | ... }

    // 1. Determine each camera's current threat level from live detections
    Object.entries(cameras).forEach(([camId, cam]) => {
      const det = detections[camId];

      // Ignore stale detections (older than 30 seconds)
      const detTime = det?.time ? new Date(det.time).getTime() : 0;
      const isRecent = Date.now() - detTime < 30000;

      const animals = (det?.animal_detected && isRecent)
        ? (Array.isArray(det.animal_detected) ? det.animal_detected : [det.animal_detected])
        : [];
      if (!animals.length) {
        camThreats[camId] = "none";
        return;
      }
      let worst = "none";
      animals.forEach(a => {
        worst = higherThreat(worst, getThreatLevel(a));
      });
      camThreats[camId] = worst;
    });

    // 2. For each boundary, check which cameras are inside it;
    //    the boundary inherits the highest threat among them
    Object.entries(boundaries).forEach(([bndId, bnd]) => {
      if (!bnd.coords) return;
      let worst = "none";
      Object.entries(cameras).forEach(([camId, cam]) => {
        if (!cam.lat || !cam.lon) return;
        if (pointInPolygon(cam.lat, cam.lon, bnd.coords)) {
          worst = higherThreat(worst, camThreats[camId] || "none");
        }
      });
      bndThreats[bndId] = worst;
    });

    return { cameraThreatMap: camThreats, boundaryThreatMap: bndThreats };
  }, [cameras, detections, boundaries, tick]);

  /* --- Load saved boundaries from Firebase --- */
  useEffect(() => {
    const unsub = onValue(ref(db, "boundaries"), snap => {
      setBoundaries(snap.val() || {});
    });
    return unsub;
  }, [db]);

  /* --- Boundary draw handlers --- */
  function onBoundaryComplete(coords) {
    const id = `BND_${Date.now()}`;
    set(ref(db, `boundaries/${id}`), {
      name: `Zone ${Object.keys(boundaries).length + 1}`,
      coords,
      created: new Date().toISOString(),
    });
  }

  const [phoneNumber, setPhoneNumber] = useState("");


  const [cameraForm, setCameraForm] = useState({
    name: "",
    lat: "",
    lon: "",
    ipUrl: "",
  });

  /* =======================
     ADD CAMERA (METADATA ONLY)
  ======================= */
  function handleAddCamera() {
    const { name, lat, lon, ipUrl } = cameraForm;
    if (!name || !lat || !lon) return alert("Name, Latitude, and Longitude are required");

    const camId = `CAM_${Date.now()}`;

    // If IP URL is provided, register with the YOLO server so detection runs on it
    if (ipUrl) {
      fetch(`${YOLO_STREAM_BASE.replace('/video/', '')}/add_camera`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cam_id: camId,
          source: ipUrl,
          name,
          lat: Number(lat),
          lon: Number(lon),
        }),
      })
        .then(res => res.json())
        .then(data => {
          if (data.error) {
            alert(`Server error: ${data.error}`);
            return;
          }
          setCameraForm({ name: "", lat: "", lon: "", ipUrl: "" });
          setShowAddCamera(false);
        })
        .catch(err => {
          console.error(err);
          alert("Failed to register camera with YOLO server. Saving metadata only.");
          // Fallback: save to Firebase without server registration
          set(ref(db, `cameras/${camId}`), {
            name,
            lat: Number(lat),
            lon: Number(lon),
            streamUrl: YOLO_STREAM_BASE,
          }).then(() => {
            setCameraForm({ name: "", lat: "", lon: "", ipUrl: "" });
            setShowAddCamera(false);
          });
        });
    } else {
      // No IP URL — just save metadata to Firebase
      set(ref(db, `cameras/${camId}`), {
        name,
        lat: Number(lat),
        lon: Number(lon),
        streamUrl: YOLO_STREAM_BASE,
      }).then(() => {
        setCameraForm({ name: "", lat: "", lon: "", ipUrl: "" });
        setShowAddCamera(false);
      });
    }
  }
  function handleAddPhone() {
  if (!phoneNumber.startsWith("+") || phoneNumber.length < 10) {
    alert("Use country code. Example: +919876543210");
    return;
  }

  set(ref(db, `notify_numbers/${phoneNumber}`), true)
    .then(() => {
      alert("Phone number added");
      setPhoneNumber("");
      setShowAddPhone(false);
    })
    .catch(err => {
      console.error(err);
      alert("Failed to add phone number");
    });
}


  return (
    <div className="dashboard">
      {/* ================= TOP BAR ================= */}
      <div className="topbar">
        <div>
          <div className="title">FaunaSec</div>
          <div className="subtitle">
            LIVE OPERATIONS // WILDLIFE CORRIDOR
          </div>
        </div>

        <div className="status">
          <span className="ok">{firebaseStatus}</span>
          <button className="live" onClick={() => setShowSettings(true)}>
            SETTINGS
          </button>
          <button className="live" onClick={() => navigate("/logs")}>
            LOGS
          </button>
          <button
            className="logout-btn"
            onClick={() => signOut(auth)}
          >
            LOGOUT
          </button>
        </div>
      </div>

      {/* ================= MAIN GRID ================= */}
      <div className="main-grid">
        {/* ===== MAP PANEL ===== */}
        <div className="panel zone-map">
          <MapContainer
            center={[20.5937, 78.9629]}
            zoom={5}
            style={{ height: "100%", width: "100%" }}
          >
            <MapController location={selectedLocation} />
            <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />

            {/* Custom draw control */}
            <DrawBoundaryControl onComplete={onBoundaryComplete} onDrawingChange={setIsDrawing} />

            {/* Location picker for adding cameras */}
            <LocationPicker
              active={pickingLocation}
              onPick={(loc) => {
                setCameraForm(f => ({ ...f, lat: loc.lat.toFixed(6), lon: loc.lon.toFixed(6) }));
                setPickingLocation(false);
              }}
            />

            {/* Temp marker for picked location */}
            {cameraForm.lat && cameraForm.lon && showAddCamera && (
              <Marker
                position={[Number(cameraForm.lat), Number(cameraForm.lon)]}
                interactive={false}
              >
                <Popup>New camera location</Popup>
              </Marker>
            )}

            {/* Render saved boundaries */}
            {Object.entries(boundaries).map(([id, bnd]) => {
              const bndThreat = boundaryThreatMap[id] || "none";
              const bndColor = THREAT_COLORS[bndThreat];
              return bnd.coords ? (
                <Polygon
                  key={id}
                  positions={bnd.coords}
                  pathOptions={{
                    color: bndColor,
                    weight: bndThreat !== "none" ? 3 : 2,
                    fillColor: bndColor,
                    fillOpacity: bndThreat === "high" ? 0.25 : bndThreat === "medium" ? 0.18 : 0.12,
                    dashArray: bndThreat !== "none" ? undefined : "6 4",
                  }}
                >
                  <Popup>
                    <strong>{bnd.name}</strong>
                    <br />
                    Created: {new Date(bnd.created).toLocaleString()}
                    <br />
                    <button
                      className="map-open-btn"
                      style={{ marginTop: 6, color: "#ff4444", borderColor: "rgba(255,68,68,0.4)" }}
                      onClick={() => {
                        set(ref(db, `boundaries/${id}`), null);
                      }}
                    >
                      🗑️ Delete Boundary
                    </button>
                  </Popup>
                </Polygon>
              ) : null;
            })}

            {Object.entries(cameras).map(([id, cam]) => {
              const online = isCameraOnline(id, cameraStatus);
              const camThreat = cameraThreatMap[id] || "none";
              // Use offline color when camera is down, otherwise threat-based color
              const effectiveThreat = !online ? "offline" : camThreat;
              const camColor = THREAT_COLORS[effectiveThreat];
              return cam.lat && cam.lon ? (
                <Marker
                  key={id}
                  position={[cam.lat, cam.lon]}
                  icon={coloredIcon(camColor, effectiveThreat)}
                  eventHandlers={
                    isDrawing
                      ? {}
                      : {
                          click: () => {
                            setSelectedLocation({ lat: cam.lat, lon: cam.lon });
                            setSelectedCamera(id);
                          },
                        }
                  }
                  interactive={!isDrawing}
                >
                  {!isDrawing && (
                    <Popup>
                      <strong>{cam.name || id}</strong>
                      <br/>{online
                        ? (camThreat !== "none"
                          ? <>⚠ Threat: <span style={{color: camColor, fontWeight: "bold"}}>{camThreat.toUpperCase()}</span></>
                          : <span style={{color: "#22c55e"}}>● Online — No threats</span>)
                        : <span style={{color: "#6b7280"}}>● Offline</span>
                      }
                    </Popup>
                  )}
                </Marker>
              ) : null;
            })}
          </MapContainer>
        </div>

        {/* ===== CAMERA GRID ===== */}
        <div className="panel camera-grid">
          <div className="camera-grid-inner">
            {Object.entries(cameras).map(([camId, cam]) => {
              const det = detections[camId];
              const detTime = det?.time ? new Date(det.time).getTime() : 0;
              const isRecent = Date.now() - detTime < 30000;
              const animals = (det?.animal_detected && isRecent) ? (Array.isArray(det.animal_detected) ? det.animal_detected : [det.animal_detected]) : [];
              const animal = animals[0];
              const threat = getThreatLevel(animal);
              const online = isCameraOnline(camId, cameraStatus);

              const tileTheme = !online ? "offline" : (threat === "none" ? "live" : threat);

              return (
                <div key={camId} className={`camera-tile threat-${tileTheme}`}>
                  <div className="cam-label">{cam.name || camId}</div>

                  <div
                    className={`cam-status ${
                      online ? "online" : "offline"
                    }`}
                  >
                    {online ? "LIVE" : "OFFLINE"}
                  </div>

                  {/* 🔥 MJPEG FIX + OFFLINE SAFE */}
                  {online ? (
                    <img
                      key={camId} // force remount
                      className="cctv-video"
                      src={`${cam.streamUrl || YOLO_STREAM_BASE}${camId}?t=${Date.now()}`}
                      alt={camId}
                    />
                  ) : (
                    <div className="offline-overlay">
                      CAMERA OFFLINE
                    </div>
                  )}

                  <div
                    className="cam-feed"
                    style={{ cursor: animal ? "pointer" : "default" }}
                    onClick={() => {
                      if (!animal) return;
                      setSelectedLocation({
                        lat: cam.lat,
                        lon: cam.lon,
                      });
                      setSelectedCamera(camId);
                    }}
                  >
                    {animal
                      ? `🚨 DETECTED: ${animal} (view on map)`
                      : "Monitoring"}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* ===== RIGHT PANEL ===== */}
        <div className="panel target-intel">
          <div className="intel-box">
            <h4>LAST DETECTION</h4>
            {lastIntel ? (
              <>
                <p>Animal: {lastIntel.animal}</p>
                <p
                  style={{ cursor: "pointer", color: "#4fc3f7" }}
                  onClick={() => {
                    const cam = cameras[lastIntel.camera];
                    if (!cam) return;
                    setSelectedLocation({
                      lat: cam.lat,
                      lon: cam.lon,
                    });
                    setSelectedCamera(lastIntel.camera);
                  }}
                >
                  Camera: {lastIntel.camera} (view on map)
                </p>
                <p>Time: {lastIntel.time}</p>
              </>
            ) : (
              <p>No detections yet</p>
            )}
          </div>

          <div className="intel-box">
            <h4>RECENT EVENTS</h4>
            {recentEvents.map(ev => (
              <div key={ev.id} className="event-line">
                {ev.text}
              </div>
            ))}
          </div>

          {/* ===== DETECTION SNAPSHOTS ===== */}
          <div className="intel-box snapshot-panel">
            <h4 className="snapshot-title">DETECTION SNAPSHOTS</h4>
            <div className="snapshot-grid">
              {Object.entries(snapshots)
                .filter(([, snap]) => snap?.snapshot)
                .sort((a, b) => new Date(b[1].time).getTime() - new Date(a[1].time).getTime())
                .slice(0, 4)
                .map(([camId, snap]) => {
                  const animals = Array.isArray(snap.animal_detected) ? snap.animal_detected : [snap.animal_detected];
                  const threat = getThreatLevel(animals[0]);
                  return (
                    <div key={camId + snap.time} className={`snapshot-card threat-${threat}`}>
                      <img
                        src={`data:image/jpeg;base64,${snap.snapshot}`}
                        alt={`${animals[0]} detection`}
                        className="snapshot-img"
                      />
                      <div className="snapshot-info">
                        <span className="snapshot-animal">{animals.join(", ")}</span>
                        <span className="snapshot-meta">{cameras[camId]?.name || camId} • {snap.time?.split(" ")[1] || snap.time}</span>
                      </div>
                    </div>
                  );
                })
              }
              {Object.values(snapshots).every(s => !s?.snapshot) && (
                <p className="no-snapshots">No detection snapshots yet</p>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="footer">
        Pi Camera → YOLO → Firebase → React
      </div>

      {/* ===== NOTIFICATION TOASTS ===== */}
      {notifications.length > 0 && (
        <div className="notif-container">
          <div className="notif-header">
            <span>🔔 Alerts ({notifications.length})</span>
            <button onClick={clearNotifications}>CLEAR ALL</button>
          </div>
          {notifications.slice(0, 5).map(n => (
            <div key={n.id} className={`notif-toast notif-${n.threat}`}>
              <div className="notif-body">
                <strong>🚨 {n.animal}</strong>
                <span>{n.camId} — {n.time}</span>
                <span className="notif-threat">{n.threat.toUpperCase()} THREAT</span>
              </div>
              <button className="notif-dismiss" onClick={() => dismissNotification(n.id)}>✕</button>
            </div>
          ))}
        </div>
      )}

      {/* ===== SETTINGS ===== */}
      {showSettings && (
  <div className="popup-overlay">
    <div className="settings-card">
      <h3>Settings</h3>

      <button
        className="settings-btn"
        onClick={() => {
          setShowSettings(false);
          setShowAddCamera(true);
        }}
      >
        📷 Add Camera
      </button>

      <button
        className="settings-btn"
        onClick={() => {
          setShowSettings(false);
          setShowAddPhone(true);
        }}
      >
        📞 Add Phone Number
      </button>

      <button
        className="settings-btn"
        onClick={() => setShowSettings(false)}
      >
        CLOSE
      </button>
    </div>
  </div>
)}


      {/* ===== ADD CAMERA ===== */}
      {showAddCamera && (
        <div className="popup-overlay">
          <div className="settings-card" style={{ maxWidth: 480, width: "90vw" }}>
            <h3>Add Camera</h3>
            <input
              placeholder="Name"
              value={cameraForm.name}
              onChange={e =>
                setCameraForm({ ...cameraForm, name: e.target.value })
              }
            />
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                placeholder="Latitude"
                value={cameraForm.lat}
                style={{ flex: 1 }}
                onChange={e =>
                  setCameraForm({ ...cameraForm, lat: e.target.value })
                }
              />
              <input
                placeholder="Longitude"
                value={cameraForm.lon}
                style={{ flex: 1 }}
                onChange={e =>
                  setCameraForm({ ...cameraForm, lon: e.target.value })
                }
              />
            </div>

            {/* Mini map for picking location */}
            <div style={{ height: 220, borderRadius: 10, overflow: "hidden", border: "1px solid #1f2a44", marginTop: 4 }}>
              <MapContainer
                center={
                  cameraForm.lat && cameraForm.lon
                    ? [Number(cameraForm.lat), Number(cameraForm.lon)]
                    : [20.5937, 78.9629]
                }
                zoom={cameraForm.lat && cameraForm.lon ? 14 : 5}
                style={{ height: "100%", width: "100%", cursor: "crosshair" }}
                scrollWheelZoom={true}
              >
                <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
                <LocationPicker
                  active={true}
                  onPick={(loc) => {
                    setCameraForm(f => ({ ...f, lat: loc.lat.toFixed(6), lon: loc.lon.toFixed(6) }));
                  }}
                />
                {/* Existing camera locations */}
                {Object.entries(cameras).map(([id, cam]) =>
                  cam.lat && cam.lon ? (
                    <Marker key={id} position={[Number(cam.lat), Number(cam.lon)]} interactive={false} opacity={0.6}>
                      <Popup>{cam.name || id}</Popup>
                    </Marker>
                  ) : null
                )}
                {/* New camera pin */}
                {cameraForm.lat && cameraForm.lon && (
                  <Marker position={[Number(cameraForm.lat), Number(cameraForm.lon)]} interactive={false} />
                )}
              </MapContainer>
            </div>
            <p style={{ fontSize: 11, opacity: 0.5, textAlign: "center", marginTop: 2 }}>Click on the map to set location</p>

            <input
              placeholder="IP Camera URL (e.g. http://192.168.1.50:8080/video)"
              value={cameraForm.ipUrl}
              onChange={e =>
                setCameraForm({ ...cameraForm, ipUrl: e.target.value })
              }
            />
            <button onClick={handleAddCamera}>SAVE</button>
            <button onClick={() => { setShowAddCamera(false); setPickingLocation(false); }}>
              CANCEL
            </button>
          </div>
        </div>
      )}
      {showAddPhone && (
  <div className="popup-overlay">
    <div className="settings-card">
      <h3>Add Phone Number</h3>

      <input
        placeholder="+919876543210"
        value={phoneNumber}
        onChange={e => setPhoneNumber(e.target.value)}
      />

      <button onClick={handleAddPhone}>SAVE</button>
      <button onClick={() => setShowAddPhone(false)}>
        CANCEL
      </button>
    </div>
  </div>
)}

    </div>
  );
}
