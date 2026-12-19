(() => {
  'use strict';

  const SVG = 'http://www.w3.org/2000/svg';
  const WIDE = '0 0 1200 680';

  const jobs = [
    { name: 'Triage', task: 'Sort new issues', color: 'var(--cb-yellow)' },
    { name: 'Delivery', task: 'Build and test', color: 'var(--cb-teal)' },
    { name: 'Review', task: 'Check a pull request', color: 'var(--cb-blue)' },
  ];

  const plans = `
    <g id="tour-plans" class="tour-note">
      ${jobs.map(({name, task, color}, i) => `
        <g transform="translate(${72 + i * 364} 486) rotate(${i * 3 - 3} 164 80)">
          <g class="plan">
            <path d="M1 3 323 0 329 153 4 159Z" fill="var(--cb-espresso)" opacity=".24" transform="translate(6 7)"/>
            <path d="M1 3 323 0 329 153 4 159Z" fill="${color}" stroke="var(--cb-espresso)" stroke-width="4"/>
            <path d="M12 14 312 11 317 142 15 147Z" fill="none" stroke="var(--cb-espresso)" stroke-width="2"/>
            <text x="31" y="48" class="tour-mono">BLUEPRINT 0${i+1}</text>
            <text x="30" y="98" class="tour-title">${name}</text>
            <text x="31" y="132" class="tour-detail">${task}</text>
          </g>
        </g>`).join('')}
    </g>`;

  const paper = `
    <path d="M45 51 810 49 814 421 39 425Z" fill="var(--cb-espresso)" opacity=".19" transform="translate(8 10)"/>
    <path d="M45 51 810 49 814 421 39 425Z" fill="var(--cb-paper)" stroke="var(--cb-espresso)" stroke-width="4" stroke-linejoin="round"/>
    <path d="M344 41 500 37 508 60 347 65Z" fill="var(--cb-yellow)"/>`;

  const runtimes = `
    <g id="tour-runtimes" class="tour-board">
      <g class="runtime-note">
      ${paper}
      <text x="85" y="125" class="tour-title">Start with your setup</text>
      <path d="M86 150H771" stroke="var(--cb-peach)" stroke-width="3"/>
      ${['Paseo','Herdr','Orca'].map((name, i) => `
        <g transform="translate(${88 + i * 236} 186)">
          <g class="runtime">
            <path d="M0 0h204v112H0Z" fill="var(--cb-cream)" stroke="var(--cb-espresso)" stroke-linejoin="round" stroke-width="4"/>
            <path d="M0 31H204" class="tour-ink" style="stroke-width:3"/>
            <circle cx="18" cy="16" r="6" fill="var(--cb-tomato)"/>
            <circle cx="37" cy="16" r="6" fill="var(--cb-kraft)"/>
            <circle cx="56" cy="16" r="6" fill="var(--cb-teal)"/>
            <text x="102" y="87" text-anchor="middle" font-weight="800" font-size="42">${name}</text>
          </g>
        </g>`).join('')}
      <text x="429" y="374" class="tour-hand" text-anchor="middle" font-size="46">Keep the tools you use.</text>
      </g>
    </g>`;

  // The same delivery line is drawn, customized, and then reused with optional modules.
  const steps = [
    { name: 'Plan', x: 75, fill: 'var(--cb-yellow)' },
    { name: 'Build', x: 257, fill: 'var(--cb-teal)', model: 'Model A' },
    { name: 'Check', x: 439, fill: 'var(--cb-peach)' },
    { name: 'Review', x: 621, fill: 'var(--cb-blue)', model: 'Model B' },
  ];

  const blueprint = `
    <g id="tour-workflow" class="tour-board">
      <g id="workflow-sheet">
      ${paper}
      <g id="drawing">
        <path d="M45 51 810 49 814 421 39 425Z" fill="#deeff6" stroke="var(--cb-espresso)" stroke-width="4"/>
        <path d="M61 67 794 65 798 406 55 408Z" fill="none" stroke="var(--cb-navy)" stroke-width="2"/>
        <text x="84" y="130" class="tour-title">Delivery Blueprint</text>
        <text x="765" y="125" text-anchor="end" class="tour-mono">CAFFEINE</text>
      </g>
      <g id="old-flow">
        <text x="82" y="130" class="tour-title">Your current workflow</text>
        <text x="424" y="354" class="tour-hand" text-anchor="middle" font-size="46">Your team’s usual steps</text>
      </g>
      <path d="M85 222H736" class="tour-ink tour-trace" pathLength="100"/>
      ${steps.map(({name, x, fill, model}) => `
        <g transform="translate(${x} 175)">
          <g id="step-${name}">
            <rect width="155" height="92" rx="8" fill="${fill}" stroke="var(--cb-espresso)" stroke-width="4"/>
            <text x="77" y="58" text-anchor="middle" font-size="36" font-weight="800">${name}</text>
            ${model ? `<g class="assigned">
              <path d="M76 94v30" class="tour-ink"/>
              <rect y="121" width="155" height="62" rx="30" fill="var(--cb-paper)" stroke="var(--cb-espresso)" stroke-width="3"/>
              <text x="77" y="161" class="tour-mono" text-anchor="middle">${model}</text>
            </g>` : ''}
          </g>
        </g>`).join('')}
      <g id="flow-coffee"><use href="#coffee-bean" fill="#984620"/></g>
      <text x="424" y="354" class="tour-hand" id="reuse" text-anchor="middle" font-size="49">Save once, reuse on the next job.</text>
      </g>
    </g>
    <g class="yaml-position">
      <g id="tour-yaml">
        <rect x="5" y="7" width="464" height="242" rx="13" fill="var(--cb-espresso)" opacity=".22"/>
        <rect width="464" height="242" rx="13" fill="var(--cb-night)" stroke="var(--cb-espresso)" stroke-width="5"/>
        <path d="M0 55V13Q0 0 13 0H451Q464 0 464 13V55Z" fill="var(--cb-cream)" stroke="var(--cb-espresso)" stroke-width="5"/>
        <text x="23" y="37" class="tour-mono">.caffeine/factory.yaml</text>
        <circle cx="428" cy="27" r="9" fill="var(--cb-teal)" stroke="var(--cb-espresso)" stroke-width="3"/>
        <g class="yaml-code" xml:space="preserve">
          <text x="24" y="97">x-caffeine:</text>
          <text x="24" y="137">  runtime: <tspan fill="var(--cb-yellow)">paseo</tspan></text>
          <g id="new-check">
            <text x="24" y="177">  requiredChecks:</text>
            <rect x="13" y="189" width="438" height="42" rx="6" fill="var(--cb-peach)"/>
            <text x="24" y="220">    - unit-tests</text>
          </g>
        </g>
        <g id="build-worker">
          <rect y="261" width="464" height="202" rx="13" fill="var(--cb-night)" stroke="var(--cb-espresso)" stroke-width="5"/>
          <path d="M0 316v-42q0-13 13-13h438q13 0 13 13v42Z" fill="var(--cb-teal)" stroke="var(--cb-espresso)" stroke-width="5"/>
          <text x="23" y="297" class="tour-mono" style="font-size:20px">.caffeine/workers/build/worker.md</text>
          <g class="yaml-code" xml:space="preserve">
            <text x="24" y="358">harness:</text>
            <text x="24" y="399">  type: codex</text>
            <text x="24" y="440">  model: <tspan fill="var(--cb-yellow)">gpt-6.2-sol</tspan></text>
          </g>
        </g>
      </g>
    </g>`;

  // An illustrative Paseo trial. Each pair of cells represents two runs of one task.
  const trials = [
    { model: 'A', seconds: 100, color: 'var(--cb-blue)' },
    { model: 'C', seconds: 60, color: 'var(--cb-kraft)', failure: 3 },
    { model: 'D', seconds: 80, color: 'var(--cb-teal)' },
  ];

  const housing = (name, color, subtitle) => `
    <rect x="4" y="8" width="1030" height="480" rx="26" fill="var(--cb-espresso)"/>
    <rect width="1030" height="480" rx="26" fill="${color}" stroke="var(--cb-espresso)" stroke-width="6"/>
    <rect x="23" y="96" width="984" height="360" rx="12" fill="var(--cb-paper)" stroke="var(--cb-espresso)" stroke-width="4"/>
    <text x="78" y="66" class="tour-title">${name}</text>
    <text x="943" y="60" text-anchor="end" class="tour-mono">${subtitle}</text>
    ${[39,989].map(x=>`
      <circle cx="${x}" cy="48" r="13" stroke="var(--cb-espresso)" stroke-width="3" fill="var(--cb-cream)"/>
      <path d="M${x-6} 54l12-12" class="tour-ink"/>`).join('')}`;

  const modules = `
    <defs><clipPath id="module-window"><rect width="1200" height="585"/></clipPath></defs>
    <g id="tour-modules" clip-path="url(#module-window)">
      <g id="module-camera">
        <path d="M312 253v65m576-65v65" stroke="var(--cb-espresso)" stroke-width="35"/>
        <path d="M312 253v65m576-65v65" stroke="var(--cb-kraft)" stroke-width="24"/>
        <g id="delivery-line">
          <rect x="76" y="37" width="1048" height="225" rx="18" fill="#deeff6" stroke="var(--cb-espresso)" stroke-width="5"/>
          <text x="117" y="95" font-size="42" font-weight="800">Delivery Blueprint</text>
          <text id="before-build" x="1078" y="90" class="tour-mono" text-anchor="end">CURRENT BUILD</text>
          <text id="after-build" class="tour-green tour-mono" x="1078" y="90" text-anchor="end">NEXT BUILD</text>
          <path d="M200 157h800" class="tour-ink"/>
          ${steps.map(({name,fill,model},i)=>`
            <g transform="translate(${120+i*250} 119)">
              <rect width="210" height="71" rx="10" fill="${fill}" stroke="var(--cb-espresso)" stroke-width="4"/>
              <text x="105" y="48" text-anchor="middle" font-size="36" font-weight="800">${name}</text>
              ${model ? `<text x="105" y="114" text-anchor="middle" class="tour-detail">${model}</text>` : ''}
            </g>`).join('')}
          <g id="new-model">
            <rect x="367" y="195" width="216" height="57" rx="24" fill="var(--cb-yellow)" stroke="var(--cb-espresso)" stroke-width="4"/>
            <text x="475" y="236" text-anchor="middle" font-size="35" font-weight="800">Model D ✓</text>
          </g>
        </g>
        <g transform="translate(77 302) scale(.475)">
          <g id="benchmark">
            ${housing('Benchmark', 'var(--cb-yellow)', 'PASEO · EXAMPLE')}
            <g class="module-cover">
              <text x="515" y="267" font-size="79" text-anchor="middle" font-weight="800">Replay tasks</text>
              <text x="515" y="370" class="tour-hand" text-anchor="middle" font-size="76">Compare A, C and D</text>
            </g>
            <g id="trials">
              <text x="53" y="151" font-size="31" font-weight="800">Model</text>
              ${['Login', 'Export', 'Search'].map((name,i)=>`
                <text x="${230+i*137}" y="151" font-size="31" font-weight="700" text-anchor="middle">${name}</text>`).join('')}
              <text x="612" y="151" font-size="31" font-weight="800">Average time</text>
              ${trials.map(({model, seconds, color, failure}, i)=>`
                <g transform="translate(0 ${204 + 71*i})">
                  <path d="M43-37h936" stroke="#e8d9c6" stroke-width="2"/>
                  <text x="54" y="12" font-size="33" font-weight="800">${model}</text>
                  ${Array.from({length:6},(_,n)=>`
                    <g transform="translate(${204+137*Math.floor(n/2)+52*(n%2)} 0)">
                      <rect x="-20" y="-20" width="40" height="40" rx="8" stroke="#bfa78d" stroke-width="2" fill="var(--cb-cream)"/>
                      ${n !== failure ? `<path d="M-9 0 0 9 12-10" class="trial-pass" data-at="${26.74 + n * .41 + i * .09}" stroke="#187357" stroke-width="6" fill="none" stroke-linejoin="round" stroke-linecap="round"/>` :
                      `<g id="failure">
                        <rect x="-21" y="-21" width="42" height="42" rx="8" fill="#b6311a"/>
                        <path d="m-9-9 18 18m-18 0 18-18" stroke="white" stroke-width="6" stroke-linecap="round"/>
                      </g>`}
                    </g>`).join('')}
                  <g class="trial-coffee"><use href="#coffee-bean" fill="#984620"/></g>
                  <rect x="612" y="-19" width="244" height="38" rx="8" fill="var(--cb-cream)"/>
                  <rect class="time-bar" x="612" y="-19" width="${244*seconds/100}" height="38" rx="8" fill="${color}"/>
                  <text x="972" y="11" text-anchor="end" class="elapsed" font-size="33" font-weight="800">${seconds} s</text>
                </g>`).join('')}
              <rect id="reject-row" x="38" y="243" width="951" height="63" rx="12" fill="none" stroke="#b6311a" stroke-width="4"/>
              <rect id="winning-row" x="38" y="314" width="951" height="63" rx="12" fill="none" stroke="#187357" stroke-width="4"/>
              <g font-size="33" font-weight="750" text-anchor="middle">
                <text id="same-work" x="515" y="431">3 tasks × 2 runs per model</text>
                <text id="fastest" x="515" y="431">Model C finishes first</text>
                <text id="rejected" x="515" y="431" style="fill:#b6311a">C rejected · Export test failed</text>
                <text id="winner" x="515" y="431" class="tour-green">D passes all 6 runs · 20% less time than A</text>
              </g>
            </g>
          </g>
        </g>
        <g transform="translate(632 302) scale(.475)">
          <g id="upgrade">
            ${housing('Upgrade', 'var(--cb-teal)', 'TEAM POLICY · EXAMPLE')}
            <g class="module-cover">
              <text x="515" y="267" font-size="79" text-anchor="middle" font-weight="800">Apply team rules</text>
              <text id="keep" x="515" y="370" class="tour-hand" text-anchor="middle" font-size="76">Keep A until verified</text>
              <text id="applied" x="515" y="370" class="tour-hand tour-green" text-anchor="middle" font-size="76">Activated Model D</text>
            </g>
            <g id="policy">
              <text x="69" y="163" font-size="40" font-weight="800">Model D</text>
              ${['All tests pass', 'No drop in quality', 'At least 10% less time'].map((label,i)=>`
                <g transform="translate(85 ${234+i*75})">
                  <rect x="-19" y="-19" width="40" height="40" rx="8" fill="var(--cb-cream)" stroke="#bfa78d" stroke-width="2"/>
                  <path class="rule-pass" d="m-11 0 10 10 20-23" fill="none" stroke="#187357" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
                  <text x="45" y="12" font-size="34" font-weight="700">${label}</text>
                </g>`).join('')}
              <path d="M549 132v290" stroke="#e6d3b9" stroke-width="3"/>
              <text x="773" y="181" font-size="33" text-anchor="middle" font-weight="750">Automatic upgrades</text>
              <rect x="693" y="208" width="160" height="62" rx="31" fill="#187357"/>
              <text x="718" y="250" font-size="33" font-weight="800" style="fill:white">ON</text>
              <circle cx="820" cy="239" r="23" fill="var(--cb-paper)"/>
              <g id="accepted">
                <g transform="translate(777 362) rotate(-6)">
                  <rect x="-166" y="-51" width="332" height="102" rx="8" fill="none" stroke="#187357" stroke-width="6"/>
                  <text class="tour-green" y="16" font-size="49" text-anchor="middle" font-weight="800">Approved</text>
                </g>
              </g>
            </g>
          </g>
        </g>
      </g>
    </g>`;

  const vision = `
    <g id="tour-goal" class="tour-board">
      ${paper}
      <text x="85" y="115" class="tour-mono">OUR GOAL</text>
      <text x="85" y="173" class="tour-title">A factory that upgrades itself</text>
      ${['Discover','Test','Adopt'].map((label,i)=>`
        <g transform="translate(${88 + i*238} 218)">
          <g class="future">
            <rect width="201" height="78" rx="39" fill="${steps[i].fill}" stroke="var(--cb-espresso)" stroke-width="3"/>
            <text x="100" y="51" font-size="35" font-weight="800" text-anchor="middle">${label}</text>
          </g>
        </g>`).join('')}
      <path d="M290 257h34m205 0h34m204 0q30 0 14 40L761 322H100q-45-48-16-65l-6-10 6 10-12 6" class="tour-ink tour-trace" pathLength="100"/>
      <text x="426" y="387" class="tour-hand" text-anchor="middle" font-size="46">Your tasks. Your rules.</text>
    </g>`;

  function createSvg(tag, attributes, contents) {
    const element = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) {
      element.setAttribute(name, value);
    }
    element.innerHTML = contents;
    return element;
  }

  // Sample the entire line from one clock, including reverse seeks and the film's title.
  function conveyor(scene) {
    const pieces = Array.from(scene.querySelectorAll('.cargo'), group => ({
      group, shadow: group.firstElementChild, bean: group.lastElementChild,
    }));
    const rollers = scene.querySelectorAll('.roller');
    const gate = scene.querySelector('#meter');
    const tread = scene.querySelector('#tread');
    const taps = scene.querySelector('#cup-taps');
    const interval = 0.56;
    const cycle = interval * pieces.length;
    const drop = 0.32;
    const fall = 0.34;
    const edge = cycle - fall;
    const speed = (1062 - 133) / (edge - drop);

    return seconds => {
      const clock = seconds + cycle + 0.19;
      const rotation = (clock * speed / 15) * 180 / Math.PI;
      rollers.forEach(roller => roller.setAttribute('transform', `rotate(${rotation} ${roller.dataset.axis} 461)`));
      gate.setAttribute('transform', `rotate(${clock / interval * 90} 80 352)`);
      tread.setAttribute('stroke-dashoffset', -(clock * speed % 45));
      const impact = (clock + 0.06) % interval;
      taps.setAttribute('opacity', Math.max(0, 1 - impact / 0.18));
      pieces.forEach(({ group, shadow, bean }, index) => {
        const t = (clock + interval * index) % cycle;
        let x = 133 + speed * (t - drop);
        let height = 0;
        let angle = -21 + index * 31 % 42;
        if (t < drop) {
          const u = t / drop;
          x = 88 + 45 * u;
          height = 94 * (1 - u * u);
          angle -= 152 * (1 - u);
        } else if (t >= edge) {
          const u = (t - edge) / fall;
          x -= 12 * u * u;
          height = -102 * u * u;
          angle += 168 * u;
        } else {
          // The first two impacts lose height and contact time.
          const age = t - drop;
          const bounce = age < .2 ? age / .2 : Math.min(1, (age - .2) / .11);
          height = (age < .2 ? 15 : 4) * 4 * bounce * (1 - bounce);
          angle += 6 * Math.sin(2 * Math.PI * age / interval);
        }
        group.setAttribute('transform', `translate(${x} 465)`);
        shadow.setAttribute('opacity', t >= edge ? 0 : 0.36 * Math.max(0, 1 - height / 58));
        bean.setAttribute('transform', `translate(0 ${-15 - height}) rotate(${angle})`);
      });
    };
  }

  window.createMotion = (stage, reducedMotion) => {
    const factory = stage.querySelector('#factory');
    const scene = factory.querySelector('#factory-scene') || factory;
    const moveBeans = conveyor(scene);
    const originalViewBox = factory.getAttribute('viewBox') || WIDE;
    const overlay = createSvg('svg', {
      class: 'tour-overlay',
      viewBox: WIDE,
      'aria-hidden': 'true',
    }, runtimes + blueprint + plans + modules + vision);
    stage.append(overlay);

    const camera = { x: 0, y: 0, zoom: 1 };
    const panel = { x: 0, y: 0, zoom: 1 };
    const moduleCamera = overlay.querySelector('#module-camera');
    const beat = (selector) => overlay.querySelector(selector);
    const crew = (selector) => scene.querySelector(selector);
    let timeline;
    const motion = gsap.context(() => {
      timeline = gsap.timeline({ paused: true });
      const hide = overlay.querySelectorAll(`.tour-note, .tour-board, #drawing, #step-Check, .assigned, #tour-yaml, #new-check, #build-worker, #reuse,
        #flow-coffee, .trial-coffee, #tour-modules, #benchmark, #upgrade, #trials, .trial-pass, .elapsed, #same-work, #fastest, #failure,
        #reject-row, #rejected, #winning-row, #winner, #policy, .rule-pass, #accepted, #applied, #after-build, #new-model`);
      gsap.set(hide, { autoAlpha: 0 });
      gsap.set(overlay.querySelectorAll('.tour-trace'), {
        attr: { 'stroke-dasharray': 100, 'stroke-dashoffset': 100 },
      });

      const show = (element, start, end) => {
        const duration = reducedMotion ? 0 : 0.28;
        timeline.to(element, { autoAlpha: 1, duration, ease: 'power2.out' }, start);
        if (end !== undefined) {
          timeline.to(element, { autoAlpha: 0, duration, ease: 'power2.in' }, end);
        }
      };

      const draw = (element, time, duration = 0.65) => {
        timeline.to(element, {
          attr: { 'stroke-dashoffset': 0 },
          duration: reducedMotion ? 0 : duration,
          ease: 'power1.inOut',
        }, time);
      };

      const frame = (x, y, zoom, start, duration) => {
        timeline.to(camera, {
          x, y, zoom,
          duration: reducedMotion ? 0 : duration,
          ease: 'power2.inOut',
        }, start);
      };

      frame(24, 84, 1.3, 0.35, 1.25);
      frame(274, 126, 1.48, 4.68, 1.38);
      frame(199, 113, 1.33, 9.65, 1.08);
      frame(0, 15, 1, 14.6, 1.05);
      frame(250, 171, 1.61, 20.55, 0.9);
      frame(185, 149, 1.43, 25.65, 0.95);
      frame(286, 126, 1.42, 46.8, 1.06);
      frame(0, 0, 1, 52.4, 1.52);

      show(beat('#tour-runtimes'), 0.5, 4.7);
      show(beat('#tour-workflow'), 5.05, 14.7);
      draw(beat('#tour-workflow .tour-trace'), 5.4);
      timeline.set(beat('#old-flow'), { autoAlpha: 0 }, 7.4);
      show(beat('#drawing'), 7.4);
      show(beat('#reuse'), 7.56, 10.08);
      timeline.to(beat('#workflow-sheet'), {
        svgOrigin: '40 48', scale: 0.82, duration: reducedMotion ? 0 : 0.5, ease: 'power2.inOut',
      }, 9.58);
      show(beat('#tour-yaml'), 9.95, 14.7);
      show(beat('#new-check'), 11.36);
      show(beat('#build-worker'), 12.13);
      show(beat('#step-Check'), 11.36);
      timeline.fromTo(beat('#step-Build'), { x: 91 }, {
        x: 0, ease: 'power2.inOut', duration: reducedMotion ? 0 : 0.45,
      }, 10.91);
      overlay.querySelectorAll('.assigned').forEach((badge, i) => show(badge, 12.23 + i * 0.58));
      show(beat('#tour-plans'), 15.26, 20.63);
      // Zoom into the same two machines mounted below the build stage.
      const focus = (x, start, duration) => {
        const zoom = x === null ? 1 : 1 / 0.475;
        timeline.to(panel, {
          x: x === null ? 0 : 85 - x * zoom,
          y: x === null ? 0 : 44 - 302 * zoom, zoom,
          duration: reducedMotion ? 0 : duration, ease: 'power2.inOut',
        }, start);
      };
      show(beat('#tour-modules'), 21, 46.75);
      show(beat('#benchmark'), 21.59);
      show(beat('#upgrade'), 22.58);
      focus(77, 24.18, 1.05);
      show(beat('#trials'), 24.93);
      timeline.set(beat('#benchmark .module-cover'), { autoAlpha: 0 }, 24.91);
      show(beat('#same-work'), 24.97, 30.13);
      overlay.querySelectorAll('.trial-pass').forEach(cell => {
        show(cell, Number(cell.dataset.at));
      });
      overlay.querySelectorAll('.time-bar').forEach((bar, i) => {
        const duration = reducedMotion ? 0 : 2.45 * trials[i].seconds / trials[0].seconds;
        timeline.from(bar, { attr: {width: 0}, duration, ease: 'none' }, 28.45);
        show(bar.nextElementSibling, 28.45 + duration);
      });
      show(beat('#fastest'), 30.15, 31.78);
      show(beat('#failure'), 32.03);
      show(beat('#rejected'), 32.06, 34.34);
      show(beat('#reject-row'), 32.06, 34.34);
      show(beat('#winning-row'), 34.66);
      show(beat('#winner'), 34.66);

      focus(632, 38.56, 0.96);
      timeline.set(beat('#upgrade .module-cover'), { autoAlpha: 0 }, 38.58);
      show(beat('#policy'), 38.59, 43.83);
      overlay.querySelectorAll('.rule-pass').forEach((mark,i) => show(mark, 39.87 + i * 0.69));
      show(beat('#accepted'), 42.14);
      focus(null, 43.52, 0.95);
      timeline.set(beat('#upgrade .module-cover'), { autoAlpha: 1 }, 44.12);
      timeline.set(beat('#benchmark .module-cover'), { autoAlpha: 1 }, 43.52);
      timeline.set(beat('#trials'), { autoAlpha: 0 }, 43.52);
      timeline.set(beat('#keep'), { autoAlpha: 0 }, 44.1);
      show(beat('#applied'), 44.12);
      timeline.set(beat('#before-build'), { autoAlpha: 0 }, 44.6);
      show(beat('#after-build'), 44.6);
      show(beat('#new-model'), 44.78);
      show(beat('#tour-goal'), 47.2, 53.34);
      draw(beat('#tour-goal .tour-trace'), 48.35, 3.2);
      if (reducedMotion) return;

      const rise = (selector, start, distance, stagger = 0) => {
        timeline.from(overlay.querySelectorAll(selector), {
          y: distance, stagger, duration: 0.52, ease: 'back.out(1.3)',
        }, start);
      };
      rise('.plan', 15.26, 170, 0.19);
      rise('.assigned', 12.23, 28, 0.58);
      rise('#build-worker', 12.13, 40);
      rise('#step-Check', 11.36, -50);
      timeline.from(beat('#tour-yaml'), { x: 100, duration: 0.43, ease: 'power2.out' }, 9.95);
      rise('#benchmark', 21.59, 165);
      rise('#upgrade', 22.58, 165);
      rise('#accepted', 42.14, -40);
      rise('#new-model', 44.78, 38);
      timeline.from(overlay.querySelectorAll('.runtime'), {
        autoAlpha: 0, y: 20, stagger: 0.65, duration: 0.4, ease: 'power2.out',
      }, 2.24);
      timeline.from(overlay.querySelectorAll('.future'), {
        autoAlpha: 0, y: 14, stagger: 0.7, duration: 0.4, ease: 'power2.out',
      }, 48);

      const posed = new Set();
      const pose = (selector, origin, vars, start) => {
        const element = crew(selector);
        if (!element) return;
        if (!posed.has(element)) {
          gsap.set(element, { svgOrigin: origin });
          posed.add(element);
        }
        timeline.to(element, vars, start);
      };

      pose('#bean', '180 425', { rotation: -3, y: -3, duration: 0.36, yoyo: true, repeat: 3 }, 1.26);
      pose('#bean-wave', '221 359', { rotation: -12, duration: 0.24, yoyo: true, repeat: 5 }, 1.26);
      pose('#sketch', '382 412', { rotation: -5, y: -3, duration: 0.38, yoyo: true, repeat: 3 }, 5.85);
      pose('#blueprint', '383 381', { rotation: 8, duration: 0.45, yoyo: true, repeat: 3 }, 6.08);
      pose('#bolt', '593 428', { rotation: 5, y: -5, duration: 0.43, yoyo: true, repeat: 3 }, 6.2);
      pose('#wrench', '614 313', { rotation: -9, duration: 0.34, yoyo: true, repeat: 3 }, 6.24);
      pose('#lever', '664 414', { rotation: -28, duration: 0.33, yoyo: true, repeat: 1 }, 10.35);
      pose('#bolt', '593 428', { rotation: -8, y: -8, duration: 0.34, yoyo: true, repeat: 1 }, 10.35);
      pose('#scout', '811 426', { rotation: 8, y: -6, duration: 0.38, yoyo: true, repeat: 1 }, 21.05);
      pose('#lens', '771 383', { rotation: -12, x: -9, y: -6, duration: 0.45 }, 20.9);
      pose('#lens', '771 383', { rotation: 0, x: 0, y: 0, duration: 0.35 }, 25.7);
      pose('#scout', '811 426', { y: -11, duration: 0.34, yoyo: true, repeat: 1 }, 30.08);
      pose('#bean-wave', '221 359', { rotation: -13, duration: 0.25, yoyo: true, repeat: 7 }, 49.1);
      pose('#pop', '1046 426', { rotation: 8, y: -19, duration: 0.32, yoyo: true, repeat: 3 }, 47.82);
      pose('#bean', '180 425', { rotation: -5, y: -6, duration: 0.41, yoyo: true, repeat: 1 }, 52.77);
      pose('#ticket', '251 438', { x: 70, scale: 0.5, y: 6, duration: 2.05, ease: 'power1.inOut' }, 2.4);
      pose('#ticket', '251 438', { x: 229, duration: 1.85, ease: 'power1.inOut' }, 8.82);
      pose('#ticket', '251 438', { x: 502, duration: 3.2, ease: 'power1.inOut' }, 16.17);
      pose('#ticket', '251 438', { x: 753, duration: 2.8, ease: 'power1.inOut' }, 29.2);
      pose('#ticket', '251 438', { autoAlpha: 0, duration: 0.4 }, 32.15);
      pose('#ticket', '251 438', { x: 0, scale: 1, y: 0, duration: 0 }, 44.32);
      pose('#ticket', '251 438', { autoAlpha: 1, duration: 0.45 }, 44.6);

      // Carry the workpiece across the same stations that appear on the belt.
      const flow = beat('#flow-coffee');
      gsap.set(flow, { x: 152, y: 160, svgOrigin: '0 0' });
      show(flow, 5.64, 9.44);
      show(flow, 11.56, 14.56);
      [425, 698, 152, 334, 516, 698].forEach((x, i) => {
        const start = [6.13, 7.46, 10, 11.78, 12.66, 13.54][i];
        const duration = i < 2 ? 1.12 : .72;
        timeline.to(flow, { x, rotation: 180 * (i + 1), duration, ease: 'power1.inOut' }, start);
        timeline.to(flow, { y: 149, repeat: 1, yoyo: true, duration: duration / 2, ease: 'sine.out' }, start);
      });
      overlay.querySelectorAll('.trial-coffee').forEach((bean, row) => {
        const start = 26.17 + row * .09;
        gsap.set(bean, { x: 140, svgOrigin: '0 0' });
        show(bean, start, start + 2.62);
        for (let n = 0; n < 6; n++) {
          const x = 204 + 137 * Math.floor(n / 2) + 52 * (n % 2);
          timeline.to(bean, { x, rotation: 180 * (n + 1), duration: .41, ease: 'none' }, start + .16 + n * .41);
        }
      });

      timeline.to(scene.querySelectorAll('.gear'), {
        rotation: 360,
        transformOrigin: '50% 50%',
        duration: 4,
        repeat: 13,
        ease: 'none',
      }, 0.4);

      scene.querySelectorAll('.steam').forEach((puff, index) => {
        timeline.to(puff, {
          y: -24, x: 6, opacity: 0.24, duration: 2.4,
          yoyo: true, repeat: 23, ease: 'sine.inOut',
        }, index * 0.26 + 0.6);
      });
    }, stage);

    const seek = (seconds, beltTime = seconds) => {
      moveBeans(reducedMotion ? 0 : beltTime);
      timeline.totalTime(Math.max(0, Math.min(seconds, timeline.totalDuration())), false);
      moduleCamera.setAttribute('transform', `translate(${panel.x} ${panel.y}) scale(${panel.zoom})`);
      const viewWidth = 1200 / camera.zoom;
      const viewHeight = 680 / camera.zoom;
      factory.setAttribute('viewBox', [camera.x, camera.y, viewWidth, viewHeight].join(' '));
    };

    return {
      seek,
      destroy() {
        motion.revert();
        overlay.remove();
        factory.setAttribute('viewBox', originalViewBox);
      },
    };
  };
})();
