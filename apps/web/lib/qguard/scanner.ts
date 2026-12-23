import {
  erc20Abi, getAddress, isAddressEqual, parseAbi, recoverTransactionAddress, serializeTransaction,
  type Abi, type Address, type Hex, type TransactionSerializable,
} from "viem";
import { cloneCode } from "./account";
import { PERMIT2, type Reader } from "./chain";
import { isLive, type Deployment } from "./deployment";
import type { Explorer } from "./explorer";
import { readMany, type ReadCall } from "./read";

const permit2Abi = parseAbi([
  "function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);

export type AccountType = "eoa" | "delegated" | "qguard" | "contract" | "unknown";
export type KeyExposure = "observed" | "notObservedWithinCoverage" | "unknown";

export interface TokenAsset {
  address: Address;
  symbol: string;
  name: string;
  /** Null when the token does not report it; the amount is then shown raw. */
  decimals: number | null;
  /** Null when the read failed. Never replaced by zero. */
  balance: bigint | null;
  problem?: string;
  origin: "explorer" | "registry" | "manual";
}
export interface KnownApproval {
  token: Address;
  symbol: string;
  spender: Address;
  /** Null when the read failed. */
  amount: bigint | null;
  unlimited: boolean;
  via: "erc20" | "permit2";
  expiration?: number;
}
export interface Coverage {
  item: string;
  source: string;
  status: "complete" | "partial" | "unavailable";
  detail: string;
}
export interface Finding {
  level: "action" | "notice" | "info";
  title: string;
  evidence: string;
  action?: string;
}
export interface Scan {
  address: Address;
  chainId: number;
  genesisHash: Hex;
  block: { number: bigint; hash: Hex; timestamp: bigint };
  scannedAt: string;
  accountType: AccountType;
  delegate: Address | null;
  authentication: "ECDSA" | "QGuard validator" | "unknown";
  keyExposure: { status: KeyExposure; txHash: Hex | null };
  native: bigint | null;
  tokens: TokenAsset[];
  approvals: KnownApproval[];
  nfts: { count: number; more: boolean } | null;
  coverage: Coverage[];
  findings: Finding[];
}

const UNLIMITED = 1n << 128n;

export function classifyCode(code: Hex | undefined, d: Deployment) {
  if (!code || code === "0x") return { type: "eoa", delegate: null } as const;
  // EIP-7702: 0xef0100 followed by the delegate's address.
  if (code.toLowerCase().startsWith("0xef0100") && code.length === 48) {
    return { type: "delegated", delegate: getAddress(`0x${code.slice(8)}`) } as const;
  }
  if (isLive(d) && code.toLowerCase() === cloneCode(d.contracts.implementation.address)) {
    return { type: "qguard", delegate: null } as const;
  }
  return { type: "contract", delegate: null } as const;
}

/** Confirms by signature recovery, not by trusting the explorer's label. */
export async function confirmOutbound(reader: Reader, hash: Hex, address: Address) {
  const tx = await reader.getTransaction({ hash });
  if (!tx.r || !tx.s) return false;
  const signature =
    tx.type === "legacy"
      ? { r: tx.r, s: tx.s, v: tx.v }
      : { r: tx.r, s: tx.s, yParity: tx.yParity };
  const { type, chainId, nonce, gas, to, value, input, accessList } = tx;
  const unsigned = {
    type, chainId, nonce, gas, to, value, data: input,
    ...(type === "eip1559" || type === "eip7702"
      ? { maxFeePerGas: tx.maxFeePerGas, maxPriorityFeePerGas: tx.maxPriorityFeePerGas }
      : { gasPrice: tx.gasPrice }),
    ...(type === "legacy" ? {} : { accessList }),
    ...(type === "eip7702" ? { authorizationList: tx.authorizationList } : {}),
  } as TransactionSerializable;
  const signer = await recoverTransactionAddress({
    serializedTransaction: serializeTransaction(unsigned, signature as never) as never,
  });
  return isAddressEqual(signer, address);
}

export async function scanAccount({
  reader, explorer, deployment: d, address, extraTokens = [],
}: {
  reader: Reader;
  explorer: Explorer;
  deployment: Deployment;
  address: Address;
  extraTokens?: Address[];
}): Promise<Scan> {
  const coverage: Coverage[] = [];
  const attempt = async <T,>(run: () => Promise<T>) => {
    try {
      return { ok: true as const, value: await run() };
    } catch (error) {
      return { ok: false as const, reason: error instanceof Error ? error.message.split("\n")[0] : String(error) };
    }
  };

  // Without a block there is nothing honest to report, so this one may throw.
  const latest = await reader.getBlock({ blockTag: "latest" });
  const at = latest.number;
  const [code, native, sentCount, listed, approvalLogs, outbound, nfts] = await Promise.all([
    attempt(() => reader.getCode({ address, blockNumber: at })),
    attempt(() => reader.getBalance({ address, blockNumber: at })),
    attempt(() => reader.getTransactionCount({ address, blockNumber: at })),
    attempt(() => explorer.tokensOf(address)),
    attempt(() => explorer.approvalsOf(address)),
    attempt(() => explorer.outboundTx(address)),
    attempt(() => explorer.nftCount(address)),
  ]);

  // ---- tokens
  const origins = new Map<Address, TokenAsset["origin"]>();
  if (listed.ok) listed.value.forEach((token) => origins.set(token.address, "explorer"));
  d.testTokens.forEach((token) => origins.set(getAddress(token.address), "registry"));
  extraTokens.forEach((token) => origins.set(getAddress(token), "manual"));
  if (approvalLogs.ok) {
    approvalLogs.value.pairs.forEach(({ token }) => origins.has(token) || origins.set(token, "explorer"));
  }
  const addresses = [...origins.keys()];
  const per = ["balanceOf", "decimals", "symbol", "name"] as const;
  const { results } = await readMany(
    reader,
    addresses.flatMap((token) =>
      per.map((functionName): ReadCall => ({
        address: token, abi: erc20Abi as Abi, functionName, args: functionName === "balanceOf" ? [address] : [],
      })),
    ),
    at,
  );
  let failedReads = 0;
  const all = addresses.map((token, i): TokenAsset => {
    const [balance, decimals, symbol, name] = results.slice(i * per.length, (i + 1) * per.length);
    if (!balance.ok) failedReads++;
    return {
      address: token,
      balance: balance.ok ? (balance.value as bigint) : null,
      problem: balance.ok ? undefined : balance.reason,
      decimals: decimals.ok ? Number(decimals.value) : null,
      symbol: symbol.ok && symbol.value ? String(symbol.value).slice(0, 20) : "Unnamed token",
      name: name.ok && name.value ? String(name.value).slice(0, 60) : "",
      origin: origins.get(token)!,
    };
  });
  const symbolOf = new Map(all.map((token) => [token.address, token.symbol]));
  const tokens = all.filter(({ balance, origin }) => balance !== 0n || origin !== "explorer");

  coverage.push(
    listed.ok
      ? {
          item: "ERC-20 balances", source: "QMSScan index, read again from the RPC",
          status: failedReads ? "partial" : "complete",
          detail: `${addresses.length} token contract${addresses.length === 1 ? "" : "s"} checked${failedReads ? `, ${failedReads} could not be read` : ""}. A token QMSScan has not indexed is missed unless you add it.`,
        }
      : {
          item: "ERC-20 balances", source: "Built-in list and tokens you added",
          status: "partial", detail: `QMSScan did not answer (${listed.reason}), so other tokens may be missing.`,
        },
  );

  // ---- approvals
  const approvals: KnownApproval[] = [];
  if (approvalLogs.ok) {
    const { pairs, truncated } = approvalLogs.value;
    const allowances = await readMany(
      reader,
      pairs.map(({ token, spender }) => ({
        address: token, abi: erc20Abi as Abi, functionName: "allowance", args: [address, spender],
      })),
      at,
    );
    pairs.forEach(({ token, spender }, i) => {
      const result = allowances.results[i];
      const amount = result.ok ? (result.value as bigint) : null;
      if (amount === 0n) return;
      approvals.push({
        token, spender, amount, symbol: symbolOf.get(token) ?? "Unnamed token",
        unlimited: amount !== null && amount >= UNLIMITED, via: "erc20",
      });
    });
    // Second hop: what Permit2 lets known spenders take, for tokens approved to it.
    const viaPermit2 = pairs.filter(({ spender }) => isAddressEqual(spender, PERMIT2)).map(({ token }) => token);
    const spenders = [...new Set(pairs.map(({ spender }) => spender))].filter((s) => !isAddressEqual(s, PERMIT2));
    const second = viaPermit2.flatMap((token) => spenders.map((spender) => ({ token, spender })));
    const inner = await readMany(
      reader,
      second.map(({ token, spender }) => ({
        address: PERMIT2, abi: permit2Abi as Abi, functionName: "allowance", args: [address, token, spender],
      })),
      at,
    );
    second.forEach(({ token, spender }, i) => {
      const result = inner.results[i];
      if (!result.ok) return;
      const [amount, expiration] = result.value as [bigint, number, number];
      if (amount === 0n || expiration < Number(latest.timestamp)) return;
      approvals.push({
        token, spender, amount, expiration, symbol: symbolOf.get(token) ?? "Unnamed token",
        unlimited: amount >= UNLIMITED, via: "permit2",
      });
    });
    coverage.push({
      item: "Token approvals", source: "Approval events on QMSScan, allowances read from the RPC",
      status: truncated || viaPermit2.length ? "partial" : "complete",
      detail: `${pairs.length} token and spender pair${pairs.length === 1 ? "" : "s"} checked from block 0 to ${at}.${truncated ? " QMSScan cut the list at 1,000 events." : ""}${viaPermit2.length ? " Permit2 is checked only for spenders already seen." : ""} Signed permits that were never submitted cannot be seen.`,
    });
  } else {
    coverage.push({
      item: "Token approvals", source: "Approval events on QMSScan",
      status: "unavailable", detail: `Not checked: ${approvalLogs.reason}.`,
    });
  }

  // ---- account type and key exposure
  const kind = code.ok ? classifyCode(code.value, d) : ({ type: "unknown", delegate: null } as const);
  coverage.push(
    code.ok
      ? { item: "Account type", source: "Bytecode from the RPC", status: "complete", detail: `Read at block ${at}.` }
      : { item: "Account type", source: "Bytecode from the RPC", status: "unavailable", detail: code.reason },
  );
  let keyExposure: Scan["keyExposure"] = { status: "unknown", txHash: null };
  let exposureNote = "";
  if (kind.type === "eoa" || kind.type === "delegated") {
    if (outbound.ok && outbound.value) {
      const hash = outbound.value;
      const confirmed = await attempt(() => confirmOutbound(reader, hash, address));
      if (confirmed.ok && confirmed.value) keyExposure = { status: "observed", txHash: hash };
      else exposureNote = " The transaction found could not be confirmed from its signature.";
    } else if (outbound.ok && sentCount.ok && sentCount.value === 0 && kind.type === "eoa") {
      keyExposure = { status: "notObservedWithinCoverage", txHash: null };
    } else if (!outbound.ok) {
      exposureNote = ` QMSScan did not answer: ${outbound.reason}.`;
    }
  }
  coverage.push({
    item: "Public key exposure", source: "Transactions on QMS Testnet",
    status: outbound.ok ? "partial" : "unavailable",
    detail: `Covers this chain only.${exposureNote} Signed messages, other networks${kind.type === "delegated" ? ", EIP-7702 authorizations" : ""} and off-chain signatures are not covered.`,
  });
  coverage.push(
    nfts.ok
      ? { item: "NFTs", source: "QMSScan index", status: "partial", detail: "Listed so you know about them. QGuard cannot migrate NFTs yet." }
      : { item: "NFTs", source: "QMSScan index", status: "unavailable", detail: nfts.reason },
    {
      item: "Staking, liquidity, debt and contract roles", source: "None", status: "unavailable",
      detail: "Not detected. Check any protocol you have used yourself.",
    },
  );

  const scan: Scan = {
    address, chainId: d.chainId, genesisHash: d.genesisHash,
    block: { number: at, hash: latest.hash, timestamp: latest.timestamp },
    scannedAt: new Date().toISOString(),
    accountType: kind.type, delegate: kind.delegate,
    authentication:
      kind.type === "qguard" ? "QGuard validator" : kind.type === "eoa" || kind.type === "delegated" ? "ECDSA" : "unknown",
    keyExposure, native: native.ok ? native.value : null,
    tokens, approvals, nfts: nfts.ok ? nfts.value : null, coverage, findings: [],
  };
  scan.findings = findingsFor(scan);
  return scan;
}

export function findingsFor(scan: Scan): Finding[] {
  const findings: Finding[] = [];
  if (scan.accountType === "eoa" || scan.accountType === "delegated") {
    findings.push({
      level: "action",
      title: "One ECDSA key controls this account, and it cannot be replaced",
      evidence: `The address is derived from the key. Bytecode at block ${scan.block.number}: ${scan.accountType === "eoa" ? "none" : `delegated to ${scan.delegate}`}.`,
      action: "Create a QGuard account and move assets to it.",
    });
  }
  if (scan.accountType === "delegated") {
    findings.push({
      level: "notice",
      title: "This account runs delegated code",
      evidence: `EIP-7702 delegation to ${scan.delegate}. The original key still has full control.`,
      action: "Moving assets to a separate contract account is the only way to leave the old key behind.",
    });
  }
  if (scan.accountType === "contract") {
    findings.push({
      level: "notice", title: "This is a contract QGuard does not recognize",
      evidence: "Its bytecode is not a QGuard account. How it authenticates is unknown.",
    });
  }
  if (scan.accountType === "unknown") {
    findings.push({ level: "notice", title: "Account type could not be read", evidence: "The bytecode read failed.", action: "Scan again." });
  }
  if (scan.keyExposure.status === "observed") {
    findings.push({
      level: "action", title: "The public key is already on-chain",
      evidence: `Recovered from the signature of transaction ${scan.keyExposure.txHash}.`,
      action: "Treat this key as public when you plan the move.",
    });
  } else if (scan.keyExposure.status === "notObservedWithinCoverage") {
    findings.push({
      level: "info", title: "No outgoing transaction on QMS Testnet",
      evidence: "This does not show the key is unexposed: other networks and signed messages were not checked.",
    });
  }
  const unlimited = scan.approvals.filter((approval) => approval.unlimited).length;
  if (scan.approvals.length > 0) {
    findings.push({
      level: "action",
      title: `${scan.approvals.length} approval${scan.approvals.length === 1 ? "" : "s"} still let other contracts move tokens`,
      evidence: `${unlimited} unlimited. Moving tokens out does not cancel approvals on this address.`,
      action: "Revoke approvals you no longer use, in your wallet or on QMSScan.",
    });
  }
  const unread = scan.tokens.filter(({ balance }) => balance === null).length;
  if (unread > 0) {
    findings.push({
      level: "notice", title: `${unread} token balance${unread === 1 ? "" : "s"} could not be read`,
      evidence: "Shown as unknown, not as zero.", action: "Scan again, or check the token on QMSScan.",
    });
  }
  if (scan.nfts && scan.nfts.count > 0) {
    findings.push({
      level: "notice", title: `${scan.nfts.count}${scan.nfts.more ? "+" : ""} NFTs will stay behind`,
      evidence: "QGuard does not migrate NFTs yet.", action: "Move them yourself after checking that the new account can hold them.",
    });
  }
  return findings;
}
