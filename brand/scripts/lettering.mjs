// Custom caps on a 100-unit baseline. The first O has a bean-shaped counter.
const letters = {
  C: [85, 'M83 6V39C63 22 35 27 35 50C35 73 64 78 83 61V94C42 114 1 91 1 50S42 -14 83 6Z'],
  O: [106, 'M1 50A52 52 0 1 0 105 50A52 52 0 1 0 1 50ZM35 50A18 21 0 1 0 71 50A18 21 0 1 0 35 50Z'],
  bean: [106, 'M1 50A52 52 0 1 0 105 50A52 52 0 1 0 1 50ZM34 66C18 48 50 15 70 32C52 35 53 56 34 66ZM37 69C58 65 58 44 73 35C89 56 55 86 37 69Z'],
  F: [74, 'M3 0H72V27H35V42H67V68H35V100H3Z'],
  E: [75, 'M3 0H72V26H35V38H67V62H35V74H73V100H3Z'],
  B: [90, 'M3 0H50Q84 0 84 26Q84 41 71 47Q89 52 89 71Q89 100 52 100H3ZM35 23V39H43C57 39 57 23 43 23ZM35 60V77H46C61 77 61 60 46 60Z'],
  A: [105, 'M0 100L36 0H70L105 100H70L66 85H38L34 100ZM44 62H60L52 33Z'],
  N: [103, 'M3 100V0H29L68 45V0H100V100H75L35 55V100Z'],
  T: [86, 'M1 0H85V29H59V100H27V29H1Z'],
  R: [96, 'M3 100V0H48C95 0 104 51 69 65L96 100H57L36 69V100ZM36 26V48H43C61 48 61 26 43 26Z'],
  Y: [101, 'M0 0H36L51 32L66 0H101L67 60V100H34V60Z'],
  ' ': [34, ''],
};
const kern = { FA: -12, AC: -3, TO: -6, RY: -11, EA: -1 };

export function lettering(text, color) {
  let x = 0;
  const art = [...text].map((letter, i) => {
    const [width, d] = letters[letter === 'O' && text[i - 1] === 'C' ? 'bean' : letter];
    x += kern[text.slice(i - 1, i + 1)] ?? 0;
    const glyph = d ? `<path transform="translate(${x})" d="${d}"/>` : '';
    x += width + 3;
    return glyph;
  }).join('');
  return { box: [0, -3, x - 3, 106], art: `<g fill="${color}" fill-rule="evenodd">${art}</g>` };
}
