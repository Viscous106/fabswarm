// Wiring for the real thing: a GrblMachine whose transports are the configured serial ports (the printer or mill, and with
// firmware "marlin" also the spindle relay). Nothing is opened until a print starts, so the manufacturer agent can start
// (and answer /health, quote prices) with the machine unplugged.
import type { FilesPort } from "@fabswarm/core";
import type { MachineConfig } from "./config.ts";
import { GrblMachine, type GrblMachineDeps } from "./machine.ts";
import { openSerialTransport } from "./serial.ts";

export function createGrblMachine(cfg: MachineConfig, deps: { files: FilesPort } & Partial<Omit<GrblMachineDeps, "files" | "openTransport" | "openRelayTransport">>): GrblMachine {
  const relay = cfg.marlin.relay;
  return new GrblMachine(cfg, {
    ...deps,
    openTransport: () => openSerialTransport(cfg.serial.device, cfg.serial.baud),
    ...(cfg.firmware === "marlin" && relay.device ? { openRelayTransport: () => openSerialTransport(relay.device!, relay.baud) } : {}),
  });
}

// The same, by its firmware-neutral name.
export const createMachine = createGrblMachine;
