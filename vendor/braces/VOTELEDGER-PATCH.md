# Local bounded-walker mitigation

This is the MIT-licensed braces 3.0.3 source, retained with its original license and attribution. The local package is named @voteledger/braces 3.0.3-voteledger.1 and replaces the transitive braces dependency through an explicit file override.

GHSA-vfj7-8cjw-p6xm affects recursive AST walks. The public advisory lists no upstream patched release as of 7 October 2026. Before compile, expand or stringify recurses, an iterative walk rejects nesting beyond 64 and cyclic child references. A regression checks hostile nested input and ordinary glob compatibility. This is a disclosed local mitigation, not an upstream release or an independent security certification.

Source advisory: https://github.com/advisories/GHSA-vfj7-8cjw-p6xm
