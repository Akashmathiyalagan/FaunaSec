// src/firebase.js
import { initializeApp } from "firebase/app";
import { getDatabase } from "firebase/database";
import { getAuth } from "firebase/auth";

const firebaseConfig = {
  apiKey: "AIzaSyAa5wi0apSKBs_JChONHFNeKCd984WS1Qg",
  authDomain: "faunasec-19.firebaseapp.com",
  databaseURL:
    "https://faunasec-19-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "faunasec-19",
  storageBucket: "faunasec-19.firebasestorage.app",
  messagingSenderId: "463246264645",
  appId: "1:463246264645:web:9cfff06e360dfe55f7562c",
};

const app = initializeApp(firebaseConfig);

export const db = getDatabase(app);
export const auth = getAuth(app);
