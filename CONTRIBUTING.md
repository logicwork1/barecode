# Contributing

Build the CLI with `cargo build --locked`, and run `cargo fmt --all -- --check` plus `cargo test --workspace --locked`. The desktop client requires Node.js 22.12+; run `npm ci` and `npm test` in `desktop/` on macOS for the Electron integration tests.

Keep task strategy in the model. Changes that add a prompt rule, tool, automatic memory policy, or workflow should explain the benefit in an evaluation rather than assume it. Prefer deterministic loopback fixtures for transport and runtime changes. Do not add account tokens, private transcripts, or API response dumps to fixtures.

When changing user-facing behavior, update both READMEs. Attribute benchmarks to the harness and suite version that actually produced them, and report negative results as well as wins. For security issues, see [SECURITY.md](SECURITY.md).
