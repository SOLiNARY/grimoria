import { readFileSync } from "node:fs";

import { loadWasmModule } from "./lib.ts";

const modulePath = process.argv[2];
const statePath = process.argv[3];
if (!modulePath || !statePath) {
  throw new Error("usage: node --cpu-prof profile.ts <wasm-module.js> <state.json>");
}

const kernel = loadWasmModule(modulePath).kernel;
const state = readFileSync(statePath, "utf8");
const result = JSON.parse(kernel.set_notes_replay(state)) as { ok: boolean };
if (!result.ok) throw new Error("profile replay failed");
