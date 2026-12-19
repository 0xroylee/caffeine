export type { ChatTransport, Receipt, Ticket, TicketTracker } from "@caffeine/plugin-contract/integration-types";

export type DeliveryResult = {
  state: string;
  runId?: string | null;
  prUrl?: string | null;
  publicationPlugin?: string;
  publicationRepair?: true;
  retry?: true;
  reason?: string | null;
};
export type DeliveryBackend = {
  repo: string;
  advance: (job: {
    root: string;
    issueUrl: string;
    request: string;
    accepted: string;
    blueprint: "delivery";
    expectedRunId?: string;
    verifyOnly?: true;
  }) => DeliveryResult | Promise<DeliveryResult>;
};

export type PluginMessage = {
  id: string;
  root: string;
  user: string;
  text: string;
  timestamp: number;
  parent?: string;
  mention: boolean;
};
export type PluginSettings = {
  requester: string;
  namespace: string;
  githubRepo: string;
  autoStartReady?: boolean;
  readyStates?: string[];
  readyLabels?: string[];
};
export type PluginBackend = DeliveryBackend;
