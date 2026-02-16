import time
import socket
import platform
import firebase_admin
from firebase_admin import credentials, db

if not firebase_admin._apps:
    cred = credentials.Certificate("firebase_key.json")
    firebase_admin.initialize_app(cred, {
        "databaseURL": "https://faunasec-19-default-rtdb.asia-southeast1.firebasedatabase.app/"
    })

DEVICE_ID = platform.node()
DEVICE_IP = socket.gethostbyname(socket.gethostname())

def register_device(device_type):
    db.reference(f"devices/{DEVICE_ID}").set({
        "type": device_type,
        "ip": DEVICE_IP,
        "started_at": int(time.time())
    })
