import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";

export default defineConfig({
  main: {
    build: {
      sourcemap: true,
      lib: {
        entry: resolve("electron/main.ts"),
      },
    },
  },
  preload: {
    build: {
      sourcemap: true,
      lib: {
        entry: resolve("electron/preload.ts"),
        formats: ["cjs"],
      },
      rolldownOptions: {
        output: {
          format: "cjs",
          entryFileNames: "preload.cjs",
        },
      },
    },
  },
  renderer: {
    root: resolve("."),
    plugins: [react(), tailwindcss()],
    build: {
      sourcemap: true,
      rolldownOptions: {
        input: resolve("index.html"),
      },
    },
  },
});
