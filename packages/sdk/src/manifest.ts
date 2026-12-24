import type { Deployment } from "./deployment.ts";

// Generated from deployments/19480.json by scripts/export-abi.mjs. Do not edit.
export const manifest: Deployment = {
  "status": "deployed",
  "accountVersion": "1",
  "chainId": 19480,
  "genesisHash": "0xd6cc3645464c52b28689279443579352b41211474f0ed14b1fb9115b341cc8dc",
  "instanceId": "0x6e2c60bfe0b104156751d68f64fd444a092bfbeb2481d816c20306c09d475b5b",
  "contracts": {
    "factory": {
      "address": "0x555453979B356cD64E98365cA3D80C95B2E48fD1",
      "codeHash": "0xa617452abb71d6787b66bb7004e76c239080405fdf51f463725af66301ff3d6f",
      "txHash": "0x61f19541afeeab9af5af928a7b5445d503d1bf13b49feed39716340ed9e042a5",
      "block": 200755
    },
    "implementation": {
      "address": "0xd77644d83AA7d93b75Ecb26aa851a9e72DfA40fd",
      "codeHash": "0x814685039a81359ea8112b5b19af1b07a1537cd53554c90a61301b91d9813f30",
      "txHash": "0x61f19541afeeab9af5af928a7b5445d503d1bf13b49feed39716340ed9e042a5",
      "block": 200755
    },
    "ecdsaValidator": {
      "address": "0x428dDF2A39D229fe4d630328F00C08327003F3Bf",
      "codeHash": "0xe507d1c83ccccafc73d01c108d8238bc54a5e45ddebcb6b2784ce3bbeef5cbd0",
      "txHash": "0x21b669584fe94ea985fc50aafa43067dad49a684abc551f3af872833a8e5d933",
      "block": 200753
    }
  },
  "testTokens": [
    {
      "address": "0x3171851c45E39AFff06fB5aA796C6244a4cF335e",
      "codeHash": "0x86369ed67d5f9721e35fa54b0136c638577fe7089321b7cbf577e274bac19f68",
      "txHash": "0x18fb87d4af856bcd2fe39b2980b3884f3eacef59f8ef665111352d8a450f3a73",
      "block": 200756,
      "name": "QGuard Test Token A",
      "symbol": "QTA",
      "decimals": 18
    },
    {
      "address": "0x07D020f9bFAf17a71F6fbD4bb90a23D4ebDeD1A6",
      "codeHash": "0x8b0b3dcec0029e117944d4383b082872fe351f7cc7964635c06d3f79ba813398",
      "txHash": "0xb24373a85e8a00e8544b665b7f50e83517cc24283e248164c5bd76f2f31c2db6",
      "block": 200759,
      "name": "QGuard Test Token B",
      "symbol": "QTB",
      "decimals": 6
    }
  ]
};
