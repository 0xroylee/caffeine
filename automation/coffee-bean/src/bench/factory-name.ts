import { basename } from "node:path";

export function factoryName(repo: string): string {
  const name = basename(repo);
  return name.trim() ? name : "factory";
}
