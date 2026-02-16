import { useEffect, useState } from "react";
import { ref, onValue } from "firebase/database";
import { useNavigate } from "react-router-dom";
import { db } from "./firebase";

export default function Logs() {
  const navigate = useNavigate();
  const [speciesTiles, setSpeciesTiles] = useState({});

  useEffect(() => {
    // Listen to both detection_logs (history) and detections (live/legacy)
    const logsRef = ref(db, "detection_logs");
    const detRef = ref(db, "detections");

    let logsData = {};
    let detsData = {};

    function rebuild() {
      const result = {};

      // Process detection_logs (persistent history)
      Object.values(logsData).forEach(det => {
        if (!det) return;
        processDet(det.camera || "unknown", det, result);
      });

      // Also include current detections as fallback (for old data)
      Object.entries(detsData).forEach(([camId, det]) => {
        if (!det) return;
        processDet(camId, det, result);
      });

      setSpeciesTiles(result);
    }

    function processDet(camId, det, result) {
      let animals = [];
      if (Array.isArray(det.animal_detected)) {
        animals = det.animal_detected;
      } else if (typeof det.animal_detected === "string") {
        animals = [det.animal_detected];
      }
      if (!det.time) return;

      animals.forEach(animal => {
        const a = animal.toLowerCase();

        if (!result[a]) {
          result[a] = {
            count: 0,
            cameras: {},
            lastSeen: det.time,
          };
        }

        result[a].count += 1;

        if (new Date(det.time) > new Date(result[a].lastSeen)) {
          result[a].lastSeen = det.time;
        }

        result[a].cameras[camId] =
          (result[a].cameras[camId] || 0) + 1;
      });
    }

    const unsubLogs = onValue(logsRef, snap => {
      logsData = snap.val() || {};
      rebuild();
    });

    const unsubDets = onValue(detRef, snap => {
      detsData = snap.val() || {};
      rebuild();
    });

    return () => {
      unsubLogs();
      unsubDets();
    };
  }, []);

  return (
    <div className="dashboard">
      <div className="topbar">
        <div className="title">ANIMAL GUARD — LOGS</div>
        <button className="back-btn" onClick={() => navigate("/")}>
          ⬅ BACK
        </button>
      </div>

      <div
        style={{
          flex: 1,
          overflowY: "auto",
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))",
          gap: "16px",
          padding: "20px",
          alignContent: "start",
        }}
      >
        {Object.keys(speciesTiles).length === 0 && (
          <div className="panel target-intel">
            No animal detections yet
          </div>
        )}

        {Object.entries(speciesTiles).map(([animal, info]) => (
          <div
            key={animal}
            className="panel target-intel log-tile-clickable"
            onClick={() => navigate(`/logs/${encodeURIComponent(animal)}`)}
            style={{ cursor: "pointer" }}
          >
            <h3 style={{ textTransform: "capitalize" }}>
              🐾 {animal}
            </h3>

            <p>
              <strong>Detected:</strong> {info.count} times
            </p>

            <p>
              <strong>Last seen:</strong>{" "}
              {new Date(info.lastSeen).toLocaleString()}
            </p>

            <div style={{ marginTop: "10px" }}>
              <strong>Cameras:</strong>
              {Object.entries(info.cameras).map(([cam, c]) => (
                <div key={cam} className="event-line">
                  📷 {cam} — {c}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
