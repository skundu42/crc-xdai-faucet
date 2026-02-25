# Faucet xDAI Standalone Mini App

Standalone mini app for claiming xDAI from the FaucetXDAI contract by sending gCRC.

## Run locally

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
npm run preview
```

## Notes

- Uses [`@aboutcircles/miniapp-sdk`](https://www.npmjs.com/package/@aboutcircles/miniapp-sdk) for host wallet integration.
- Uses `viem` for onchain reads and calldata encoding.
- The app targets:
  - Faucet: `0xbBD0173aafB8b52d6910DD3836dCFE85fc25CA8a`
  - Hub: `0xc12C1E50ABB450d6205Ea2C3Fa861b3B834d13e8`
  - gCRC token avatar: `0xc19bc204eb1c1d5b3fe500e5e5dfabab625f286c`
