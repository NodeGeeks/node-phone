import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { SoftphoneProvider } from "./state/SoftphoneContext";
import App from "./App";
import "@fontsource/manrope/400.css";
import "@fontsource/manrope/600.css";
import "@fontsource/manrope/700.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("Root element is missing.");

createRoot(root).render(
  <StrictMode>
    <SoftphoneProvider>
      <App />
    </SoftphoneProvider>
  </StrictMode>,
);
