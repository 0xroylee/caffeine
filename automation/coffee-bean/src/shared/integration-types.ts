export type Receipt = {
  state: string;
  sentAt?: number | null;
  messageId?: string | null;
  [key: string]: unknown;
};

export interface ChatTransport {
  send(root: string, event: string, text: string): Promise<Receipt>;
}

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
