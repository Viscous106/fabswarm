// An in-memory Api, so the page loaders can be tested without a server.
import { canonicalBytes } from "@fabswarm/core";
import type { Api } from "../../lib/api.ts";
import { CLIENT, D3, DRAFT_HASH, LAYOUT_D3, MILL, RULES_HASH, SIM, VERIFIER } from "./addresses.ts";
import { EVENTS } from "./events.ts";
import { FRESH_JOB, FULL_JOB, REFUNDED_JOB } from "./jobs.ts";
import { MILL_CARD, REGISTRY_ADDRESS, REGISTRY_TEXT, SIM_CARD, WINNER_FEATURES } from "./registry.ts";

export const WINNER_REPORT = {
  v: 1, jobId: 1, designer: D3, layoutHash: LAYOUT_D3, draftHash: DRAFT_HASH, rulesHash: RULES_HASH, image: "sha256:feedface",
  checks: { parts: true, geometry: true, nets: true, drcErrors: 0, unconnected: 0, outline: true, layers: true },
  features: WINNER_FEATURES, pass: true,
};

const RULES = { v: 1, layers: 1, minTrack: 40, minClearance: 40, minDrill: 80, edgeClearance: 100, maxWidth: 10000, maxHeight: 7500 };

export interface FakeApiData {
  text: Record<string, string>;
  address: Record<string, string>;
  history: Record<string, { block: number; value: string }[]>;
  files: Record<string, Uint8Array>;
}

export function fakeData(): FakeApiData {
  return {
    text: {
      ...REGISTRY_TEXT,
      "verifier.fabswarm.eth|eth.fabswarm.verifier.image": "fabswarm-pipeline:dev",
      "verifier.fabswarm.eth|eth.fabswarm.verifier.price": "10000000",
      "mill.fabswarm.eth|eth.fabswarm.pcb.ratecard": JSON.stringify(MILL_CARD),
      "mill.fabswarm.eth|eth.fabswarm.pcb.rules": JSON.stringify(RULES),
      "mill.fabswarm.eth|agent-endpoint[web]": "http://localhost:8791",
      "mill.fabswarm.eth|class": "Agent",
      "sim.fabswarm.eth|eth.fabswarm.pcb.ratecard": JSON.stringify(SIM_CARD),
      "sim.fabswarm.eth|eth.fabswarm.pcb.rules": JSON.stringify(RULES),
    },
    address: { ...REGISTRY_ADDRESS },
    history: {
      "mill.fabswarm.eth|eth.fabswarm.pcb.ratecard": [{ block: 1, value: JSON.stringify(MILL_CARD) }],
      "sim.fabswarm.eth|eth.fabswarm.pcb.ratecard": [{ block: 1, value: JSON.stringify(SIM_CARD) }],
    },
    files: {},
  };
}

export function fakeApi(data: FakeApiData = fakeData(), calls: string[] = []): Api {
  const files = { ...data.files, [FULL_JOB.scores[2]!.reportHash]: canonicalBytes(WINNER_REPORT) };
  return {
    apiUrl: "http://api.test",
    async listJobs() {
      calls.push("jobs");
      return [FRESH_JOB, REFUNDED_JOB, FULL_JOB];
    },
    async getJob(id) {
      calls.push(`job:${id}`);
      return [FRESH_JOB, REFUNDED_JOB, FULL_JOB].find((j) => j.jobId === id) ?? null;
    },
    async events() {
      calls.push("events");
      return EVENTS;
    },
    async text(name, key) {
      calls.push(`text:${name}|${key}`);
      return data.text[`${name}|${key}`] ?? null;
    },
    async address(name) {
      calls.push(`address:${name}`);
      return data.address[name] ?? null;
    },
    async history(name, key) {
      calls.push(`history:${name}|${key}`);
      return data.history[`${name}|${key}`] ?? [];
    },
    async balances() {
      calls.push("balances");
      return [
        { address: CLIENT, balance: 1_232_360_000 },
        { address: D3, balance: 500_000_000 },
        { address: VERIFIER, balance: 30_000_000 },
        { address: MILL, balance: 67_640_000 },
        { address: SIM, balance: 0 },
        { address: "escrow:job:1", balance: 0 },
      ];
    },
    async chain() {
      calls.push("chain");
      return null;
    },
    async file(hash) {
      calls.push(`file:${hash}`);
      return files[hash] ?? null;
    },
  };
}
