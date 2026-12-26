# Contributing to VoteLedger

VoteLedger is a final-year research prototype. We welcome constructive bug reports, documentation fixes, accessibility improvements, and tests. It is not certified for real elections.

## Getting started

1. Read [README](README.md) and [cloud setup](CLOUD-DEVELOPMENT.md).
2. Fork the repository and create a branch for one focused change.
3. Use a fresh, isolated development data directory and disable Firestore sync. Use synthetic data only; never enter real CNICs, ballots, identities or production credentials.
4. Run `npm run typecheck`, `npm run build`, and `bash scripts/cloud/smoke.sh`. Note the existing documented lint issue and report any checks you couldn't run.
5. Open a pull request with the problem, the change, verification steps, and clearly labeled synthetic screenshots if useful. Maintainers review proposals before merging; no outside contributor needs direct write access.

## Good first contributions

- Improve keyboard navigation, accessibility and small-screen layouts.
- Improve translations and setup documentation.
- Add isolated tests for valid and invalid input, receipt verification, and failure handling.
- Improve operational documentation for backups and safe test environments.

## Privacy and security

Never commit or attach real voter information, ballot data, signing keys, passwords, recovery codes, logs, database files or private screenshots. Don't test on a real election or shared production system. Use GitHub's private vulnerability reporting if enabled; otherwise request a private contact channel without disclosing details in public issues. Do not publish proof-of-concept exploits or reproduction data containing secrets.

Only submit material you have permission to contribute. The repository has no blanket open-source license for the project's original code at present; public visibility and GitHub's fork/PR workflow do not grant unrestricted redistribution or reuse rights. Third-party components retain their respective licenses.
