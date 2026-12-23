import React from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { appRouter } from "./app";
import "./i18n";
import "./theme";
import "./style.css";
import "./theme-dark.css";
import "./app-home.css";

const preloadRecoveryKey = "adsurf:preload-recovery";
const currentBuild = import.meta.url;
let reloadingForPreloadError = false;

window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  if (reloadingForPreloadError) return;
  reloadingForPreloadError = true;
  try {
    if (sessionStorage.getItem(preloadRecoveryKey) === currentBuild) return;
    sessionStorage.setItem(preloadRecoveryKey, currentBuild);
  } catch {}

  window.location.reload();
});

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RouterProvider router={appRouter} />
  </React.StrictMode>,
);
