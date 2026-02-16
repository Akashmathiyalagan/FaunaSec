import { useEffect, useState, useRef } from "react";
import { initializeApp } from "firebase/app";
import { getDatabase, ref, onValue } from "firebase/database";

/* ================= STREAM CONFIG ================= */
export const YOLO_STREAM_BASE = "http://172.16.70.13:5001/video/";

/* ================= FIREBASE CONFIG ================= */
const firebaseConfig = {
  apiKey: "AIzaSyAa5wi0apSKBs_JChONHFNeKCd984WS1Qg",
  authDomain: "faunasec-19.firebaseapp.com",
  databaseURL: "https://faunasec-19-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "faunasec-19",
  storageBucket: "faunasec-19.firebasestorage.app",
  messagingSenderId: "463246264645",
  appId: "1:463246264645:web:9cfff06e360dfe55f7562c",
};

/* ================= FIREBASE INIT ================= */
const app = initializeApp(firebaseConfig);
const db = getDatabase(app);

export function useDashboardLogic() {
  const [firebaseStatus, setFirebaseStatus] = useState("Connecting...");
  const [cameras, setCameras] = useState({});
  const [detections, setDetections] = useState({});
  const [cameraStatus, setCameraStatus] = useState({});
  const [recentEvents, setRecentEvents] = useState([]);
  const [lastIntel, setLastIntel] = useState(null);
  const [notifications, setNotifications] = useState([]);
  const [snapshots, setSnapshots] = useState({});
  const prevDetectionsRef = useRef({});
  const isFirstLoadRef = useRef(true);
  // Track which cameras currently have an animal (for enter/exit detection)
  const activeAnimalsRef = useRef({}); // camId -> true/false

  useEffect(() => {
    setFirebaseStatus("Firebase Linked");

    const camRef = ref(db, "cameras");
    const detRef = ref(db, "detections");
    const statusRef = ref(db, "camera_status");
    const snapRef = ref(db, "detection_snapshots");

    const unsubCams = onValue(camRef, snap => {
      setCameras(snap.val() || {});
    });

    const unsubStatus = onValue(statusRef, snap => {
      setCameraStatus(snap.val() || {});
    });

    const unsubSnaps = onValue(snapRef, snap => {
      setSnapshots(snap.val() || {});
    });

    const unsubDets = onValue(detRef, snap => {
      const data = snap.val() || {};
      setDetections(data);

      const events = Object.entries(data)
        .map(([camId, det]) => {
          if (!det?.animal_detected || !det?.time) return null;
          const animals = Array.isArray(det.animal_detected) ? det.animal_detected : [det.animal_detected];
          return {
            id: camId + det.time,
            animal: animals[0],
            camId,
            time: det.time,
            text: `${det.time} — ${animals[0]} @ ${camId}`,
            ts: new Date(det.time).getTime(),
          };
        })
        .filter(Boolean)
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 8);

      setRecentEvents(events);

      if (events[0]) {
        setLastIntel({
          animal: events[0].animal,
          camera: events[0].camId,
          time: events[0].time,
        });
      }

      // Generate notifications only when animal ENTERS the frame
      const ANIMAL_KEYWORDS = ["elephant", "tiger", "leopard", "bear", "deer", "boar"];
      // Skip the first load so old detections don't trigger alerts
      if (isFirstLoadRef.current) {
        isFirstLoadRef.current = false;
        // Initialize active animals state from current data
        Object.entries(data).forEach(([camId, det]) => {
          if (det?.animal_detected) {
            const animals = Array.isArray(det.animal_detected) ? det.animal_detected : [det.animal_detected];
            if (animals.some(a => ANIMAL_KEYWORDS.some(k => a.toLowerCase().includes(k)))) {
              activeAnimalsRef.current[camId] = true;
            }
          }
        });
        prevDetectionsRef.current = data;
        return;
      }
      const newNotifs = [];

      // Check each camera in detection data: notify only on transition from no-animal → animal
      const allCamIds = new Set([...Object.keys(data), ...Object.keys(activeAnimalsRef.current)]);
      allCamIds.forEach(camId => {
        const det = data[camId];
        const hasAnimalNow = det?.animal_detected
          ? (Array.isArray(det.animal_detected) ? det.animal_detected : [det.animal_detected])
              .some(a => ANIMAL_KEYWORDS.some(k => a.toLowerCase().includes(k)))
          : false;
        const hadAnimalBefore = !!activeAnimalsRef.current[camId];

        if (hasAnimalNow && !hadAnimalBefore) {
          // Animal just entered the frame → send notification
          const animals = Array.isArray(det.animal_detected) ? det.animal_detected : [det.animal_detected];
          animals
            .filter(a => ANIMAL_KEYWORDS.some(k => a.toLowerCase().includes(k)))
            .forEach(animal => {
              newNotifs.push({
                id: `${camId}-${det.time}-${animal}`,
                animal,
                camId,
                time: det.time,
                threat: getNotifThreat(animal),
              });
            });
        }

        // Update tracking state
        activeAnimalsRef.current[camId] = hasAnimalNow;
      });

      prevDetectionsRef.current = data;

      if (newNotifs.length > 0) {
        setNotifications(old => [...newNotifs, ...old].slice(0, 20));

        // Browser notification (if permission granted)
        if (Notification.permission === "granted") {
          newNotifs.forEach(n => {
            new Notification(`🚨 ${n.animal} detected`, {
              body: `Camera: ${n.camId} | Time: ${n.time} | Threat: ${n.threat.toUpperCase()}`,
              icon: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
            });
          });
        }
      }
    });

    return () => {
      unsubCams();
      unsubStatus();
      unsubDets();
      unsubSnaps();
    };
  }, []);

  return {
    firebaseStatus,
    cameras,
    detections,
    cameraStatus,
    recentEvents,
    lastIntel,
    notifications,
    snapshots,
    dismissNotification: (id) => setNotifications(old => old.filter(n => n.id !== id)),
    clearNotifications: () => setNotifications([]),
  };
}

function getNotifThreat(animal) {
  if (!animal) return "low";
  const high = ["elephant", "tiger", "leopard", "bear"];
  const medium = ["deer", "boar"];
  const a = animal.toLowerCase();
  if (high.some(x => a.includes(x))) return "high";
  if (medium.some(x => a.includes(x))) return "medium";
  return "low";
}
