# Caffeine for npx and bunx

This package contains the minimal Caffeine release for macOS and Linux with Node.js 24 or later and a Unix shell. It includes Blueprint, Benchmark, Upgrade, delivery, checkpoints, jobs, routes, scoring, and all three worker runtimes.

Run a command from the project where you want to work.

```sh
npx getcaffeine@latest blueprint list
bunx getcaffeine@latest blueprint list
```

Use `install [codex|claude|all]` to link Caffeine into Codex, Claude Code, or both. It extracts the same archive into `~/.caffeine`, or the directory selected by `CAFFEINE_HOME`. Choose a path that does not exist for a new installation. You can rerun installation for the same npm version and directory to finish linking.

```sh
npx getcaffeine@latest install
bunx getcaffeine@latest install codex
```

After installation, run `caffeine --version` and open a new assistant session. Commands run directly through npx or bunx use a separate versioned runtime under `$XDG_CACHE_HOME/caffeine/npm` or `~/.cache/caffeine/npm`. For the board, performance reports, or Slack and Lark, see the [full release](https://github.com/0xroylee/caffeine/releases/latest).

## Pack a published release

Download the minimal archive, release manifest, and checksums from the same GitHub release. From the repository root, run:

```sh
node scripts/npm/pack.mjs /path/to/release-assets /path/to/output
```

Try the generated tarball with either runner.

```sh
npx --yes --package=/path/to/getcaffeine-0.3.0.tgz getcaffeine --version
bunx --package /path/to/getcaffeine-0.3.0.tgz getcaffeine --version
```
