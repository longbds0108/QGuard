import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**"] },
  ...tseslint.configs.recommended,
  { rules: { "@typescript-eslint/no-empty-object-type": ["error", { allowInterfaces: "with-single-extends" }] } },
  // The package must stay unable to sign, send, or hold a key.
  {
    files: ["src/**"],
    rules: {
      "no-restricted-imports": ["error", { paths: [{ name: "viem", importNames: ["createWalletClient"] }], patterns: ["viem/accounts", "node:*"] }],
      "no-restricted-syntax": ["error", {
        selector: "MemberExpression[property.name=/^(signTypedData|signMessage|signTransaction|sendTransaction|sendRawTransaction|writeContract|deployContract)$/]",
        message: "The SDK prepares changes. The caller's wallet signs and sends them.",
      }],
    },
  },
);
