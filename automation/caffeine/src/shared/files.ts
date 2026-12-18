import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { Data, Effect } from "effect";
import { randomUUID } from "node:crypto";
export class AlreadyExists extends Data.TaggedError("AlreadyExists")<{
  path: string;
  cause: unknown;
}> {}
export class Missing extends Data.TaggedError("Missing")<{ path: string; cause: unknown }> {}
export class Invalid extends Data.TaggedError("Invalid")<{ path: string; cause: unknown }> {}
export class FileError extends Data.TaggedError("FileError")<{ path: string; cause: unknown }> {}
const error = (path: string, cause: unknown) => {
  const code = (cause as NodeJS.ErrnoException).code;
  return code === "EEXIST"
    ? new AlreadyExists({ path, cause })
    : code === "ENOENT"
      ? new Missing({ path, cause })
      : code
        ? new FileError({ path, cause })
        : new Invalid({ path, cause });
};
const attempt = <A>(path: string, f: () => A) =>
  Effect.try({ try: f, catch: (cause) => error(path, cause) });
export const exclusiveCreate = (path: string, text: string) =>
  attempt(path, () => writeFileSync(path, text, { flag: "wx", mode: 0o600 }));
export const hardLinkPin = (source: string, path: string) =>
  attempt(path, () => linkSync(source, path));
export const claimPublicationSync = (path: string) =>
  attempt(path, () => closeSync(openSync(path, "wx", 0o600)));
export const createTextOnce = (path: string, text: string) =>
  attempt(path, () => {
    const temporary = path + "." + randomUUID();
    writeFileSync(temporary, text, { flag: "wx", mode: 0o600 });
    try {
      linkSync(temporary, path);
      return true;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
      return false;
    } finally {
      unlinkSync(temporary);
    }
  });
export const pinSync = (source: string, path: string, bytes: string) =>
  attempt(path, () => {
    try {
      linkSync(source, path);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
      const existing = openSync(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        if (!fstatSync(existing).isFile() || readFileSync(existing, "utf8") !== bytes) {
          throw new Error("A different run configuration is already pinned here.");
        }
      } finally {
        closeSync(existing);
      }
    }
  });
export const readJson = (path: string) =>
  attempt(path, () => JSON.parse(readFileSync(path, "utf8")) as unknown);
export const once = (path: string, text: string) =>
  attempt(path, () => {
    try {
      writeFileSync(path, text, { flag: "wx", mode: 0o600 });
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
      if (readFileSync(path, "utf8") !== text) throw new Error(`Pinned job data changed: ${path}`);
    }
  });
export const claim = (path: string) =>
  attempt(path, () => {
    try {
      writeFileSync(path, "claimed\n", { flag: "wx", mode: 0o600 });
      return true;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
    }
    try {
      if (Date.now() - statSync(path).mtimeMs > 120_000) unlinkSync(path);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    }
    return false;
  });
