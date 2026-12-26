# VoteLedger FYP

**A local-first voting prototype for university and organizational elections.**

VoteLedger brings election setup, private ballot submission, receipt verification, and results into one browser-based workspace. The application can run without a cloud connection after its dependencies are installed. This is a final-year project and a research prototype, not a certified system for public elections.

## Interface preview

<img src="docs/images/voteledger-desktop.jpg" width="760" alt="VoteLedger first-run workspace on desktop">

<img src="docs/images/voteledger-mobile.jpg" width="290" alt="VoteLedger public receipt check at mobile width">

*Captured from a clean local run in Chromium. No real voter, ballot, or credential data is shown.*

## What it includes

- **Election administration:** Manage elections, eligible voters, results, and audit history from a role-restricted workspace.
- **Voter experience:** A dedicated ballot flow, results view, and public receipt check. The interface supports English, Urdu, and Roman Urdu.
- **Ledger and verification:** Semaphore-based proofs and three local ledger replicas support the ballot and receipt workflow. All three replicas run on the same machine in a standard local setup.
- **Analytics:** A Python service runs alongside the web app and Node API. Optional Firestore sync mirrors certified ledger history; it does not replace local backup.

## Quick start

Clone the repository. For source development, use **Linux or WSL2** with Git, Node.js 24, and Python 3.12 with `venv` available. The package declares Node.js 22 as its minimum, but Node.js 24 is the verified version. The initial install needs internet access.

```bash
git clone https://github.com/AliHadi-11/VoteLedger-FYP.git
cd VoteLedger-FYP
bash scripts/cloud/setup.sh
npm run build

# Run with isolated local data and no Firestore sync.
export VOTELEDGER_DATA="$(mktemp -d)"
export VOTELEDGER_SYNC_ENABLED=false VOTELEDGER_AUTO_ADMIN=false
npm start
```

Open **[http://localhost:3000](http://localhost:3000)**. If prompted, complete the initial administrator setup with test-only credentials. The first-run setup code appears in the launcher and in `first-run-code.txt` inside your chosen data directory. Keep it private. Stop the app with **Ctrl+C**. To keep your local test data between runs, reuse the same private data directory rather than creating a new one.

Run the following separately, with the app stopped, to verify the build and services:

```bash
npm run typecheck
bash scripts/cloud/smoke.sh
```

The smoke check starts the site, API, analytics service, and ledger replicas with fresh data. See [Cloud development](CLOUD-DEVELOPMENT.md) for the verification record and known lint issue.

## Compatibility and access

| Where | How to use it |
| --- | --- |
| Linux / Windows with WSL2 | Follow the source setup above. Verified on Linux with Node.js 24 and Python 3.12. |
| Native Windows | The portable Windows release is separate. This repo does not include its bundled runtimes or office data. |
| Codex Cloud | Connect the `VoteLedger-FYP` GitHub repository to your own Codex Cloud environment. GitHub hosts the code, so development does not require the office PC to stay on. |
| Mobile browser | The web interface adapts to a phone-sized viewport. A phone needs a reachable running instance; its own `localhost` cannot open the app on your laptop. A public demo is not configured. |

## Project layout

| Path | Purpose |
| --- | --- |
| `app/`, `components/`, `lib/` | Next.js and React interface, TypeScript, and shared app code |
| `server/` | Node API, local SQLite storage, and ledger services |
| `ai-module/` | Python analytics service |
| `scripts/cloud/` | Dependency setup and isolated runtime smoke check |

**Data and deployment:** GitHub syncs source code only. Keep ballots, settings, keys, accounts, and backups out of Git. Cloud task storage is temporary and is not a backup. Use synthetic data for demos and leave Firestore disabled unless you have a separate, approved test environment.

## Contribute

Bug reports, focused pull requests, accessibility improvements, translations and tests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the safe workflow and suggested starter tasks. Maintainers review changes before merging. Use synthetic data only; do not share real voter information or credentials.
