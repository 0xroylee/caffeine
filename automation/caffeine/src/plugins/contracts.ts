import type { DeliveryBackend } from "../lark/delivery-queue.ts";
import type { Receipt } from "../lark/github.ts";

export type PluginMessage = {
  id: string;
  root: string;
  user: string;
  text: string;
  timestamp: number;
  parent?: string;
  mention: boolean;
};
export type Ticket = {
  id: string;
  url: string;
  title: string;
  body: string;
  state: string;
  stateType?: string;
  labels: string[];
};
export interface TicketTracker {
  readonly kind: "github" | "linear";
  readonly project: string;
  find(marker: string): Promise<Ticket | null>;
  create(title: string, body: string): Promise<Ticket>;
  read(id: string): Promise<Ticket>;
  findGithubLink?(ticket: Ticket, url: string, marker: string): Promise<boolean>;
  linkGithub?(ticket: Ticket, url: string, marker: string): Promise<void>;
}
export interface ChatTransport {
  send(root: string, event: string, text: string): Promise<Receipt>;
}
export type PluginSettings = {
  requester: string;
  namespace: string;
  githubRepo: string;
  autoStartReady?: boolean;
  readyStates?: string[];
  readyLabels?: string[];
};
export type PluginBackend = DeliveryBackend;
