import React from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { appRouter } from "./app";
import "./style.css";

createRoot(document.getElementById("root")!).render(<React.StrictMode><RouterProvider router={appRouter} /></React.StrictMode>);
