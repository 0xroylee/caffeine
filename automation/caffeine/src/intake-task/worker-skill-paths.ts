export function excludedSkillCompanion(path: string): boolean {
  return path.split("/").some((part) => {
    const name = part.toLowerCase();
    return name === ".git" || name.startsWith(".env");
  });
}

export function validSkillFilePath(path: string): boolean {
  return (
    !excludedSkillCompanion(path) &&
    path.split("/").every(
      (part) =>
        part !== "" &&
        part !== "." &&
        part !== ".." &&
        // eslint-disable-next-line no-control-regex
        !/[\u0000-\u001f\u007f\\]/u.test(part),
    )
  );
}
