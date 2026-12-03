import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development the app calls /api on the Vite server, which forwards it to the backend.
// In production the backend serves the built app and the API from the same address.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": process.env.VITE_DEV_API_TARGET || "http://localhost:3000",
    },
  },
});
