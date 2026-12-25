import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./ui/App";
import "./ui/styles/tokens.css";
import "./ui/styles/global.css";

const rootElement = document.getElementById("root");
if (rootElement === null) {
  throw new Error("Root container #root was not found in index.html.");
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
