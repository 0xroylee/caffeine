// Keep existing host configurations usable without changing the process environment.
export function setting(name: string) {
  return process.env[`CAFFEINE_${name}`] ?? process.env[`COFFEE_${name}`];
}
