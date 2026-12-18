export function matchesGitHubRepo(remote: string, repo: string) {
  const origin = remote.replace(/\.git$/, "").toLowerCase();
  return [
    `https://github.com/${repo}`,
    `git@github.com:${repo}`,
    `ssh://git@github.com/${repo}`,
  ].some((url) => origin === url.toLowerCase());
}
