# -*- coding: utf-8 -*-

import cv2
import time
import base64
import threading
from flask import Flask, Response, request, jsonify
from flask_cors import CORS
from ultralytics import YOLO
from datetime import datetime

import firebase_admin
from firebase_admin import credentials, db

try:
    from twilio.rest import Client as TwilioClient
    TWILIO_AVAILABLE = True
except ImportError:
    TWILIO_AVAILABLE = False
    print("[WARN] Twilio not installed. SMS notifications disabled. Run: pip install twilio")

# ================== CONFIG ==================

MODEL_PATH = "best.pt"
SERVICE_KEY = "firebase_key.json"
DATABASE_URL = "https://faunasec-19-default-rtdb.asia-southeast1.firebasedatabase.app"

CAMERAS = {
    "CAM_LAP_01": 0,  # Laptop webcam
    # "CAM_MOB_01": "http://192.168.1.50:8080/video"  # Mobile IP cam
}

STREAM_PORT = 5001
SERVER_IP = "172.16.70.13"  # Your machine's LAN IP
FPS = 15

# ================== TWILIO CONFIG ==================
# Sign up at https://www.twilio.com/ and get these values
# Set these as environment variables or replace with your own values
import os
TWILIO_ACCOUNT_SID = os.environ.get("TWILIO_ACCOUNT_SID", "")   # e.g. "ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
TWILIO_AUTH_TOKEN  = os.environ.get("TWILIO_AUTH_TOKEN", "")     # e.g. "your_auth_token"
TWILIO_FROM_NUMBER = os.environ.get("TWILIO_FROM_NUMBER", "")    # e.g. "+15551234567" (your Twilio phone number)

# Cooldown: don't spam SMS — wait at least this many seconds between alerts per camera
SMS_COOLDOWN_SECONDS = 60
_last_sms_time = {}  # cam_id -> timestamp

# ================== FIREBASE ==================

cred = credentials.Certificate(SERVICE_KEY)
firebase_admin.initialize_app(cred, {
    "databaseURL": DATABASE_URL
})

# ---------------------------------------------------------------
# YOLO SETTINGS
# ---------------------------------------------------------------

RESIZE_FOR_YOLO = (640, 480)
CONF_THRESHOLD = 0.5

ANIMAL_KEYWORDS = [
    "elephant",
    "tiger",
    "leopard",
    "bear",
    "deer",
    "boar",
]

# ================== YOLO ==================

model = YOLO(MODEL_PATH)
model.to("cuda:0")

# ================== BOUNDING BOX COLORS ==================

THREAT_COLORS = {
    "high":   (0, 0, 255),    # Red  (BGR)
    "medium": (0, 165, 255),  # Orange
    "low":    (0, 255, 0),    # Green
}

HIGH_THREAT   = ["elephant", "tiger", "leopard", "bear"]
MEDIUM_THREAT = ["deer", "boar"]

def get_threat_level(name):
    n = name.lower()
    if any(k in n for k in HIGH_THREAT):
        return "high"
    if any(k in n for k in MEDIUM_THREAT):
        return "medium"
    return "low"

# ================== PROCESS FRAME ==================

# Cache last YOLO results so non-YOLO frames still show boxes
_last_results = {}

