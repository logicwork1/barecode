# Contributing

Build the CLI with `cargo build --locked`, and run `cargo fmt --all -- --check` plus `cargo test --workspace --locked`. The desktop client requires Node.js 22.12+; run `npm ci` and `npm test` in `desktop/` on macOS for the Electron integration tests.

Keep task strategy in the model. Changes that add a prompt rule, tool, automatic memory policy, or workflow should explain the benefit in an evaluation rather than assume it. Prefer deterministic loopback fixtures for transport and runtime changes. Do not add account tokens, private transcripts, or API response dumps to fixtures.

When changing user-facing behavior, update both READMEs. Attribute benchmarks to the harness and suite version that actually produced them, and report negative results as well as wins. For security issues, see [SECURITY.md](SECURITY.md).

For self-iteration, follow the [repo-local RSI workflow](docs/rsi.md) and keep the next task in [`rsi/NEXT.md`](rsi/NEXT.md). Verification and handoff do not trigger a release.

## Release versions

Use one SemVer number for `crates/barecode/Cargo.toml`, its entry in `Cargo.lock`, and `desktop/package.json` / `desktop/package-lock.json`. `npm --prefix desktop run build:engine` verifies the built CLI reports the same version as the desktop package. The macOS packager copies the desktop version into the bundle metadata.

After review and tests, create an annotated `vX.Y.Z` tag on the exact release commit on `main` and push the tag (for example, `git tag -a v0.6.1 -m "Barecode v0.6.1"` then `git push origin v0.6.1`). CI checks that the tag matches the version in source. Do not move published tags; make a new version for corrections.

For every verified iteration, publish a GitHub Release on the annotated tag. Include user-visible changes, upgrade or compatibility notes, and how the changes were verified; record deployment caveats separately from passing tests. Use `gh release create vX.Y.Z --verify-tag --title "Barecode vX.Y.Z" --notes-file <notes-file>` once the tag is on GitHub. Track the RSI workflow in the README, not a running list of version-specific changes.
