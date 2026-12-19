import { filePublisher } from "./file-publication.ts";
import { githubPublisher, githubPublicationManifest } from "./github-publication.ts";
import type { Api, PublicationContent, PublicationState } from "./types.ts";

import type { selectPublisherId } from "./selection.ts";

export function publisher(id: ReturnType<typeof selectPublisherId>, state: PublicationState, content: PublicationContent, api?: Api) {
  return id === githubPublicationManifest.id ? githubPublisher(state, content, api) : filePublisher(state, content);
}
