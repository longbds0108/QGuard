# QGuard web

Next.js, TypeScript and Tailwind CSS. Only the landing page (`/`) exists so far.

```bash
npm install
npm run dev        # http://localhost:3000
npm run lint
npm run typecheck
npm run build
```

- `lib/site.ts` holds every outbound link. Set `appUrl` when the dApp routes ship
  and `githubUrl` when the repository is public; the landing page picks both up.
- `lib/network-status.ts` reads the latest and finalized heads from the public QMS
  Testnet RPC. It is read-only and needs no wallet.
- `components/landing/q-model.ts` builds the QGuard mark in 3D; `hero-scene.ts` and
  `story-scene.ts` direct it, and `q-glyph.tsx` is the flat version for diagrams.
- `hero-still.webp` is the first frame of `hero-scene.ts` (`STILL_TIME`), with matching
  label positions in `globals.css`. Recapture it if the model or camera changes.
  `cta-still.webp` is a render of the same model.
