import { COLOR, CONSTRUCTION, EXPRESSIONS, POSES, VIEWS, front, svg, BODY, CHAR } from './bean.mjs';

export function buildLegacy(out, png) {
  // ---------- mascot ----------
  for (const [name, v] of Object.entries(VIEWS)) {
    out(`mascot/turnaround/${name}.svg`, svg(v.render({}), { fuzz: true, title: `Bean, ${v.label.toLowerCase()} view` }));
  }
  for (const [name, e] of Object.entries(EXPRESSIONS)) {
    out(`mascot/expressions/${name}.svg`, svg(front({ expr: name }), { fuzz: true, title: `Bean looking ${name}: ${e.state}` }));
    out(`mascot/flat/${name}.svg`, svg(front({ expr: name, fuzz: false }), { fuzz: false, title: `Bean, flat, ${name}` }));
  }
  // Head-and-shoulders crops: the face stays readable at emoji and status-icon sizes.
  const HEAD = '86 34 340 340';
  const head = (inner, title, fuzz = true) => svg(inner, { fuzz, title, viewBox: HEAD, size: 340 });
  for (const [name, e] of Object.entries(EXPRESSIONS)) {
    out(`mascot/heads/${name}.svg`, head(front({ expr: name, fuzz: false }), `Bean ${name}: ${e.state}`, false));
  }
  for (const [name, p] of Object.entries(POSES)) {
    out(`mascot/flat/pose-${name}.svg`, svg(p.render({ fuzz: false }), { fuzz: false, title: `Bean, flat, ${p.label} pose` }));
    out(`mascot/poses/${name}.svg`, svg(p.render({}), { fuzz: true, title: `Bean, ${p.label} pose` }));
  }

  // Turnaround sheet with shared guide lines.
  {
    const cells = Object.values(VIEWS).map((v, i) => `<svg x="${i * 512}" y="0" width="512" height="512" viewBox="0 0 512 512">${v.render({})}</svg>`).join('');
    const guides = [CONSTRUCTION.bandTop, CONSTRUCTION.crown, CONSTRUCTION.eyeLine, CONSTRUCTION.base]
      .map((y) => `<line x1="0" x2="2048" y1="${y}" y2="${y}" stroke="${COLOR.blueprint}" stroke-width="1.5" stroke-dasharray="6 8" opacity="0.45"/>`).join('');
    out('mascot/turnaround.svg', svg(guides + cells, { fuzz: true, title: 'Bean turnaround: front, three-quarter, side, back', viewBox: '0 0 2048 512', size: 2048 }).replace('height="2048"', 'height="512"'));
  }

  // Construction sheet.
  {
    const c = CONSTRUCTION;
    const label = (x, y, t, anchor = 'start') => `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Bricolage Grotesque, ui-sans-serif, system-ui, sans-serif" font-size="15" fill="${COLOR.blueprint}">${t}</text>`;
    const half = c.width / 2;
    const g = `<g fill="none" stroke="${COLOR.blueprint}" stroke-width="1.5">
    <path d="${BODY}" stroke-dasharray="4 6" transform="${CHAR}" vector-effect="non-scaling-stroke"/>
    <line x1="${c.center}" x2="${c.center}" y1="30" y2="500" stroke-dasharray="2 6"/>
    ${[c.bandTop, c.crown, c.eyeLine, c.base].map((y) => `<line x1="30" x2="482" y1="${y}" y2="${y}" stroke-dasharray="6 8"/>`).join('')}
    <line x1="${c.center - c.eyeGap / 2}" x2="${c.center + c.eyeGap / 2}" y1="${c.eyeLine - 26}" y2="${c.eyeLine - 26}"/>
    <line x1="${c.center - half}" x2="${c.center + half}" y1="494" y2="494"/>
    <line x1="${c.center - c.headWidth / 2}" x2="${c.center + c.headWidth / 2}" y1="${c.crown + 14}" y2="${c.crown + 14}"/>
  </g>
  ${label(488, c.crown + 5, 'crown')}${label(488, c.eyeLine + 5, 'eyes')}${label(488, c.bandTop + 5, 'headband')}${label(488, c.base + 5, 'base')}
  ${label(256, c.crown + 30, `hood ${c.headWidth}`, 'middle')}${label(256, c.eyeLine - 32, `eye gap ${c.eyeGap}`, 'middle')}${label(256, 510, `body ${c.width} wide · ${c.height} tall · each ear cup is the logo`, 'middle')}`;
    const inner = `<g opacity="0.92">${front({ fx: false })}</g>${g}`;
    out('mascot/construction.svg', svg(inner, { fuzz: true, title: 'Bean construction guide', viewBox: '0 0 560 520', size: 560, bg: COLOR.foam }).replace('height="560"', 'height="520"'));
  }

  // ---------- don'ts ----------
  {
    const no = (x) => `<g transform="translate(${x + 452} 60)"><circle r="30" fill="${COLOR.tomato}"/><path d="M-11 -11L11 11M11 -11L-11 11" stroke="${COLOR.foam}" stroke-width="7" stroke-linecap="round"/></g>`;
    const cell = (i, inner) => `<svg x="${i * 512}" y="0" width="512" height="512" viewBox="0 0 512 512">${inner}</svg>${no(i * 512)}`;
    const purple = front().replaceAll('url(#fur-fill)', '#7B4FD6').replaceAll(COLOR.furLight, '#A58BEA').replaceAll(COLOR.furDeep, '#5632B0').replaceAll('url(#ear)', '#36C2F0');
    const busy = front({ props: `<rect x="196" y="132" width="52" height="32" rx="12" fill="${COLOR.espresso}"/><rect x="264" y="132" width="52" height="32" rx="12" fill="${COLOR.espresso}"/><path d="M248 146H264" stroke="${COLOR.espresso}" stroke-width="6"/><path d="M150 70Q256 -20 362 70L376 88H136Z" fill="${COLOR.leaf}"/>` });
    const inner = [
      cell(0, `<g transform="translate(256 256) scale(1.35 0.74) translate(-256 -256)">${front()}</g>`),
      cell(1, purple),
      cell(2, busy),
      cell(3, `<rect x="40" y="40" width="432" height="432" rx="40" fill="${COLOR.roast}"/>${front({ fuzz: false })}`),
    ].join('');
    out('mascot/donts.svg', svg(inner, { fuzz: true, title: 'Mascot misuse examples', viewBox: '0 0 2048 512', size: 2048 }).replace('height="2048"', 'height="512"'));
  }

  for (const name of Object.keys(EXPRESSIONS)) png(`mascot/heads/${name}.svg`, `emoji/bean-${name}.png`, 128);
  for (const name of Object.keys(POSES)) png(`mascot/flat/pose-${name}.svg`, `emoji/bean-${name}.png`, 128);
  png('mascot/turnaround/front.svg', 'png/bean-front-1024.png', 1024);
  png('mascot/turnaround.svg', 'png/bean-turnaround.png', 2048, 512);
  png('mascot/poses/hello.svg', 'png/bean-hello-1024.png', 1024);
}
