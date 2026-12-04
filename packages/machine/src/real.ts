// Wiring for the real thing: a GrblMachine whose transport is the configured serial port. Nothing is opened until a print starts,
// so the manufacturer agent can start (and answer /health, quote prices) with the machine unplugged.
import type { FilesPort } from "@pcbx/core";
import type { MachineConfig } from "./config.ts";
import { GrblMachine, type GrblMachineDeps } from "./machine.ts";
import { openSerialTransport } from "./serial.ts";

export function createGrblMachine(cfg: MachineConfig, deps: { files: FilesPort } & Partial<Omit<GrblMachineDeps, "files" | "openTransport">>): GrblMachine {
  return new GrblMachine(cfg, { ...deps, openTransport: () => openSerialTransport(cfg.serial.device, cfg.serial.baud) });
}
