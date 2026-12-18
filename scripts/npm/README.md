# Caffeine for npx

This package contains the minimal Caffeine release for macOS and Linux with Node.js 24 or later and a Unix shell. It includes Blueprint, Benchmark, Upgrade, delivery, checkpoints, jobs, routes, scoring, and all three worker runtimes.

Run a command from the project where you want to work.

```sh
npx @0xroylee/caffeine@latest blueprint list
```

Use the `install` command to link Caffeine into Codex, Claude Code, or both. It extracts the same archive into `~/.caffeine`, or the directory selected by `CAFFEINE_HOME`. Choose a path that does not exist for a new installation. You can rerun installation for the same npm version and directory to finish linking.

```sh
npx @0xroylee/caffeine@latest install
npx @0xroylee/caffeine@latest install codex
```

Commands run directly through npx use a separate versioned runtime under `$XDG_CACHE_HOME/caffeine/npm` or `~/.cache/caffeine/npm`. Open new assistant sessions after linking skills. For the board, performance reports, or Slack and Lark, see the [full release](https://github.com/0xroylee/caffeine/releases/latest).

## Pack a published release

Download the minimal archive, release manifest, and checksums from the same GitHub release. From the repository root, run:

```sh
node scripts/npm/pack.mjs /path/to/release-assets /path/to/output
```

Try the generated tarball with `npx --package=/path/to/0xroylee-caffeine-0.3.0.tgz caffeine-run --version`. Publishing requires write access to the `@0xroylee` npm scope.
