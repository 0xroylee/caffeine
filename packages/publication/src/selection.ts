import { publicationBinding } from "@caffeine/core/host/settings";

export function pinnedPublisherId(setting: unknown) {
  const defaultId = "github-publication";
  const testId = "file-publication";
  let plugin: typeof defaultId | typeof testId = defaultId;
  if (setting !== undefined) {
    if (!setting || typeof setting !== "object" || Object.keys(setting).length !== 1 || !("plugin" in setting) ||
        (setting.plugin !== defaultId && setting.plugin !== testId))
      throw new Error("Invalid repository publication plugin.");
    plugin = setting.plugin;
  }
  return plugin;
}

export function selectPublisherId(repo: string, setting: unknown) {
  const plugin = pinnedPublisherId(setting);
  const needsBinding = plugin !== "github-publication";
  const binding = publicationBinding(repo);
  if ((needsBinding || binding !== undefined) && binding !== plugin)
    throw new Error(`Publication plugin ${plugin} does not match the host binding for ${repo}.`);
  return plugin;
}