def process_frame(frame, run_yolo):
    """Run YOLO (if requested) and draw bounding boxes. Returns (annotated_frame, detected_list, bbox_list)."""
    global _last_results

    detected = []
    bboxes = []

    if run_yolo:
        small = cv2.resize(frame, RESIZE_FOR_YOLO)
        results = model(small, verbose=False)[0]

        h_orig, w_orig = frame.shape[:2]
        h_small, w_small = small.shape[:2]
        sx = w_orig / w_small
        sy = h_orig / h_small

        for box in results.boxes:
            conf = float(box.conf[0])
            if conf < CONF_THRESHOLD:
                continue

            cls_id = int(box.cls[0])
            name = model.names.get(cls_id, f"class_{cls_id}")

            # Scale coordinates back to original frame
            x1, y1, x2, y2 = box.xyxy[0].tolist()
            x1 = int(x1 * sx)
            y1 = int(y1 * sy)
            x2 = int(x2 * sx)
            y2 = int(y2 * sy)

            detected.append(name)
            bboxes.append({
                "label": name,
                "confidence": round(conf, 2),
                "x1": x1, "y1": y1, "x2": x2, "y2": y2,
            })

        _last_results[id(frame)] = bboxes  # won't help across calls
        # Store in a simple global so next non-YOLO frames reuse
        process_frame._cached_bboxes = bboxes
        process_frame._cached_detected = detected
    else:
        bboxes = getattr(process_frame, "_cached_bboxes", [])
        detected = getattr(process_frame, "_cached_detected", [])

    # Draw bounding boxes on the frame
    for b in bboxes:
        threat = get_threat_level(b["label"])
        color = THREAT_COLORS.get(threat, (0, 255, 0))

        cv2.rectangle(frame, (b["x1"], b["y1"]), (b["x2"], b["y2"]), color, 2)

        label_text = f"{b['label']} {b['confidence']:.0%}"
        (tw, th), _ = cv2.getTextSize(label_text, cv2.FONT_HERSHEY_SIMPLEX, 0.6, 2)
        cv2.rectangle(frame, (b["x1"], b["y1"] - th - 8), (b["x1"] + tw + 4, b["y1"]), color, -1)
        cv2.putText(frame, label_text, (b["x1"] + 2, b["y1"] - 4),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 2)

    return frame, detected, bboxes

# ================== SMS NOTIFICATION ==================

def send_sms_alert(cam_id, detected_animals):
    """Send SMS to all phone numbers in Firebase notify_numbers."""
    if not TWILIO_AVAILABLE:
        return
    if not TWILIO_ACCOUNT_SID or not TWILIO_AUTH_TOKEN or not TWILIO_FROM_NUMBER:
        return

    # Cooldown check
    now = time.time()
    last = _last_sms_time.get(cam_id, 0)
    if now - last < SMS_COOLDOWN_SECONDS:
        return
    _last_sms_time[cam_id] = now

    # Get phone numbers from Firebase
    try:
        numbers_data = db.reference("notify_numbers").get()
        if not numbers_data:
            return
        phone_numbers = list(numbers_data.keys())
    except Exception as e:
        print(f"[SMS ERROR] Failed to fetch numbers: {e}")
        return

    # Build message
    animals_str = ", ".join(detected_animals)
    timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    message = (
        f"🚨 FaunaSec ALERT\n"
        f"Animal detected: {animals_str}\n"
        f"Camera: {cam_id}\n"
        f"Time: {timestamp}\n"
        f"Check dashboard immediately!"
    )

    # Send SMS via Twilio
    client = TwilioClient(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN)
    for number in phone_numbers:
        try:
            client.messages.create(
                body=message,
                from_=TWILIO_FROM_NUMBER,
                to=number,
            )
            print(f"[SMS] Sent alert to {number}")
        except Exception as e:
            print(f"[SMS ERROR] Failed to send to {number}: {e}")

# ================== FLASK ==================

app = Flask(__name__)
CORS(app)

frames = {}
last_seen = {}

# ================== CAMERA LOOP ==================

