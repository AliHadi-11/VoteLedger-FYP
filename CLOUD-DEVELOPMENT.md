# VoteLedger FYP cloud development

This source-only copy is separate from the portable Windows release. It does not carry forward office SQLite files, settings/signing keys, personal data, admin credentials, TOTP QR codes, logs, Windows runtimes, or backup archives.

## Codex Cloud
- Use Node.js 24 and Python 3.12 on Linux (the app declares Node.js 22 or newer).
- Setup command: `bash scripts/cloud/setup.sh`.
- Build command: `npm run build`.
- Runtime verification: `bash scripts/cloud/smoke.sh`. It launches the existing services on loopback with fresh temporary storage and Firestore disabled, checks the website and services, then stops them.
- For an interactive task, use an isolated development data path and no production secrets. Do not enable Firestore sync against production. The archived regression suite is not part of this initial source snapshot; this smoke check does not replace it.

The default app data is local SQLite plus a settings file that holds application and signing keys. A cloud task's temporary data is not canonical storage. GitHub syncs source, not ballots, accounts, or signing keys. Optional Firestore sync mirrors certified ledger history; it is not a substitute for the entire local database and settings. Use a separate development environment and synthetic data for testing.

An always-available browser demo is separate from Codex Cloud. Use a single private Linux service capable of running the website, Node API, ledger processes, and Python analytics together, behind HTTPS. Keep internal ports on loopback. For a persistent demo use an encrypted, access-controlled data volume with backups; do not upload the office data or keys into source control or use them by default. No public demo or deployment has been enabled by this setup.
 
## Clean Linux verification
Node.js 24.24.0 and Python 3.12.16: Node and Python dependency installation, production build, TypeScript checks, and the website/API/analytics smoke check passed. ESLint reports one React Hooks error in `components/App.tsx` (`react-hooks/set-state-in-effect`). No application code was changed to silence it. The smoke check used newly generated local data and did not connect to Firestore.
