// What the GRBL layer needs from a serial line. Everything above this interface is tested on a fake; the real adapters
// (serial.ts) are thin. Data arrives in arbitrary chunks (a line may be split anywhere); the GRBL layer reassembles lines.
export interface Transport {
  // Write raw text. Gcode lines end with "\n"; GRBL realtime commands are a single byte ("?", "!", "~", "\x18") with no newline.
  write(data: string): Promise<void>;
  // Register a listener for incoming text. Returns the function that removes it.
  onData(listener: (chunk: string) => void): () => void;
  close(): Promise<void>;
}
