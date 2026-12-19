# Caffeine brand kit

[Open the gallery](index.html) to compare logo sizes, meet the crew and download the artwork. Write **Caffeine** in prose and **Bean** for the foreman. The command is `caffeine`.

![Caffeine. Requests in. Reviewed pull requests out.](social/readme-hero.svg)

## Caffeine Factory Tour

Open [the demo](demo/index.html) in a browser and select **Run tour**. See how to turn your workflow into reusable [Blueprints](../docs/executable-blueprints.md), set the runtime and required checks in `factory.yaml`, choose a build model in the worker’s YAML, and add [Benchmark and Upgrade](../docs/benchmark-upgrade.md). The tour follows two optional modules. Benchmark replays three tasks twice per model. Upgrade rules out the fastest model after a test failure and selects a qualifying model for the next build. The chart uses illustrative results for a worker substitution on Paseo with automatic adoption enabled. Herdr and Orca also support prompt trials. The closing scene shows the goal of automatically discovering new technology. “Built for 100× development” describes the ambition behind the factory.

The [demo folder](demo/) is a standalone static site. Serve it with `npx serve brand/demo` from the repository root or upload its contents together to a static host. The player bundles GSAP, the fonts, and the [Kokoro narration](scripts/tour-voice/README.md). The arrow keys seek five seconds and Escape returns to the opening illustration.

## Choose an asset

| Use | Files |
| --- | --- |
| Profile picture | [Avatar SVG](logo/avatar.svg) · [1024px PNG](png/avatar-1024.png) |
| App icon | [Paper](logo/app-icon.svg) · [Tomato](logo/app-icon-tomato.svg) · [1024px PNG](png/app-icon-1024.png) · [180px PNG](png/app-icon-180.png) |
| Small spaces | [Favicon](logo/favicon.svg) · [32px PNG](png/favicon-32.png) · [Bean mark](logo/mark.svg) · [Reversed](logo/mark-dark.svg) |
| Horizontal lettering | [Light](logo/wordmark.svg) · [Dark](logo/wordmark-dark.svg) |
| Stacked lettering | [Light](logo/wordmark-stacked.svg) · [Dark](logo/wordmark-stacked-dark.svg) |
| Head with name | [Light](logo/lockup.svg) · [Dark](logo/lockup-dark.svg) · [Stacked light](logo/lockup-stacked.svg) · [Stacked dark](logo/lockup-stacked-dark.svg) |
| README, 1280 × 440 | [Light](social/readme-hero.svg) · [Dark](social/readme-hero-dark.svg) |
| Core workflow, 640 × 640 | [Light](social/core-workflow.svg) · [Dark](social/core-workflow-dark.svg) |
| Delivery loop, 640 × 840 | [Light](social/delivery-loop.svg) · [Dark](social/delivery-loop-dark.svg) |
| Benchmark and Upgrade loop, 640 × 640 | [Light](social/benchmark-upgrade-loop.svg) · [Dark](social/benchmark-upgrade-loop-dark.svg) |
| Repository social preview, 1200 × 630 | [PNG for upload](png/og-card.png) · [SVG](social/og-card.svg) |

Use the square avatar as supplied. It leaves room for a circular crop. At sizes below 32px, use the single coffee bean. Keep the lettering proportional and leave at least half a capital letter’s height clear on every side.

## Meet the crew

| | Character | Job |
| --- | --- | --- |
| <img src="mascot/crew/bean.svg" height="72" alt=""> | [Bean](mascot/crew/bean.svg) | The foreman wears a teal factory cap and coffee-bean headphones. |
| <img src="mascot/crew/sketch.svg" height="72" alt=""> | [Sketch](mascot/crew/sketch.svg) | Checks the plan against the request. |
| <img src="mascot/crew/bolt.svg" height="72" alt=""> | [Bolt](mascot/crew/bolt.svg) | Builds the change with a wrench almost as big as the builder. |
| <img src="mascot/crew/scout.svg" height="72" alt=""> | [Scout](mascot/crew/scout.svg) | Gives the work an independent review. |
| <img src="mascot/crew/pop.svg" height="72" alt=""> | [Pop](mascot/crew/pop.svg) | Delivers the reviewed pull request. |

Keep the uneven espresso outlines, flat colors and individual silhouettes. For a group scene, vary the heights and let the crew share a task. Avoid texture, shading and gradients.

## Color and type

| Ink | Value | Use |
| --- | --- | --- |
| Espresso | `#542D22` | Lettering and outlines |
| Paper | `#FFFBF3` | Light background, lettering on dark |
| Factory teal | `#36B49A` | Bean’s cap and Bolt |
| Butter yellow | `#F9D83E` | Sketch |
| Workshop blue | `#65B9E7` | Scout |
| Tomato | `#E84A32` | Pop |

Use espresso on paper and paper on night for text. [JSON tokens](tokens.json) include contrast ratios and supporting colors. [CSS variables](tokens.css) use the `--cb-` prefix.

The wordmark is custom lettering. Use Bricolage Grotesque for headings and body copy and JetBrains Mono for commands. The banner tagline uses outlined Bricolage Grotesque at weight 600.

## Build the kit

From the repository root, with Node and `rsvg-convert` available (`brew install librsvg` on macOS), run

```sh
node brand/scripts/build.mjs
```

Edit [the crew](scripts/factory.mjs), [the capitals](scripts/lettering.mjs) or [the layouts and tokens](scripts/build.mjs), then rebuild. The [original concept and prompt](sources/README.md) document the artwork’s origin. Every production SVG is self-contained.

To change the tagline or workflow labels, edit the text in [the outline script](scripts/outline-wordmark.py) and the corresponding layout in [the generator](scripts/build.mjs). With fontTools installed and the [Bricolage Grotesque variable font](https://github.com/google/fonts/tree/main/ofl/bricolagegrotesque) available, run `python3 -I brand/scripts/outline-wordmark.py <font.ttf> > brand/scripts/wordmark.json` before rebuilding.

## Legacy artwork

The original plush [turnaround](mascot/turnaround.svg), [poses](mascot/poses/), [expressions](mascot/expressions/), [emoji](emoji/) and [3D prompt pack](3d-prompt-pack.md) remain available for existing uses. Use the factory crew for new work.
