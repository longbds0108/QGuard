import { formatUnits, isAddress, parseUnits, type Address } from "viem";

export const shorten = (value: string, head = 6, tail = 4) => `${value.slice(0, head)}…${value.slice(-tail)}`;

const group = (integer: string) => integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * Integer math only. Digits past `places` are cut, never rounded up, and an
 * amount too small to show is written as "<0.000001" rather than zero.
 */
export function formatAmount(raw: bigint, decimals: number, places = 6): string {
  const [integer, fraction = ""] = formatUnits(raw, decimals).split(".");
  const shown = fraction.slice(0, places).replace(/0+$/, "");
  if (raw > 0n && integer === "0" && shown === "" && fraction !== "") return `<0.${"0".repeat(places - 1)}1`;
  return shown ? `${group(integer)}.${shown}` : group(integer);
}

/** Returns null unless the text is an exact, positive amount for these decimals. */
export function parseAmount(text: string, decimals: number): bigint | null {
  const value = text.trim();
  if (!/^\d+(\.\d+)?$/.test(value)) return null;
  // parseUnits would round extra digits.
  if ((value.split(".")[1] ?? "").length > decimals) return null;
  const amount = parseUnits(value, decimals);
  return amount > 0n ? amount : null;
}

export type AddressProblem = "empty" | "format" | "checksum" | "zero";

export function checkAddress(text: string): { address: Address } | { problem: AddressProblem } {
  const value = text.trim();
  if (value === "") return { problem: "empty" };
  if (!isAddress(value, { strict: false })) return { problem: "format" };
  if (!isAddress(value)) return { problem: "checksum" };
  if (/^0x0{40}$/.test(value)) return { problem: "zero" };
  return { address: value };
}

export const addressMessages: Record<AddressProblem, string> = {
  empty: "Enter an address.",
  format: "This is not an address. It should be 0x followed by 40 characters.",
  checksum: "The capital letters do not match this address's checksum. Copy it again.",
  zero: "The zero address cannot be used.",
};

export function formatDuration(seconds: number): string {
  const units: [number, string][] = [[86_400, "day"], [3_600, "hour"], [60, "minute"], [1, "second"]];
  const parts: string[] = [];
  let left = Math.max(0, Math.floor(seconds));
  for (const [size, name] of units) {
    const count = Math.floor(left / size);
    if (count === 0 || parts.length === 2) continue;
    parts.push(`${count} ${name}${count === 1 ? "" : "s"}`);
    left -= count * size;
  }
  return parts.join(" ") || "0 seconds";
}

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });
export const formatTime = (value: bigint | number | string) =>
  dateFormat.format(typeof value === "string" ? new Date(value) : new Date(Number(value) * 1000));
