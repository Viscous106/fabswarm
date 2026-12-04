// The real serial adapter: a thin Transport over the `serialport` npm package (prebuilt binaries, no compile step).
//
// NOT EXERCISED AGAINST A REAL USB DEVICE OR A REAL GRBL. It is tested against a pseudo-terminal loopback (see serial.test.ts) and
// against a device that does not exist. Everything above it is tested on a fake Transport.
//
// Bytes are treated as latin1 so that no byte (GRBL realtime commands included) is ever re-encoded or split across a character.
import type { Transport } from "./transport.ts";

export async function openSerialTransport(device: string, baud: number): Promise<Transport> {
  const { SerialPort } = await import("serialport");
  const port = new SerialPort({ path: device, baudRate: baud, dataBits: 8, stopBits: 1, parity: "none", autoOpen: false });
  await new Promise<void>((resolve, reject) => port.open((err) => (err ? reject(new Error(`cannot open ${device}: ${err.message}`)) : resolve())));
  const listeners = new Set<(chunk: string) => void>();
  port.on("data", (b: Buffer) => {
    const s = b.toString("latin1");
    for (const l of listeners) l(s);
  });
  port.on("error", () => {
    // surfaced through failed writes and the GRBL layer's silence timeout; an unhandled 'error' event must not crash the agent
  });
  return {
    write: (data) =>
      new Promise<void>((resolve, reject) => {
        if (!port.isOpen) return reject(new Error(`${device} is not open`));
        port.write(Buffer.from(data, "latin1"), (err) => (err ? reject(err) : port.drain((e) => (e ? reject(e) : resolve()))));
      }),
    onData(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: () =>
      new Promise<void>((resolve) => {
        listeners.clear();
        if (!port.isOpen) return resolve();
        port.close(() => resolve());
      }),
  };
}
