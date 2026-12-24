import type { Address } from "viem";
import { QGuardError, toQGuardError } from "./errors.ts";
import { checkAddress } from "./format.ts";

// Shared by the clients. Not exported from the package.

export const address = (value: string, name = "address"): Address => {
  const checked = checkAddress(value);
  if ("problem" in checked) throw new QGuardError("INVALID_INPUT", `${name} is not a valid address.`);
  return checked.address;
};

/** Every method of a group rejects with a QGuardError and nothing else. */
export function typedErrors<T extends Record<string, (...args: never[]) => Promise<unknown>>>(group: T): T {
  return Object.fromEntries(
    Object.entries(group).map(([name, run]) => [
      name,
      async (...args: never[]) => {
        try {
          return await run(...args);
        } catch (error) {
          throw toQGuardError(error);
        }
      },
    ]),
  ) as T;
}
