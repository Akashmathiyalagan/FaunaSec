import React, { useState, useEffect } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import Logs from "./logs";
import AnimalDetail from "./AnimalDetail";
import Login from "./Login";
import { auth } from "./firebase";
import { onAuthStateChanged, signOut } from "firebase/auth";

import { Routes, Route, Navigate } from "react-router-dom";

function ProtectedRoute({ user, children }) {
  if (user === undefined) {
    // Still loading auth state
    return (
      <div style={{
        height: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#02040a",
        color: "#cfd8ff",
        fontSize: 14,
        letterSpacing: "0.1em",
      }}>
        AUTHENTICATING...
      </div>
    );
  }
  return user ? children : <Navigate to="/login" replace />;
}

function Root() {
  const [user, setUser] = useState(undefined);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => setUser(u));
    return unsub;
  }, []);

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login />} />
        <Route path="/" element={<ProtectedRoute user={user}><App /></ProtectedRoute>} />
        <Route path="/logs" element={<ProtectedRoute user={user}><Logs /></ProtectedRoute>} />
        <Route path="/logs/:animal" element={<ProtectedRoute user={user}><AnimalDetail /></ProtectedRoute>} />
      </Routes>
    </BrowserRouter>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<Root />);
