# Coffee Bean Factory updates

## One Benchmark command: `bean bench`

[PR #183](https://github.com/0xroylee/coffee-bean-factory/pull/183) landed on `main` on December 18, 2026. It was available from source that day, with no tagged release yet. To update a Git installation that tracks `main`, run `bean update`.

### What changes for you

`bean bench preview|run|compare` is now the documented name for Benchmark. `bean benchmark …` still works. It gives the same output and prints one line on stderr: `bean benchmark is now bean bench. This alias will be removed in a later release.` Switch your scripts to `bean bench` before the alias goes. Nothing else about Benchmark changes.

[Benchmark guide](benchmark-upgrade.md)

## Adaptive checkpoint reviews

[PR #121](https://github.com/0xroylee/coffee-bean/pull/121) landed on `main` on December 14, 2026. It was available from source that day, with no tagged release yet. To update a Git installation that tracks `main`, run `bean update`.

### What changes for you

You can leave an in-scope fix running when the same bug comes back. Coffee Bean Factory investigates why the fix failed and tries a revised approach within the approved time and token budget. You still decide whether to change the scope, grant new permissions or accept a known limitation.

| When | Before #121 | With checkpoint reviews |
| --- | --- | --- |
| A change has several risks | One reviewer covered the whole change. | One to three reviewers can check the same version in parallel. You can make a specialist’s scope required or advisory. |
| A fix fails the same requirement again | Work stopped for a revised plan and a new instruction. | The coordinator tests the failed assumption and continues within budget. |
| A blocker survives review | Two rounds were standard. A third needed advance approval and only covered a new, in-scope blocker. | From round three, the coordinator investigates further. You can still set a hard cap. |

In the [local delivery exercise](../examples/benchmarks/planning/README.md#exercise-checkpoint-delivery-locally), a Linux menu link opened a real page for the wrong operating system. The link check passed. The correctness reviewer caught the mistake. The corrected version passed in round four. With an explicit three-round cap, the same failure stopped delivery.

### What still blocks publication

Correctness, every required review and the project’s required checks must pass on the final version. An advisory suggestion can wait. If a reviewer is interrupted, Coffee Bean Factory can keep completed reviews for unchanged scopes on that same version.

[Configure review scopes](../automation/coffee-bean/skills/intake-task/references/repo-config.md#review-scopes) · [Compare review time and token use](../examples/benchmarks/planning/README.md#compare-checkpoint-reviews)
