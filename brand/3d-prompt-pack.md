# Legacy Bean 3D prompt pack

The original plush SVG kit sets what Bean looks like. This pack turns it into soft 3D plush renders in the style of the reference, using an image model (Midjourney v7, GPT Image, Ideogram, Flux or similar). Every prompt starts from the same style lock so renders match each other and the vector kit.

## Before you start

1. Attach the character references. Use [`png/bean-front-1024.png`](png/bean-front-1024.png) for the look and [`png/bean-turnaround.png`](png/bean-turnaround.png) for proportions. In Midjourney, pass the front render as an omni or character reference. In GPT Image, attach both and say "match this character exactly".
2. Paste the style lock, then one shot prompt.
3. Check the result against the acceptance list at the end before you use it.

## Style lock

Paste this before every shot prompt.

```text
Bean, a soft plush mascot in a hooded suit, wearing headphones whose ear cups are roasted coffee beans.
Silhouette: a tall dome hood that runs almost straight down into a softly flared, rounded torso; long thick sausage arms that hang clear of the body to the hips; two short, thick, separate legs with flat soles; no neck, no fingers, no toes.
Headphones: a slim dark-roast padded headband (#5E3B26) over the top of the hood; each ear cup is a large satin-matte roasted coffee bean (#8B5A3C) standing upright on the side of the hood, with a pale latte S-shaped crease (#D9B48C) facing outward and a dark cushion where it meets the hood.
Fur: dense, short, velvety cream plush (#E9D6B9), lighter on top (#F8EEDD), deeper in shadow (#BC9F7C). Matte, not shiny.
Face: a wide rounded-rectangle opening set flush in the hood; the face inside is smooth warm skin (#F3DDC8) with a soft shadow from the hood; two small round espresso-black eyes (#2A1A12) set wide apart and low, one tiny white catchlight each; a small simple mouth; soft pink blush on the cheeks.
No clothing and no other accessories.
Personality: calm, quietly capable craftsperson. Relaxed, unhurried, kind.
Render: soft 3D character render, studio product photography, large soft key light from upper left, gentle fill, soft contact shadow, shallow depth of field, warm crema background (#F4E8D6), clean, high detail fur.
```

Negative prompt, where the tool supports one:

```text
animal ears, horns, round headphone cups, nose, teeth, eyebrows unless asked, fingers, shoes, scarf, clothing, hat, glasses, text, logo, watermark, harsh specular highlights, glossy plastic, purple, neon, blue background, multiple characters, horror, realistic human features
```

Midjourney parameters: `--ar 1:1 --style raw --stylize 150 --v 7`, plus your reference flag. Use `--ar 4:5` for full-body poses and `--ar 16:9` for banners.

## Turnaround

| Shot | Prompt after the style lock |
| --- | --- |
| Front | `Full body, front view, standing straight, arms relaxed at sides, calm small smile, centered, character turnaround sheet style.` |
| Three-quarter | `Full body, three-quarter view turned to the viewer's right, arms relaxed, calm small smile.` |
| Side | `Full body, strict side profile facing right, one coffee-bean ear cup seen face-on with its crease, face opening visible at the front edge.` |
| Back | `Full body, back view, smooth rounded back, the headband over the top and the two bean cups seen edge-on.` |
| Sheet | `Character turnaround sheet: front, three-quarter, side and back views in one row, same scale, same lighting, evenly spaced, plain crema background.` |

## Expressions

Use a head-and-shoulders crop, `--ar 1:1`. The table pairs each expression with its product state.

| Name | State | Prompt after the style lock |
| --- | --- | --- |
| calm | Ready | `Head and shoulders, relaxed dot eyes, small gentle smile.` |
| focused | Running | `Head and shoulders, eyes half-lidded in concentration, mouth a small determined line, three thin curls of coffee steam rising above the head.` |
| thinking | Planning | `Head and shoulders, eyes glancing up and to the right, small round "o" mouth, three small thought bubbles rising to the upper right.` |
| asking | Needs you | `Head and shoulders, slightly widened eyes, eyebrows gently raised, small wavy unsure mouth, a small speech bubble with a question mark at upper right.` |
| oops | Check failed | `Head and shoulders, eyes squeezed shut in ">" and "<" shapes, small wobbly mouth, one light-blue sweat drop on the side of the hood. Sheepish, not upset.` |
| happy | Passed | `Head and shoulders, eyes closed in happy upward arcs, small open smile showing a tiny red tongue, stronger blush, one small red four-point sparkle.` |
| sleepy | Paused | `Head and shoulders, eyes peacefully closed, tiny mouth, three small "z" letters drifting to the upper right.` |
| wink | Handed off | `Head and shoulders, left eye open, right eye winking, small grin.` |

## Poses

Full body, `--ar 4:5`. Each pose stands for a Coffee Bean Factory capability.

| Name | Prompt after the style lock |
| --- | --- |
| hello | `Full body, waving hello with the right arm raised, calm smile, welcoming.` |
| benchmark | `Full body, holding a small cream stopwatch with an espresso rim in the right mitten, looking at it with focused half-lidded eyes.` |
| blueprint | `Full body, holding an unrolled blueprint sheet in front of the belly with both mittens, crisp white diagram lines of boxes and arrows on blue paper, curious "o" mouth.` |
| automation | `Full body, holding a small dark wrench in the right mitten, two cream gears floating behind, three curls of coffee steam above the head, focused.` |
| review | `Full body, holding a magnifying glass with a dark handle in the right mitten, curious expression.` |
| shipped | `Full body, holding a tall dark flagpole with a small tomato-red pennant showing a white check mark, happy closed-eye smile.` |

## Scenes for marketing

Keep one Bean per image and leave quiet space for text.

- `Bean sitting at a tiny wooden workbench, assembling a small paper pull-request card, warm morning light, cozy workshop, shallow depth of field.`
- `Bean asleep in a big ceramic coffee cup while three small robot arms keep working in the soft-focus background, night, warm lamp light.`
- `Bean standing on a conveyor belt next to identical tiny paper boxes labeled with check marks, minimal factory set in crema and roast tones.`

## Acceptance check

Reject a render if any of these fail.

- Both ear cups read as coffee beans: roasted brown ovals with a visible pale S-crease. If they look like ordinary round headphones, regenerate.
- The body is cream plush, the face is warm skin set flush in the hood, and the headphones are roast brown.
- Bean has dot eyes, a small mouth and blush, with no nose, teeth or eyebrows unless the shot asks for them.
- Bean wears only the headphones: no clothing, other accessories or text.
- The lighting is soft and the fur is matte.

Save accepted renders as `brand/renders/<shot>.png` at 2048px or larger and link them under [legacy artwork](README.md#legacy-artwork).