def camera_worker(cam_id, source):
    # Try DirectShow backend first for Windows webcams
    if isinstance(source, int):
        cap = cv2.VideoCapture(source, cv2.CAP_DSHOW)
    else:
        cap = cv2.VideoCapture(source)

    if not cap.isOpened():
        print(f"[ERROR] {cam_id} not opened, retrying with default backend...")
        cap = cv2.VideoCapture(source)
        if not cap.isOpened():
            print(f"[ERROR] {cam_id} failed on all backends")
            return

    print(f"[OK] {cam_id} started")

    frame_count = 0
    fail_count = 0

    while True:
        ret, frame = cap.read()
        if not ret:
            fail_count += 1
            if fail_count > 100:
                print(f"[WARN] {cam_id} too many failed reads, reopening...")
                cap.release()
                time.sleep(2)
                if isinstance(source, int):
                    cap = cv2.VideoCapture(source, cv2.CAP_DSHOW)
                else:
                    cap = cv2.VideoCapture(source)
                fail_count = 0
            time.sleep(0.01)
            continue

        fail_count = 0
        frame_count += 1
        run_yolo = frame_count % 3 == 0  # run YOLO every 3 frames

        frame, detected, bboxes = process_frame(frame, run_yolo)

        frames[cam_id] = frame

        # Firebase heartbeat
        db.reference(f"camera_status/{cam_id}").set({
            "last_seen": int(time.time())
        })

        # Firebase detection + bounding boxes — animals only
        if detected:
            timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

            # Filter to animals only
            animal_only = [d for d in detected
                           if d.lower() in ANIMAL_KEYWORDS]
            animal_bboxes = [b for b in bboxes
                             if b["label"].lower() in ANIMAL_KEYWORDS]

            if animal_only:
                # Capture snapshot as base64 JPEG
                _, snap_jpg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 60])
                snapshot_b64 = base64.b64encode(snap_jpg.tobytes()).decode("utf-8")

                # Latest detection (overwritten per camera) — animals only
                db.reference(f"detections/{cam_id}").set({
                    "animal_detected": animal_only,
                    "time": timestamp,
                    "bboxes": animal_bboxes,
                })

                # Save snapshot separately (persists after detection clears)
                db.reference(f"detection_snapshots/{cam_id}").set({
                    "animal_detected": animal_only,
                    "time": timestamp,
                    "snapshot": snapshot_b64,
                })
                # Get camera lat/lon from Firebase
                cam_meta = db.reference(f"cameras/{cam_id}").get() or {}
                cam_lat = cam_meta.get("lat", 0)
                cam_lon = cam_meta.get("lon", 0)

                # Append to detection logs (persistent history)
                db.reference("detection_logs").push({
                    "camera": cam_id,
                    "animal_detected": animal_only,
                    "time": timestamp,
                    "bboxes": animal_bboxes,
                    "lat": cam_lat,
                    "lon": cam_lon,
                })

                # Send SMS notification — animals only
                send_sms_alert(cam_id, animal_only)
            else:
                # No animals detected — clear stale detection
                db.reference(f"detections/{cam_id}").delete()
        else:
            # Nothing detected at all — clear stale detection
            db.reference(f"detections/{cam_id}").delete()

        time.sleep(1 / FPS)


# ================== ADD CAMERA API ==================

@app.route("/add_camera", methods=["POST"])
def add_camera():
    """Dynamically add a phone/IP camera at runtime.
    Body JSON: { cam_id, source, name, lat, lon }
      source = IP Webcam URL, e.g. http://192.168.1.50:8080/video
    """
    data = request.json
    cam_id = data.get("cam_id")
    source = data.get("source")  # IP cam URL
    name   = data.get("name", cam_id)
    lat    = data.get("lat", 0)
    lon    = data.get("lon", 0)

    if not cam_id or not source:
        return jsonify({"error": "cam_id and source required"}), 400

    if cam_id in frames:
        return jsonify({"error": f"{cam_id} already running"}), 409

    # Save camera metadata to Firebase
    db.reference(f"cameras/{cam_id}").set({
        "name": name,
        "lat": float(lat),
        "lon": float(lon),
        "streamUrl": f"http://{SERVER_IP}:{STREAM_PORT}/video/",
    })

    # Start worker thread
    threading.Thread(
        target=camera_worker,
        args=(cam_id, source),
        daemon=True
    ).start()

    print(f"[ADDED] {cam_id} -> {source}")
    return jsonify({"ok": True, "cam_id": cam_id})


@app.route("/cameras", methods=["GET"])
def list_cameras():
    """List all currently running cameras."""
    return jsonify({"cameras": list(frames.keys())})


# ================== STREAM ==================

@app.route("/video/<cam_id>")
def stream(cam_id):
    def gen():
        while True:
            frame = frames.get(cam_id)
            if frame is None:
                time.sleep(0.05)
                continue

            _, jpg = cv2.imencode(".jpg", frame)
            yield (
                b"--frame\r\n"
                b"Content-Type: image/jpeg\r\n\r\n" +
                jpg.tobytes() +
                b"\r\n"
            )

    return Response(gen(), mimetype="multipart/x-mixed-replace; boundary=frame")

# ================== MAIN ==================

if __name__ == "__main__":
    for cam_id, src in CAMERAS.items():
        # Register camera in Firebase so it appears on the dashboard
        db.reference(f"cameras/{cam_id}").update({
            "name": cam_id,
            "streamUrl": f"http://{SERVER_IP}:{STREAM_PORT}/video/",
        })
        threading.Thread(
            target=camera_worker,
            args=(cam_id, src),
            daemon=True
        ).start()

    print(f"[SERVER] Starting on port {STREAM_PORT}")
    app.run(host="0.0.0.0", port=STREAM_PORT, threaded=True)
