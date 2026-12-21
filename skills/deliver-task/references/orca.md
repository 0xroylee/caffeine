# Orca runtime

Local Pi jobs, reviewed local delivery and same-repository PR handoffs are available. The same [local delivery controller](runtime.md#local-delivery) runs headless turns on Orca in dedicated slots. Only Paseo can host a coordinator today. Caffeine refuses managed handoff, `caffeine job start --role` and heartbeat registration on Orca.

[Item 5](https://github.com/0xroylee/caffeine/blob/72426656f9e1a7fa0cdf1e5e4cb7ea245766d9f4/docs/runtime-neutral-plan.md#item-5-orca-workers-as-orca-agents) covers Orca workers as agents. It waits until `orca agent launch` can set the permission mode for each launch. [Item 6](https://github.com/0xroylee/caffeine/blob/72426656f9e1a7fa0cdf1e5e4cb7ea245766d9f4/docs/runtime-neutral-plan.md#item-6-hand-off-to-a-coordinator-on-any-runtime) covers coordinator handoff.

## Setup

Set `runtime: orca` in the task settings. Use an enabled, dedicated Orca profile and a matching Pi status extension for Pi. See [Orca setup](https://github.com/0xroylee/caffeine/blob/main/docs/orca.md#configure-an-isolated-profile).

## Local delivery

Use the [local delivery commands](herdr.md#local-delivery) with unique Orca slot names in place of Herdr pane IDs. For Pi delivery, set `backends.orca.checksFile` in `workers.yaml` or pass `--checks FILE`. Use [host PR delivery](runtime.md#host-pr-delivery) for a same-repository PR.

## Recovery

Follow [local delivery recovery](herdr.md#recovery) with the recorded Orca profile and slots. Forks use Paseo.
