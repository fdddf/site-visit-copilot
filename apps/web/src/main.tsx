import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { CustomerPage } from "./CustomerPage.tsx";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {location.pathname === "/customer" ? <CustomerPage /> : <App />}
  </StrictMode>,
);
