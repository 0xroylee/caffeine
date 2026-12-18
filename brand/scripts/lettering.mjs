// Custom caps on a 100-unit baseline.
const letters = {
  C: [85, 'M83 6V39C63 22 35 27 35 50C35 73 64 78 83 61V94C42 114 1 91 1 50S42 -14 83 6Z'],
  F: [74, 'M3 0H72V27H35V42H67V68H35V100H3Z'],
  E: [75, 'M3 0H72V26H35V38H67V62H35V74H73V100H3Z'],
  A: [105, 'M0 100L36 0H70L105 100H70L66 85H38L34 100ZM44 62H60L52 33Z'],
  I: [39, 'M3 0H36V100H3Z'],
  N: [103, 'M3 100V0H29L68 45V0H100V100H75L35 55V100Z'],
  ' ': [34, ''],
};
const kern = { CA: -4, AF: -2 };

export function lettering(text, color) {
  let x = 0;
  const art = [...text].map((letter, i) => {
    const [width, d] = letters[letter];
    x += kern[text.slice(i - 1, i + 1)] ?? 0;
    const glyph = d ? `<path transform="translate(${x})" d="${d}"/>` : '';
    x += width + 3;
    return glyph;
  }).join('');
  return { box: [0, -3, x - 3, 106], art: `<g fill="${color}" fill-rule="evenodd">${art}</g>` };
}
