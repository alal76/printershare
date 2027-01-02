<!-- Beta test version v1.3.0 -->
# Development

```bash
cd portal
npm install

npm run dev          # Vite dev server + Express with hot reload
npm run lint         # ESLint (must be 0 errors, 0 warnings)
npm run type-check   # TypeScript strict check
npm test             # Unit tests (client + server)
npm run test:e2e     # Playwright E2E tests
```

### Project layout

```
portal/
├── server/                  Express API (CommonJS)
│   ├── app.js               Bare app (used by tests)
│   ├── index.js             Entry point (app.listen)
│   ├── data/
│   │   └── device-quirks.json
│   ├── lib/
│   │   ├── auth.js            Session tokens, rate limiting, password management
│   │   ├── env.js             .env read/write helpers
│   │   ├── device-quirks.js   Quirks catalogue lookup
│   │   ├── scanner-prefs.js   Portal-side "default scanner" preference (SANE has none)
│   │   └── network-scanner.js Static network scanner entries (sane-airscan's airscan.conf)
│   └── routes/              One file per API resource
└── src/                     Vue 3 + TypeScript SPA
    ├── components/
    ├── composables/
    ├── router/
    ├── stores/
    └── views/
```

See [CONTRIBUTING.md](../CONTRIBUTING.md) for conventions and how to add a device.
