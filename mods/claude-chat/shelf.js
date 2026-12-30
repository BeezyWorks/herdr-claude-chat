// The shelf under the header: pull requests and Slack messages this chat is about.
import { exec } from "herdr";
import { ItemKind } from "./transcript.js";

const PR_URL = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/g;
const SLACK_URL = /https:\/\/[\w-]+\.slack\.com\/archives\/([A-Z0-9]+)\/p(\d+)(?:\?[^\s)>\]]*)?/g;
const MARKDOWN_LINK = /\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g;
const TICKET_IN_PARENS = /\(([A-Z][A-Z0-9]+-\d+)\)/;
const TICKET = /\b([A-Z][A-Z0-9]+-\d+)\b/;
const TICKET_IN_BRANCH = /^(?:[\w-]+\/)?([a-z][a-z0-9]*-\d+)(?:-|$)/i;
const CONVENTIONAL_PREFIX = /^\w+(\([^)]*\))?!?:\s*/;
const PR_FIELDS = "number,title,state,isDraft,reviewDecision,mergeable,mergeStateStatus,url,headRefName";

export const PrState = {
  Merged: "merged", Closed: "closed", Draft: "draft", Conflicts: "conflicts",
  Approved: "approved", ChangesRequested: "changes", InReview: "review",
};

export const PR_STATE_LABELS = {
  [PrState.Merged]: "Merged", [PrState.Closed]: "Closed", [PrState.Draft]: "Draft", [PrState.Conflicts]: "Conflicts",
  [PrState.Approved]: "Approved", [PrState.ChangesRequested]: "Changes requested", [PrState.InReview]: "In review",
};

// Links in what people wrote (not tool output, which lists PRs nobody is talking about), latest mention first.
export function collectLinks(items) {
  const prs = new Map();
  const slack = new Map();
  const texts = items.filter((i) => i.kind === ItemKind.User || i.kind === ItemKind.Bubble).map((i) => i.text ?? "");
  texts.forEach((text, order) => {
    const titles = new Map([...text.matchAll(MARKDOWN_LINK)].map((m) => [m[2], m[1]]));
    for (const m of text.matchAll(PR_URL)) {
      const url = `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}`;
      prs.delete(url);
      prs.set(url, { url, repo: `${m[1]}/${m[2]}`, number: Number(m[3]), order });
    }
    for (const m of text.matchAll(SLACK_URL)) {
      const url = m[0];
      slack.delete(url);
      slack.set(url, { url, channel: m[1], label: titles.get(url) ?? null, order });
    }
  });
  return { prs: [...prs.values()].reverse(), slack: [...slack.values()].reverse() };
}

const ticketOf = (pr) =>
  (pr.title.match(TICKET_IN_PARENS) ?? pr.title.match(TICKET) ?? pr.headRefName?.match(TICKET_IN_BRANCH))?.[1]?.toUpperCase() ?? null;

const shortTitle = (title, ticket) => title.replace(CONVENTIONAL_PREFIX, "").replace(ticket ? ` (${ticket})` : "", "").trim();

function stateOf(pr) {
  if (pr.state === "MERGED") return PrState.Merged;
  if (pr.state === "CLOSED") return PrState.Closed;
  if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") return PrState.Conflicts;
  if (pr.isDraft) return PrState.Draft;
  if (pr.reviewDecision === "APPROVED") return PrState.Approved;
  if (pr.reviewDecision === "CHANGES_REQUESTED") return PrState.ChangesRequested;
  return PrState.InReview;
}

function toPr(raw) {
  const ticket = ticketOf(raw);
  return { url: raw.url, number: raw.number, title: raw.title, shortTitle: shortTitle(raw.title, ticket), ticket, state: stateOf(raw) };
}

async function ghPrView(args, options) {
  const result = await exec("gh", ["pr", "view", ...args, "--json", PR_FIELDS], { timeout: 20000, ...options })
    .catch((error) => ({ code: 1, stderr: String(error) }));
  return result.code === 0 ? toPr(JSON.parse(result.stdout)) : null;
}

export const fetchPr = (url) => ghPrView([url]);

// The PR for the branch checked out where the session runs, if gh there knows one.
export const fetchBranchPr = (cwd, machine) => (cwd ? ghPrView([], { cwd, on: machine || null }) : Promise.resolve(null));

export const openUrl = (url) => exec("open", [url]).catch((error) => console.log(`claude-chat: couldn't open ${url}: ${error}`));
