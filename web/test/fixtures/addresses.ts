// Hand-made addresses and hashes for the fixtures. Readable on purpose: ...d1 is designer 1, ...a1 is the mill.
import type { Address, Hex } from "@fabswarm/core";

export const CLIENT: Address = "0x00000000000000000000000000000000000000c1";
export const D1: Address = "0x00000000000000000000000000000000000000d1";
export const D2: Address = "0x00000000000000000000000000000000000000d2";
export const D3: Address = "0x00000000000000000000000000000000000000d3";
export const VERIFIER: Address = "0x00000000000000000000000000000000000000fe";
export const MILL: Address = "0x00000000000000000000000000000000000000a1";
export const SIM: Address = "0x00000000000000000000000000000000000000a2";
export const STRANGER: Address = "0x00000000000000000000000000000000000000ee";

export const hex = (byte: string): Hex => `0x${byte.repeat(32)}` as Hex;

export const DRAFT_HASH = hex("aa");
export const RULES_HASH = hex("bb");
export const LAYOUT_D1 = hex("11");
export const LAYOUT_D2 = hex("12");
export const LAYOUT_D3 = hex("13");
export const REPORT_D1 = hex("21");
export const REPORT_D2 = hex("22");
export const REPORT_D3 = hex("23");
export const PHOTO_HASH = hex("44");
export const SIGNATURE_SIM = `0x${"ab".repeat(65)}`;
export const SIGNATURE_MILL = `0x${"cd".repeat(65)}`;
