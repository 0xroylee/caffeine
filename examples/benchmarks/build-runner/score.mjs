export const isTest = path => /(^|\/)(test|tests|__tests__)(\/|$)/.test(path) || /\.(test|spec)\.[^/]+$/.test(path);
export const hiddenPaths = paths => paths.filter(isTest);

const decode = s => s.replace(/&(?:quot|apos|lt|gt|amp|#\d+|#x[\da-f]+);/gi, entity => {
  const named = { '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' };
  return named[entity] ?? String.fromCodePoint(entity[2] === 'x' ? parseInt(entity.slice(3, -1), 16) : Number(entity.slice(2, -1)));
});
export function parseJunit(xml) {
  const cases = new Map();
  for (const match of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase\s*>)/g)) {
    const attrs = Object.fromEntries([...match[1].matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/g)].map(m => [m[1], decode(m[3])]));
    if (attrs.name === undefined) continue;
    const key = JSON.stringify([attrs.classname ?? '', attrs.name]);
    const passed = !/<(?:failure|error|skipped)\b/.test(match[2] ?? '');
    cases.set(key, (cases.get(key) ?? true) && passed);
  }
  return cases;
}
export function targetCounts(targets, passedNow) {
  return { targets: targets.length, targetsPassed: targets.filter(id => passedNow.get(id) === true).length };
}
export function outcome({ total, targets, passedNow, passedAtStart, builderStatus, outsideWrite, freshTokens, durationMs }) {
  const passed = total.filter(id => passedNow.get(id) === true);
  const progress = targetCounts(targets, passedNow);
  const defects = total.length - passed.length;
  const regressions = passedAtStart.filter(id => passedNow.get(id) !== true).length;
  let reason = outsideWrite ? 'builder changed watched state: config, case file, source refs, or trial folder outside copy and scratch' : ({ cap: 'token cap', timeout: 'deadline', failed: 'builder failed' })[builderStatus];
  if (!freshTokens) reason = reason ? reason + '; no usage reported' : 'no usage reported';
  const failed = Boolean(reason);
  return { score: failed ? 0 : 100 * progress.targetsPassed / progress.targets, defects, regressions,
    firstPass: !failed && defects === 0 && regressions === 0,
    freshTokens: Math.max(1, Math.floor(freshTokens || 0)), durationMs: Math.max(1, Math.ceil(durationMs || 0)), ...(reason ? { reason } : {}) };
}
