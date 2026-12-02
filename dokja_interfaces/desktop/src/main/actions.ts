import { rememberOffer } from "./offer_book.js";
import { passageLocator, originalReading } from "../shared/passages.js";
import { observerSnapshot } from "../shared/realtime.js";
import { speakInput, speech, transcribeInput, transcript, MAX_SPEAK_TEXT, MAX_UTTERANCE_BASE64, VOICE_SESSION } from "../shared/desktop_voice.js";
import { createHash } from "node:crypto";
import { runtimeTaskProfiles, runtimeTaskConfigure, runtimeTaskDiagnostics, runtimeModel, runtimeModels, runtimeChat, runtimeChatConfigure, runtimeProviderConfigure, runtimeProviderSaved, runtimeProviders, runtimeSet, runtimeSettings, runtimeSettingsSet, runtimeSnapshot, runtimeModule, runtimeLogs } from "./runtime_actions.js";
import type { ActionType } from "../shared/actions.js";
import { isRecord, text } from "../shared/records.js";
import { memoryListPayload, memoryGetPayload, memoryPage, memoryDetail, memoryResolvePayload, memoryResolution } from "./memory_experiences.js";
import { buildIngest } from "./ingest.js";
import { linkImage } from "./link_image.js";
import { INGEST_ID, INGEST_LIMITS } from "../shared/ingest.js";
import { POST_REFUSALS, type PostRefusal } from "../shared/posts.js";
import type { PostStore } from "./post_store.js";
import type {
  ArchivedChatReply,
  ReplyContext,
  ArchivedConversation,
  ArchivedTurn,
  AnswerFeedback,
  ConversationCapabilities,
  ConversationOperation,
  ArchivedTurnSource,
  ArchivedTurnState,
  ConversationList,
  KeptFact,
  KeptFacts,
  PersonProfile,
  PersonProfiles,
  ProfileGenerated,
  ProfileStability,
  ProfileText,
  ConversationRead,
  ConversationStarted,
  DeleteResult,
  DigestPage,
  PricePoint,
  PriceProduct,
  PriceRow,
  PriceSearch,
  PriceWatch,
  PriceWatches,
  PriceWatchOutcome,
  DigestStatus,
  IngestResult,
  InterfaceLink,
  LinkedGroup,
  JobState,
  JobSwitched,
  KnowledgeDocuments,
  KnowledgeClassification,
  ClassificationChoice,
  KnowledgeSearch,
  KnowledgeStatus,
  KnowledgeProposals,
  ProposalDecision,
  MemePage,
  MemeHashtagSuggestion,
  MemeHashtagTag,
  MemePoolRefresh,
  MemeStatus,
  MemoryScore,
  MemoryStatus,
  Off,
  ReindexResult,
  ServiceState,
  ServiceSwitched,
  StatusReply,
} from "../shared/replies.js";

export type ActionDefinition = {
  // The most the payload may weigh, in characters, before the builder sees it. Small unless the action
  // takes a file.
  maxPayloadChars?: number;
  // Some actions read or write depending on their validated payload.
  writes?(payload: Record<string, unknown>): boolean;
  // Builds the payload from what the screen asked for. The screen cannot add fields of its own:
  // anything it sends beyond these is dropped. Returns undefined when the request is not valid.
  payload(raw: Record<string, unknown>): Record<string, unknown> | undefined;
  // Reduces the orchestrator's reply to what the card reads.
  project(result: unknown): unknown;
  // Addresses of pictures and videos in the projected reply that the screen may later ask the shell to preview.
  media?(projected: unknown): string[];
  // Work the shell does on the validated payload just before it is sent (for example, keeping files
  // on this machine). Undefined means the request cannot go; "cancelled", that the owner said no.
  prepare?(wire: Record<string, unknown>): Promise<Record<string, unknown> | "cancelled" | undefined>;
  // Work the shell does on the projected reply before the screen sees it (for example, downloading).
  settle?(projected: unknown): Promise<unknown>;
  // Undoes what prepare did when the orchestrator definitely refused the request. Not called when the
  // outcome is unknown (a timeout), since the change may have happened.
  abandon?(wire: Record<string, unknown>): Promise<void>;
};

// The posts the owner opened in this run. The shell sets it when it starts; without it, post links
// cannot be read or saved.
let posts: Pick<PostStore, "hold" | "has" | "save" | "unsave" | "ingestPayload"> | undefined;

export function usePostStore(store: typeof posts): void {
  posts = store;
}

const POST_ID = /^post-[0-9a-f]{16}$/;

function postLink(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const url = webAddress(text(raw.url));
  return url ? { url } : undefined;
}

// The Digest domain already bounded and checked the post; this keeps only the fields the shell uses.
function postReply(body: Record<string, unknown>): Record<string, unknown> {
  if (body.status !== "ok" || !isRecord(body.post)) {
    const reason = text(body.refused);
    const refused: PostRefusal = (POST_REFUSALS as readonly string[]).includes(reason) ? (reason as PostRefusal) : "failed";
    return { status: "refused", refused };
  }
  const post = body.post;
  const documentId = text(post.document_id);
  const url = webAddress(text(post.url));
  if (!POST_ID.test(documentId) || !url) return { status: "refused", refused: "failed" };
  return {
    status: "ok",
    post: {
      documentId,
      url,
      author: shorten(text(post.author), 200),
      caption: text(post.caption).slice(0, 8000),
      published: text(post.published),
      media: records(post.media, (item) => ({
        kind: item.kind === "video" ? "video" : "image",
        url: webAddress(text(item.url)),
      })).filter((item) => item.url !== "").slice(0, 20),
    },
  };
}

// Saving a post: the screen names it by id; the owner picks a folder in the system's window, the
// files are copied there, then the Library gets what the shell held, with the names of the files.
function postIngest(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const documentId = text(raw.post);
  return POST_ID.test(documentId) && posts?.has(documentId) ? { post: documentId } : undefined;
}

async function savePost(wire: Record<string, unknown>): Promise<Record<string, unknown> | "cancelled" | undefined> {
  // A note, an address, a file or a reading goes as it was built.
  if (!("post" in wire)) return wire;
  const documentId = text(wire.post);
  if (!posts || !POST_ID.test(documentId)) return undefined;
  const saved = await posts.save(documentId);
  if (saved === "cancelled") return "cancelled";
  return saved === undefined ? undefined : posts.ingestPayload(documentId, saved);
}

const MAX_DETAIL_CHARS = 200;

// The orchestrator checks the name against the services and jobs it knows; this only keeps the
// wrong shape from reaching it. An interval is "default" (drop the override) or whole minutes or
// hours: the empty text must never get through, because the orchestrator reads it as "default".
// Five digits cover the longest interval it keeps (thirty days is 43200 minutes); it checks the range.
const SWITCH_NAME = /^[a-z][a-z_.]{0,39}$/;
const JOB_INTERVAL = /^(default|[0-9]{1,5}[mh])$/;
const MAX_JOBS = 20;
// The state an interface reports comes from a closed list of short names; anything else is dropped.
const INTERFACE_STATE = /^[a-z][a-z_]{0,31}$/;
// The only interface the desktop links. The name is fixed here and never taken from the screen.
const LINKABLE_INTERFACE = "whatsapp";
const MAX_QUERY_CHARS = 500;
// The most of one document's text a tab shows: about a hundred pages.
const MAX_DOCUMENT_CHARS = 200_000;

// The states the feeds service reports for a source; anything else is shown as unknown.
const SOURCE_STATES = new Set(["ok", "failed", "pending", "disabled", "invalid"]);
const MAX_SOURCES = 50;

// The actions the experience memory is scored by: the hashtag suggestion (also the TUI's) by
// default, and the answers the owner judged in Talk. Nothing else is asked for.
const SCORED_ACTIONS = new Set(["hashtag.suggest", "chat.answer"]);
const SCORED_ACTION = "hashtag.suggest";

function shorten(value: string, limit = MAX_DETAIL_CHARS): string {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const whole = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.min(Math.max(whole, min), max);
}

function records<T>(value: unknown, map: (item: Record<string, unknown>) => T): T[] {
  return Array.isArray(value) ? value.filter(isRecord).map(map) : [];
}

function words(value: unknown): string[] {
  return Array.isArray(value) ? value.map(text).filter((word) => word !== "") : [];
}

// A meme's tags come as one string; a list is joined the same way.
function tagsText(value: unknown): string {
  return Array.isArray(value) ? words(value).join(", ") : text(value);
}

// The orchestrator answers with the result of the one domain that handled the event. A verbose
// reply, or an event that several domains handled, nests it under the domain name instead.
function domainResult(result: unknown, domain: string): Record<string, unknown> | undefined {
  if (!isRecord(result)) return undefined;
  const inner = result.result;
  if (!isRecord(inner)) return undefined;
  if (result.domain === domain) return inner;
  const nested = inner[domain];
  return isRecord(nested) ? nested : undefined;
}

// Reads one domain's reply. A switched-off service comes back as { skipped, reason }; that is an
// answer, not a failure, so it is passed on as such.
function inDomain<T>(
  result: unknown,
  domain: string,
  shape: (body: Record<string, unknown>) => T,
): T | Off {
  const body = domainResult(result, domain);
  if (!body) throw new Error(`unexpected ${domain} reply`);
  if (body.skipped === true) return { off: true, reason: shorten(text(body.reason)) };
  return shape(body);
}

const noPayload = (): Record<string, unknown> => ({});

// The archive's identities: its own opaque ids, and the send id the desktop names each message by,
// kept the same when the same message is sent again so the archive answers it once.
const ARCHIVE_ID = /^[0-9a-f]{32}$/;
const SEND_ID = /^[A-Za-z0-9_-]{8,64}$/;
// The archive's bounds: what the owner writes and what Ningo answers.
const MAX_TURN_CONTENT_CHARS = 12000;
const MAX_TURN_REPLY_CHARS = 24000;
const MAX_TITLE_CHARS = 120;
const MAX_TURNS_READ = 100;
const MAX_TURN_SOURCES = 8;
const TURN_STATES = new Set<ArchivedTurnState>(["pending", "completed", "failed", "interrupted"]);

// A message to Ningo is one of two things in an archived conversation: a new message with its send id,
// or the explicit retry of a turn that got no reply, which carries no text because the archive keeps it.
function chatPayload(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const conversationId = text(raw.conversation_id);
  if (!ARCHIVE_ID.test(conversationId)) return undefined;
  const retryTurnId = text(raw.retry_turn_id);
  if (retryTurnId) return ARCHIVE_ID.test(retryTurnId) ? { conversation_id: conversationId, retry_turn_id: retryTurnId } : undefined;
  const content = text(raw.content);
  const sendId = text(raw.send_id);
  if (!content || content.length > MAX_TURN_CONTENT_CHARS || !SEND_ID.test(sendId)) return undefined;
  return { content, conversation_id: conversationId, send_id: sendId, ...(raw.spoken === true ? { spoken: true } : {}) };
}

function count0(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

function turnSources(value: unknown): ArchivedTurnSource[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_TURN_SOURCES).filter(isRecord).map((source) => ({
    number: count0(source.number), id: shorten(text(source.source_id), 200), title: shorten(text(source.title), 300),
    reference: shorten(text(source.reference), 2048), excerpt: Array.from(text(source.excerpt)).slice(0, 6000).join(""),
    ...(passageLocator(source.locator) ? { locator: passageLocator(source.locator) } : {}),
  })).filter((source) => source.number > 0 && source.id !== "");
}

const TURN_ORIGINS = new Set(["desktop", "cli", "tui", "whatsapp"]);
function turnOrigin(value: unknown): ArchivedTurn["origin"] {
  const named = text(value);
  return TURN_ORIGINS.has(named) ? (named as ArchivedTurn["origin"]) : "";
}

function archivedTurn(value: unknown): ArchivedTurn | undefined {
  if (!isRecord(value) || !ARCHIVE_ID.test(text(value.id))) return undefined;
  const named = text(value.state) as ArchivedTurnState;
  const state: ArchivedTurnState = TURN_STATES.has(named) ? named : "unknown";
  const sources = turnSources(value.sources);
  return {
    id: text(value.id), seq: count0(value.seq), sendId: shorten(text(value.send_id), 64), origin: turnOrigin(value.origin),
    content: shorten(text(value.content), MAX_TURN_CONTENT_CHARS), reply: shorten(text(value.reply), MAX_TURN_REPLY_CHARS),
    ...(text(value.study_card_title) ? { studyCardTitle: shorten(text(value.study_card_title), 160) } : {}),
    state, reason: shorten(text(value.reason)), attempts: count0(value.attempts),
    provider: shorten(text(value.provider), 64), model: shorten(text(value.model), 128),
    ...(sources.length > 0 ? { sources } : {}),
  };
}

function archivedConversation(value: unknown): ArchivedConversation {
  const body = isRecord(value) ? value : {};
  const id = text(body.id);
  if (!ARCHIVE_ID.test(id)) throw new Error("unexpected conversation reply");
  return {
    id, kind: body.kind === "reading" ? "reading" : "general", readingId: shorten(text(body.reading_id), 512),
    title: shorten(text(body.title), MAX_TITLE_CHARS), updatedAt: text(body.updated_at),
    revision: count0(body.revision), turns: count0(body.turns),
  };
}

// What the turn read: the orchestrator's own words ("recalled", "skipped:short_follow_up"), kept to
// the ones it uses so nothing else reaches the screen.
const MACRO_STATUS = /^(recalled|nothing_found|unavailable|skipped(?::([a-z_]{1,40}))?)$/;

function replyContext(raw: unknown): ReplyContext | undefined {
  if (!isRecord(raw)) return undefined;
  const found = MACRO_STATUS.exec(text(raw.macro));
  if (!found) return undefined;
  const macro = found[1]!.startsWith("skipped") ? "skipped" : (found[1] as ReplyContext["macro"]);
  return { liveMessages: clampInt(raw.live_messages, 0, 100_000, 0), macro, reason: found[2] ?? "" };
}

function chatReply(result: unknown): ArchivedChatReply | Off {
  return inDomain(result, "chat", (body) => {
    const turn = archivedTurn(body.turn);
    if (!turn) throw new Error("unexpected chat reply");
    const context = replyContext(body.context);
    return { reply: shorten(text(body.reply), MAX_TURN_REPLY_CHARS), replayed: body.replayed === true, turn, ...(context ? { context } : {}) };
  });
}

// A new conversation: general, or about one reading, which it keeps for good, with an optional title.
function conversationStartPayload(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const readingId = text(raw.reading_id);
  const title = text(raw.title).replace(/\s+/g, " ");
  if (readingId.length > 512 || title.length > MAX_TITLE_CHARS) return undefined;
  return { ...(readingId ? { reading_id: readingId } : {}), ...(title ? { title } : {}) };
}

// A page of conversations, the most recently changed first; the cursor is the archive's own.
const LIST_CURSOR = /^[0-9]{1,20}\.[0-9a-f]{32}$/;
const MAX_CONVERSATIONS_LISTED = 50;

function conversationListPayload(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const cursor = text(raw.cursor);
  const limit = raw.limit === undefined ? MAX_CONVERSATIONS_LISTED : raw.limit;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MAX_CONVERSATIONS_LISTED) return undefined;
  if (cursor && !LIST_CURSOR.test(cursor)) return undefined;
  return { ...(cursor ? { cursor } : {}), limit };
}

function conversationList(body: Record<string, unknown>): ConversationList {
  const items = Array.isArray(body.conversations) ? body.conversations.slice(0, MAX_CONVERSATIONS_LISTED) : [];
  const next = text(body.next);
  return { conversations: items.map(archivedConversation), next: LIST_CURSOR.test(next) ? next : "" };
}

function conversationReadPayload(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const id = text(raw.conversation_id);
  if (!ARCHIVE_ID.test(id)) return undefined;
  // Earlier turns are read a page at a time, from before the first one on screen.
  const before = raw.before_seq;
  if (before === undefined) return { conversation_id: id, limit: MAX_TURNS_READ };
  const valid = typeof before === "number" && Number.isInteger(before) && before >= 1 && before <= 1e15;
  return valid ? { conversation_id: id, limit: MAX_TURNS_READ, before_seq: before } : undefined;
}

// A rename or a delete names the version of the conversation it saw, so a change made meanwhile
// elsewhere is refused by the archive instead of being overwritten or deleted unseen.
function revisionOf(raw: Record<string, unknown>): number | undefined {
  const revision = raw.revision;
  return typeof revision === "number" && Number.isInteger(revision) && revision >= 1 && revision <= 1e15 ? revision : undefined;
}

function conversationRenamePayload(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const id = text(raw.conversation_id);
  const revision = revisionOf(raw);
  const title = text(raw.title).replace(/\s+/g, " ");
  if (!ARCHIVE_ID.test(id) || revision === undefined || title.length > MAX_TITLE_CHARS) return undefined;
  return { conversation_id: id, revision, title };
}

// A send is stopped by the conversation and send id the screen knows it by, even before it has a turn.
// The report's own version: an operation may be added to a view, a changed meaning needs a new one.
const CONVERSATION_CAPABILITIES_VIEW = 1;
const CONVERSATION_OPERATIONS: readonly ConversationOperation[] = ["send", "retry", "stop", "steer", "feedback"];

// Only the operations and answers the desktop knows pass; anything else is left out, so it stays unknown.
function conversationCapabilities(body: Record<string, unknown>): ConversationCapabilities {
  if (body.view !== CONVERSATION_CAPABILITIES_VIEW || !isRecord(body.operations)) throw new Error("unexpected capability report");
  const reported = body.operations;
  const operations: ConversationCapabilities["operations"] = {};
  for (const operation of CONVERSATION_OPERATIONS) {
    const state = reported[operation];
    if (state === "supported" || state === "unsupported") operations[operation] = state;
  }
  return { operations };
}

function conversationStopPayload(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const id = text(raw.conversation_id);
  const sendId = text(raw.send_id);
  return ARCHIVE_ID.test(id) && SEND_ID.test(sendId) ? { conversation_id: id, send_id: sendId } : undefined;
}

// A verdict names the answer by the conversation, its turn and that turn's number; the orchestrator
// reads the turn back, so these only point at it.
function conversationFeedbackPayload(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const id = text(raw.conversation_id);
  const turnId = text(raw.turn_id);
  const seq = raw.seq;
  const verdict = raw.verdict;
  if (!ARCHIVE_ID.test(id) || !ARCHIVE_ID.test(turnId) || !Number.isSafeInteger(seq) || Number(seq) < 1 || Number(seq) > 1e9) return undefined;
  return verdict === "useful" || verdict === "wrong" ? { conversation_id: id, turn_id: turnId, seq, verdict } : undefined;
}

function answerFeedback(body: Record<string, unknown>): AnswerFeedback {
  if (typeof body.found !== "boolean" || typeof body.resolved !== "boolean" || (body.resolved && !body.found)) throw new Error("invalid answer feedback reply");
  const verdict = body.verdict === "useful" || body.verdict === "wrong" ? body.verdict : undefined;
  return { found: body.found, resolved: body.resolved, ...(verdict ? { verdict } : {}) };
}

function conversationDeletePayload(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const id = text(raw.conversation_id);
  const revision = revisionOf(raw);
  return ARCHIVE_ID.test(id) && revision !== undefined ? { conversation_id: id, revision } : undefined;
}

const MAX_FACTS_READ = 1000;

function keptFact(raw: unknown): KeptFact | undefined {
  if (!isRecord(raw) || !ARCHIVE_ID.test(text(raw.id))) return undefined;
  return {
    id: text(raw.id), owner: raw.owner === true, person: shorten(text(raw.person)), content: text(raw.content).slice(0, 1000),
    place: shorten(text(raw.place)), createdAt: shorten(text(raw.created_at)),
  };
}

function keptFacts(body: Record<string, unknown>): KeptFacts {
  const items = Array.isArray(body.facts) ? body.facts.slice(0, MAX_FACTS_READ) : [];
  return { facts: items.map(keptFact).filter((fact): fact is KeptFact => fact !== undefined) };
}

const MAX_PROFILES_READ = 50;
const MAX_PROFILE_ITEMS = 6;
// "owner", or a person the owner listed, by the name in the private configuration.
const PROFILE_PERSON = /^(owner|person:[^\p{Cc}]{1,128})$/u;

function profileStability(raw: unknown): ProfileStability | undefined {
  if (!isRecord(raw)) return undefined;
  const share = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0);
  const samples = clampInt(raw.samples, 0, 10, 0);
  return samples >= 2 ? { samples, tone: share(raw.tone), summary: share(raw.summary), topics: share(raw.topics), patterns: share(raw.patterns) } : undefined;
}

function profileText(raw: unknown): ProfileText | undefined {
  if (!isRecord(raw) || text(raw.summary) === "") return undefined;
  const list = (value: unknown) => words(value).slice(0, MAX_PROFILE_ITEMS).map((item) => shorten(item, 240));
  const stability = profileStability(raw.stability);
  return {
    ...(stability ? { stability } : {}),
    summary: text(raw.summary).slice(0, 900), tone: shorten(text(raw.tone), 240), topics: list(raw.topics), patterns: list(raw.patterns),
    exchanges: count(raw.exchanges), generatedAt: shorten(text(raw.generated_at)), provider: shorten(text(raw.provider), 80), model: shorten(text(raw.model), 120),
  };
}

function personProfile(raw: unknown): PersonProfile | undefined {
  if (!isRecord(raw) || !PROFILE_PERSON.test(text(raw.person))) return undefined;
  const profile = profileText(raw.profile);
  return {
    person: text(raw.person), name: shorten(text(raw.name), 128), realName: shorten(text(raw.real_name), 128), owner: raw.owner === true,
    turns: count(raw.turns), voiceTurns: count(raw.voice_turns), answered: count(raw.answered), medianReply: count(raw.median_reply),
    ...(profile ? { profile } : {}),
  };
}

function personProfiles(body: Record<string, unknown>): PersonProfiles {
  const items = Array.isArray(body.profiles) ? body.profiles.slice(0, MAX_PROFILES_READ) : [];
  return {
    profiles: items.map(personProfile).filter((item): item is PersonProfile => item !== undefined),
    minExchanges: clampInt(body.min_exchanges, 1, 1000, 3), inference: body.inference === true,
  };
}

function profileGenerated(body: Record<string, unknown>): ProfileGenerated {
  const profile = personProfile(body.profile);
  if (!profile) throw new Error("unexpected profile reply");
  return { profile };
}

function profileGeneratePayload(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const person = text(raw.person);
  return PROFILE_PERSON.test(person) ? { person } : undefined;
}

function factDeletePayload(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const id = text(raw.fact_id);
  return ARCHIVE_ID.test(id) ? { fact_id: id } : undefined;
}

function conversationRead(body: Record<string, unknown>): ConversationRead {
  const turns = Array.isArray(body.turns) ? body.turns.slice(0, MAX_TURNS_READ).map(archivedTurn).filter((turn): turn is ArchivedTurn => turn !== undefined) : [];
  return { conversation: archivedConversation(body.conversation), turns };
}

// The three link actions share one payload (the interface, fixed) and one projection (the state and
// the picture of the code), so a screen cannot ask the orchestrator for anything else.
const linkPayload = (raw: Record<string, unknown>): Record<string, unknown> | undefined =>
  raw.interface === LINKABLE_INTERFACE ? { interface: LINKABLE_INTERFACE } : undefined;

function linkProjection(result: unknown): InterfaceLink | Off {
  return inDomain(result, "system", (body): InterfaceLink => {
    const state = text(body.state);
    const image = linkImage(body.matrix);
    return { state: INTERFACE_STATE.test(state) ? state : "unknown", ...(image ? { image } : {}) };
  });
}

// Only well-formed group ids, with bounded names and count, reach the screen.
const GROUP_ID = /^[0-9-]{1,64}@g\.us$/;
function linkedGroups(result: unknown): { groups: LinkedGroup[] } | Off {
  return inDomain(result, "system", (body) => {
    const groups = Array.isArray(body.groups) ? body.groups : [];
    return { groups: groups.filter(isRecord).map((group) => ({ id: text(group.id), name: shorten(text(group.name), 100), members: count(group.members) }))
      .filter((group) => GROUP_ID.test(group.id)).slice(0, 256) };
  });
}

function systemStatus(body: Record<string, unknown>): StatusReply {
  const services: Record<string, ServiceState> = {};
  if (isRecord(body.services)) {
    for (const [name, entry] of Object.entries(body.services)) {
      if (!isRecord(entry)) continue;
      services[name] = {
        status: text(entry.status),
        detail: shorten(text(entry.error) || text(entry.detail)),
        ...(typeof entry.enabled === "boolean" ? { enabled: entry.enabled } : {}),
        ...(entry.kind === "interface" ? { kind: "interface" as const } : {}),
        ...(entry.kind === "interface" && typeof entry.configured === "boolean" ? { configured:entry.configured } : {}),
        ...(entry.kind === "interface" && INTERFACE_STATE.test(text(entry.state)) ? { state: text(entry.state) } : {}),
      };
    }
  }
  const jobs = Array.isArray(body.jobs) ? records(body.jobs, jobState).slice(0, MAX_JOBS) : undefined;
  return { status: text(body.status) || "ok", services, ...(jobs ? { jobs } : {}) };
}

function jobState(job: Record<string, unknown>): JobState {
  return {
    name: shorten(text(job.name), 40),
    enabled: job.enabled === true,
    interval: shorten(text(job.interval), 30),
    intervalOverride: job.interval_override === true,
    nextAt: shorten(text(job.next_at), 40),
    lastAt: shorten(text(job.last_at), 40),
    lastOutcome: shorten(text(job.last_outcome), 30),
    lastError: shorten(text(job.last_error)),
    lastReason: SKIP_REASONS.has(text(job.last_reason)) ? (text(job.last_reason) as JobState["lastReason"]) : "",
  };
}

const SKIP_REASONS = new Set(["scheduler_off", "job_off", "service_off"]);

function memoryStatus(body: Record<string, unknown>): MemoryStatus {
  return {
    experiences: count(body.experiences),
    pending: count(body.pending),
    resolved: count(body.resolved),
    expired: count(body.expired),
    embedded: count(body.embedded),
    needsReindex: count(body.needs_reindex),
    embedModel: text(body.embed_model),
    embeddings: body.embeddings === true,
    embedderReachable: body.embedder_reachable === true,
  };
}

function memoryScore(body: Record<string, unknown>): MemoryScore {
  return {
    scored: count(body.scored),
    unscored: count(body.unscored),
    minScored: count(body.min_scored),
    brierPrediction: count(body.brier_prediction),
    brierBaseline: count(body.brier_baseline),
    skill: count(body.skill),
    beatsBaseline: body.beats_baseline === true,
    enoughData: body.enough_data === true,
  };
}

function knowledgeStatus(body: Record<string, unknown>): KnowledgeStatus {
  return {
    documents: count(body.documents),
    chunks: count(body.chunks),
    embedded: count(body.embedded),
    pendingEmbeddings: count(body.pending_embeddings),
    embedModel: text(body.embed_model),
    embedderReachable: typeof body.embedder_reachable === "boolean" ? body.embedder_reachable : null,
  };
}

function knowledgeSearch(body: Record<string, unknown>): KnowledgeSearch {
  return {
    query: shorten(text(body.query), MAX_QUERY_CHARS),
    hits: records(body.hits, (hit) => ({
      rank: count(hit.rank),
      title: shorten(text(hit.title), 160),
      heading: shorten(text(hit.heading), 160),
      kind: text(hit.kind),
      sourceRef: shorten(text(hit.source_ref), 120),
      // The document the passage came from, so the hit can open it; empty when it is no id.
      sourceId: INGEST_ID.test(text(hit.source_id)) ? text(hit.source_id) : "",
      tags: words(hit.tags).slice(0, 8),
      text: shorten(text(hit.text), 400),
      score: typeof hit.score === "number" && Number.isFinite(hit.score) ? hit.score : null,
      relevant: hit.relevant === true,
    })),
    relevantCount: count(body.relevant_count),
    threshold: count(body.threshold),
    degraded: body.degraded === true,
    reason: shorten(text(body.reason)),
  };
}

function memeStatus(body: Record<string, unknown>): MemeStatus {
  return {
    status: text(body.status) || "ok",
    unsent: count(body.unsent_count),
    sent: count(body.sent_count),
  };
}

function memePage(body: Record<string, unknown>): MemePage {
  return {
    total: count(body.total),
    offset: count(body.offset),
    memes: records(body.memes, (meme) => ({
      url: text(meme.url),
      title: shorten(text(meme.title), 160),
      tags: shorten(tagsText(meme.tags), 120),
      source: shorten(text(meme.source), 60),
      createdAt: text(meme.date_created),
      sentAt: text(meme.date_sent),
    })),
  };
}

function digestStatus(body: Record<string, unknown>): DigestStatus {
  return {
    ...(Array.isArray(body.providers) ? {providers: records(body.providers, (plugin) => ({
      id: shorten(text(plugin.id),64), name: shorten(text(plugin.name) || text(plugin.id),80),
      state: SOURCE_STATES.has(text(plugin.state)) ? text(plugin.state) : "unknown",
      running: plugin.running === true, items: 0, skipped: 0,
      lastOk: text(plugin.last_ok), error: shorten(text(plugin.last_error)),
    })).slice(0,MAX_SOURCES)} : {}),
    configured: body.configured === true,
    directoryError: shorten(text(body.directory_error)),
    ok: count(body.ok),
    failed: count(body.failed),
    pending: count(body.pending),
    disabled: count(body.disabled),
    invalid: count(body.invalid),
    items: count(body.items),
    sources: records(body.plugins, (plugin) => {
      const state = text(plugin.state);
      return {
        id: shorten(text(plugin.id), 64),
        name: shorten(text(plugin.name) || text(plugin.id), 80),
        state: SOURCE_STATES.has(state) ? state : "unknown",
        running: plugin.running === true,
        items: count(plugin.items),
        skipped: count(plugin.skipped),
        lastOk: text(plugin.last_ok),
        error: shorten(text(plugin.last_error)),
      };
    }).slice(0, MAX_SOURCES),
  };
}

// A web address the Library can read, or nothing: only http and https, and not absurdly long.
function webAddress(raw: string): string {
  if (raw.length > 2000) return "";
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname && !parsed.username && !parsed.password ? raw : "";
  } catch {
    return "";
  }
}

// The shell keeps source text and addresses by reading id; the screen only names an item.
const READINGS = new Map<string, Record<string, unknown>>();
const MAX_READINGS = 500;

function rememberReading(item: Record<string, unknown>): void {
  const id = shorten(text(item.id), 120);
  if (id === "") return;
  READINGS.delete(id);
  const address = webAddress(text(item.url));
  const body = typeof item.body === "string" ? item.body.trim() : "";
  const payload = body
    ? buildIngest({
      mode: "note", title: shorten(text(item.title), 300), body,
      kind: "article", reference: address,
    })
    : address ? buildIngest({ mode: "address", address }) : undefined;
  if (payload) {
    // Identity follows the source and reading, so refreshing its text updates the same document.
    if (body && payload.body) {
      payload.source_id = `reading:${createHash("sha256").update(JSON.stringify([text(item.plugin), id])).digest("hex")}`;
    }
    READINGS.set(id, payload);
  }
  while (READINGS.size > MAX_READINGS) {
    const oldest = READINGS.keys().next().value;
    if (oldest === undefined) break;
    READINGS.delete(oldest);
  }
}

function readingIngest(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const payload = READINGS.get(text(raw.reading));
  return payload ? { ...payload } : undefined;
}

// The questions a source suggests for its item: at most three short lines, or nothing.
function readingPrompts(value: unknown): { prompts?: string[] } {
  if (!Array.isArray(value)) return {};
  const prompts = value.map((each) => shorten(text(each), 120)).filter((each) => each !== "").slice(0, 3);
  return prompts.length > 0 ? { prompts } : {};
}

const MAX_PRICE_SEARCH_CHARS = 100;
const MAX_PRICE_PRODUCTS = 10;
const MAX_PRICE_ROWS = 12;
const MAX_PRICE_POINTS = 400;
const PRICE_CODE = /^[a-z_]{1,40}$/;
const PRICE_DAY = /^\d{4}-\d{2}-\d{2}$/;

// The Price domain's search, reduced to what the screen draws: codes it translates, whole cents,
// days, and nothing that is not one of those.
function priceSearch(body: Record<string, unknown>): PriceSearch {
  const cents = (value: unknown) => clampInt(value, 0, 1_000_000_000, 0);
  const day = (value: unknown) => (PRICE_DAY.test(text(value)) ? text(value) : "");
  const code = (value: unknown) => (PRICE_CODE.test(text(value)) ? text(value) : "");
  const products = records(body.products, (product): PriceProduct => ({
    key: shorten(text(product.product), 80),
    title: shorten(text(product.title) || text(product.product), 300),
    rows: records(product.assessments, (row): PriceRow => ({
      merchant: shorten(text(row.merchant), 80),
      series: row.series === "market_min" ? "market_min" : "merchant",
      kind: row.price_kind === "pix" || row.price_kind === "card" ? row.price_kind : "unknown",
      verdict: code(row.verdict),
      signals: words(row.signals).filter((signal) => PRICE_CODE.test(signal)).slice(0, 5),
      latestOn: day(row.latest_on),
      latestCents: cents(row.latest_cents),
      median30Cents: cents(row.median_30_cents),
      lowestCents: cents(row.lowest_cents),
      // the page stays in the shell; the screen gets a token it can ask to open
      offer: rememberOffer(text(row.url)),
    })).filter((row) => row.merchant !== "" && row.latestCents > 0).slice(0, MAX_PRICE_ROWS),
    market: records(product.market, (point): PricePoint => ({ on: day(point.on), cents: cents(point.cents) }))
      .filter((point) => point.on !== "" && point.cents > 0).slice(-MAX_PRICE_POINTS),
  })).filter((product) => product.key !== "").slice(0, MAX_PRICE_PRODUCTS);
  const merchants = words(body.merchants).filter((merchant) => PRICE_KEY.test(merchant)).slice(0, MAX_PRICE_MERCHANTS);
  const watch = isRecord(body.watch) && WATCH_STATUSES.has(text(body.watch.status))
    ? { watch: { ...priceWatch(body.watch), status: text(body.watch.status) as PriceWatchOutcome["status"] } } : {};
  return { products, matched: Math.max(clampInt(body.matched, 0, 100_000, 0), products.length), merchants, ...watch };
}

const PRICE_KEY = /^[a-z0-9][a-z0-9._:-]{0,79}$/;
const MAX_PRICE_MERCHANTS = 100;
const MAX_WATCH_CHARS = MAX_PRICE_SEARCH_CHARS;
const WATCH_STATUSES = new Set(["added", "watched", "full", "not_owner"]);

function priceWatch(body: Record<string, unknown>): PriceWatch {
  return { category: shorten(text(body.category), MAX_WATCH_CHARS), brand: shorten(text(body.brand), MAX_WATCH_CHARS) };
}

function priceWatches(body: Record<string, unknown>): PriceWatches {
  return {
    watches: records(body.watches, priceWatch).filter((watch) => watch.category !== "").slice(0, 100),
    limit: clampInt(body.limit, 0, 1000, 0),
  };
}

function digestPage(body: Record<string, unknown>): DigestPage {
  return {
    items: records(body.items, (item) => {
      rememberReading(item);
      return {
      id: shorten(text(item.id), 120),
      title: shorten(text(item.title), 300),
      summary: shorten(text(item.summary), 600),
      source: shorten(text(item.source), 80),
      published: text(item.published),
      ...(typeof item.body === "string" && item.body.trim() ? { previewText: item.body.trim().slice(0, 100_000) } : {}),
      ...(webAddress(text(item.media_url)) ? { mediaUrl: webAddress(text(item.media_url)) } : {}),
      ...(text(item.kind) === "media" ? { kind: "media" as const } : {}),
      ...readingPrompts(item.prompts),
      };
    }),
    total: count(body.total),
    offset: count(body.offset),
    more: count(body.more),
    updated: text(body.updated),
  };
}

// The knowledge service answers one document with its own fields and many (a feed file) with a
// summary and the list. Either way the screen gets the same counts.
function ingestResult(body: Record<string, unknown>): IngestResult {
  const documents = records(body.documents, (document) => ({
    created: document.created === true,
    changed: document.changed === true,
  }));
  const many = Array.isArray(body.documents);
  const list = many ? documents : [{ created: body.created === true, changed: body.changed === true }];
  return {
    count: list.length,
    created: list.filter((document) => document.created).length,
    updated: list.filter((document) => document.changed && !document.created).length,
    unchanged: list.filter((document) => !document.changed).length,
    chunks: count(body.chunks),
    degraded: body.degraded === true,
    reason: shorten(text(body.reason)),
    ...(count(body.pending_embeddings) > 0 ? { pendingEmbeddings: count(body.pending_embeddings) } : {}),
  };
}

// The text the service rebuilt from a document's passages, when it was asked for, cut at a size the
// screen can show; `truncated` says it was cut.
function documentText(value: unknown): { text?: string; truncated?: boolean } {
  if (typeof value !== "string") return {};
  return value.length > MAX_DOCUMENT_CHARS
    ? { text: value.slice(0, MAX_DOCUMENT_CHARS), truncated: true }
    : { text: value, truncated: false };
}

function knowledgeDocuments(body: Record<string, unknown>): KnowledgeDocuments {
  return {
    documents: records(body.documents, (document) => ({
      id: text(document.source_id).length<=240 ? text(document.source_id) : "",
      title: shorten(text(document.title), 300),
      kind: shorten(text(document.kind), 32),
      reference: shorten(text(document.source_ref), 300),
      tags: words(document.tags).slice(0, 20).map((tag) => shorten(tag, 40)),
      chunks: count(document.chunks),
      embedded: count(document.embedded),
      updatedAt: text(document.updated_at),
      ...documentText(document.text),
      ...(document.reading ? { reading: originalReading(document.reading) } : {}),
    })),
    total: count(body.total),
    offset: count(body.offset),
  };
}

// Keep the taxonomy in the domain. The shell bounds labels without choosing them.
function classificationPayload(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const source = text(raw.source_id);
  if (!INGEST_ID.test(source)) return undefined;
  if (!("answers" in raw)) return "revision" in raw ? undefined : { source_id: source };
  if (!isRecord(raw.answers) || !/^[a-f0-9]{64}$/.test(text(raw.revision))) return undefined;
  const answers: Record<string, string> = {};
  for (const [field, value] of Object.entries(raw.answers)) {
    if (!["form", "content_kind"].includes(field) || typeof value !== "string" || !/^[a-z_]{1,40}$/.test(value)) return undefined;
    answers[field] = value;
  }
  return Object.keys(answers).length ? { source_id: source, answers, revision: raw.revision } : undefined;
}

function classificationResult(body: Record<string, unknown>): KnowledgeClassification {
  if (!INGEST_ID.test(text(body.source_id)) || !/^[a-f0-9]{64}$/.test(text(body.revision)) || !isRecord(body.classification)) {
    throw new Error("invalid classification snapshot");
  }
  const metadata = isRecord(body.metadata) ? body.metadata : {};
  const choice = (axis: string, field: string): ClassificationChoice => {
    const info = isRecord(metadata[field]) ? metadata[field] : {};
    return {
      value: typeof metadata[axis] === "string" ? shorten(metadata[axis], 40) : null,
      origin: shorten(text(info.origin), 40),
      classifierId: shorten(text(info.classifier_id), 100),
      classifierVersion: shorten(text(info.classifier_version), 100),
      reason: shorten(text(info.fallback_reason), 100),
    };
  };
  const questions: KnowledgeClassification["questions"] = [];
  if (!Array.isArray(body.classification.questions)) throw new Error("missing classification questions");
  for (const item of body.classification.questions) {
    if (!isRecord(item) || (item.field !== "form" && item.field !== "content_kind") || questions.some((q) => q.field === item.field)) throw new Error("invalid classification question");
    const values = words(item.allowed_values);
    if (!values.length || values.length > 32 || values.some((v) => !/^[a-z_]{1,40}$/.test(v))) throw new Error("invalid classification labels");
    questions.push({ field: item.field, question: shorten(text(item.question), 300), allowedValues: values });
  }
  if (body.classification.needs_user_input !== (questions.length > 0)) throw new Error("inconsistent classification state");
  return {
    sourceId: text(body.source_id), revision: text(body.revision),
    form: choice("form", "form_choice"), contentKind: choice("content_kind", "kind_choice"),
    needsUserInput: questions.length > 0, questions,
  };
}

function reindexResult(body: Record<string, unknown>): ReindexResult {
  return {
    embedded: count(body.embedded),
    remaining: count(body.remaining),
    degraded: body.degraded === true,
    reason: shorten(text(body.reason)),
  };
}

// The kinds of documents Ningo writes for his own use, not what the owner brought in: a meme's
// hashtag is one.
const INTERNAL_KINDS = ["meme_hashtag"] as const;

export const ACTIONS: Record<ActionType, ActionDefinition> = {
  "communications.channels": {
    payload: noPayload,
    project: (result) => inDomain(result, "communications", (body) => ({
      channels: records(body.channels, (channel) => ({
        id: text(channel.id),
        name: shorten(text(channel.name), 100),
        // the server a Discord channel belongs to, so the list can be grouped by it
        ...(/^[0-9]{1,20}$/.test(text(channel.guild_id)) ? { guildId: text(channel.guild_id), guildName: shorten(text(channel.guild_name), 100) } : {}),
        ...(count(channel.retention_days) > 0 ? { retentionDays: clampInt(channel.retention_days, 1, 365, 1) } : {}),
      })).slice(0, 300),
      // how many configured servers could not be read: a number, never their ids
      ...(Array.isArray(body.unavailable_guilds) && body.unavailable_guilds.length > 0 ? { unavailableServers: Math.min(body.unavailable_guilds.length, 20) } : {}),
    })),
  },
  "communications.history": {
    payload: (raw) => {
      // A Discord channel is a number; a WhatsApp conversation is the alias the owner gave it.
      if (!/^([0-9]{1,20}|whatsapp:[a-z0-9][a-z0-9_-]{0,31})$/.test(text(raw.channel_id))) return undefined;
      const before = text(raw.before);
      if (before && !/^[0-9]{1,20}$/.test(before)) return undefined;
      return { channel_id: raw.channel_id, before };
    },
    project: (result) => inDomain(result, "communications", (body) => ({
      channelId: text(body.channel_id), before: text(body.before),
      messages: records(body.messages, (message) => ({
        id: text(message.id), author: shorten(text(message.author), 100), bot: message.bot === true,
        content: shorten(text(message.content), 4000), timestamp: shorten(text(message.timestamp), 40),
        edited: message.edited === true, replyTo: text(message.reply_to),
        attachments: words(message.attachments).slice(0, 10).map((name) => shorten(name, 200)),
      })).slice(0, 30),
    })),
  },
  "communications.send": {
    payload: (raw) => {
      const content = text(raw.content).trim();
      const attachment = text(raw.attachment_url);
      const force = raw.force_nsfw === true;
      const skipHashtag = raw.skip_hashtag === true;
      const channel = text(raw.channel_id);
      // A WhatsApp conversation takes text only: it goes out as the owner's own account.
      if (/^whatsapp:[a-z0-9][a-z0-9_-]{0,31}$/.test(channel)) {
        if (!content || content.length > 2000 || attachment) return undefined;
        return { channel_ids: [channel], content };
      }
      if (!/^[0-9]{1,20}$/.test(channel) || content.length > 2000 || (!content && !attachment)) return undefined;
      if (attachment && (!/^https?:\/\//.test(attachment) || attachment.length > 2048)) return undefined;
      return { channel_ids: [raw.channel_id], content, ...(attachment ? { attachment_url: attachment } : {}), ...(force ? { force_nsfw: true } : {}), ...(skipHashtag ? { skip_hashtag: true } : {}) };
    },
    project: (result) => inDomain(result, "system", (body) => ({
      sent: words(body.sent_to).length === 1, skipped: words(body.skipped_unsafe).length > 0,
    })),
  },
  "meme.hashtag.tag": {
    payload: (raw) => {
      const url = text(raw.url).trim();
      const hashtag = text(raw.hashtag).trim();
      // The meme's text, written by the owner when it cannot be read from the image.
      const written = text(raw.text).trim();
      if (!/^https?:\/\//.test(url) || url.length > 2048 || hashtag.length < 1 || hashtag.length > 80 || written.length > 2000) return undefined;
      return { url, hashtag, ...(written ? { text: written } : {}) };
    },
    project: (result) => inDomain(result, "meme", (body): MemeHashtagTag => ({
      sourceUrl: text(body.source_url),
      hashtag: text(body.hashtag),
      embedded: body.embedded === true,
    })),
  },
  "meme.hashtag.suggest": {
    payload: (raw) => {
      const url = text(raw.url).trim();
      if (!/^https?:\/\//.test(url) || url.length > 2048) return undefined;
      return { url };
    },
    project: (result) => inDomain(result, "meme", (body): MemeHashtagSuggestion => ({
      relevant: body.relevant === true,
      hashtag: text(body.hashtag),
    })),
  },
  "communications.link.status": { payload: linkPayload, project: linkProjection },
  "communications.link.start": { payload: linkPayload, project: linkProjection },
  "communications.link.reset": { payload: linkPayload, project: linkProjection },
  "communications.link.groups": { payload: linkPayload, project: linkedGroups },
  "services.set": {
    payload: (raw) => {
      const name = text(raw.name);
      if (!SWITCH_NAME.test(name) || typeof raw.enabled !== "boolean") return undefined;
      return { name, enabled: raw.enabled };
    },
    project: (result) => inDomain(result, "system", (body): ServiceSwitched => ({
      name: shorten(text(body.name), 40),
      enabled: body.enabled === true,
    })),
  },
  "scheduler.jobs.set": {
    // Only what the screen supplied is sent: the orchestrator treats an interval that is present as
    // a change, so a switch must not carry one, and an interval must not carry a switch.
    payload: (raw) => {
      const name = text(raw.name);
      if (!SWITCH_NAME.test(name)) return undefined;
      const wire: Record<string, unknown> = { name };
      if (raw.enabled !== undefined) {
        if (typeof raw.enabled !== "boolean") return undefined;
        wire.enabled = raw.enabled;
      }
      if (raw.interval !== undefined) {
        if (typeof raw.interval !== "string" || !JOB_INTERVAL.test(raw.interval)) return undefined;
        wire.interval = raw.interval;
      }
      return Object.keys(wire).length > 1 ? wire : undefined;
    },
    project: (result) => inDomain(result, "system", (body): JobSwitched => ({
      name: shorten(text(body.name), 40),
      enabled: body.enabled === true,
      interval: shorten(text(body.interval), 30),
      intervalOverride: body.interval_override === true,
    })),
  },
  "ningo.status": {
    payload: noPayload,
    project: (result) => inDomain(result, "system", systemStatus),
  },
  "runtime.modules": { payload: noPayload, project: (result) => inDomain(result,"runtime",runtimeSnapshot) },
  "runtime.logs": { payload: runtimeModule, project: (result) => inDomain(result,"runtime",runtimeLogs) },
  "message.created": { payload: chatPayload, project: chatReply },
  "conversation.start": { payload: conversationStartPayload, project: (result) => inDomain(result, "conversation", (body): ConversationStarted => ({ conversation: archivedConversation(body.conversation) })) },
  "conversation.list": { payload: conversationListPayload, project: (result) => inDomain(result, "conversation", conversationList) },
  "conversation.capabilities": { payload: noPayload, project: (result) => inDomain(result, "conversation", conversationCapabilities) },
  "conversation.feedback": { payload: conversationFeedbackPayload, project: (result) => inDomain(result, "conversation", answerFeedback) },
  "conversation.stop": { payload: conversationStopPayload, project: (result) => inDomain(result, "conversation", (body) => ({ stopping: body.stopping === true })) },
  "conversation.rename": { payload: conversationRenamePayload, project: (result) => inDomain(result, "conversation", (body): ConversationStarted => ({ conversation: archivedConversation(body.conversation) })) },
  "conversation.delete": { payload: conversationDeletePayload, project: (result) => inDomain(result, "conversation", (body): DeleteResult => ({ deleted: body.deleted === true })) },
  "conversation.facts": { payload: noPayload, project: (result) => inDomain(result, "conversation", keptFacts) },
  "conversation.fact_delete": { payload: factDeletePayload, project: (result) => inDomain(result, "conversation", (body): DeleteResult => ({ deleted: body.deleted === true })) },
  "conversation.profiles": { payload: noPayload, project: (result) => inDomain(result, "conversation", personProfiles) },
  "conversation.profile_stability": { payload: profileGeneratePayload, project: (result) => inDomain(result, "conversation", profileGenerated) },
  "conversation.profile_generate": { payload: profileGeneratePayload, project: (result) => inDomain(result, "conversation", profileGenerated) },
  "conversation.study_card": {
    payload: (raw) => {
      const id = text(raw.conversation_id);
      const seq = raw.seq;
      return ARCHIVE_ID.test(id) && typeof seq === "number" && Number.isInteger(seq) && seq >= 1 && seq <= 1e9
        ? { conversation_id: id, seq } : undefined;
    },
    project: (result) => inDomain(result, "conversation", (body) => {
      const png = text(body.png);
      if (png.length > 349528 || !png.startsWith("iVBORw0KGgo") || !/^[A-Za-z0-9+/]+={0,2}$/.test(png)) throw new Error("invalid study card");
      return { image: "data:image/png;base64," + png };
    }),
  },
  "conversation.read": { payload: conversationReadPayload, project: (result) => inDomain(result, "conversation", conversationRead) },
  "runtime.set": { payload: runtimeSet, project: (result) => inDomain(result,"runtime",runtimeSnapshot) },
  "runtime.providers.configure": { payload: runtimeProviderConfigure, project: (result) => inDomain(result,"runtime",runtimeProviderSaved) },
  "runtime.chat": {payload:noPayload,project:(result)=>inDomain(result,"runtime",runtimeChat)},
  "runtime.chat.configure": {payload:runtimeChatConfigure,project:(result)=>inDomain(result,"runtime",runtimeChat)},
  "runtime.tasks.profiles": { payload:noPayload, project:(result)=>inDomain(result,"runtime",runtimeTaskProfiles) },
  "runtime.tasks.configure": { payload:runtimeTaskConfigure, project:(result)=>inDomain(result,"runtime",runtimeTaskProfiles) },
  "runtime.tasks.diagnostics": { payload:noPayload, project:(result)=>inDomain(result,"runtime",runtimeTaskDiagnostics) },
  "runtime.providers": { payload: noPayload, project: (result) => inDomain(result,"runtime",runtimeProviders) },
  "runtime.models.status": { payload: noPayload, project: (result) => inDomain(result,"runtime",runtimeModels) },
  "runtime.models.engine.start": { payload: noPayload, project: (result) => inDomain(result,"runtime",runtimeModels) },
  "runtime.models.pull": { payload: runtimeModel, project: (result) => inDomain(result,"runtime",runtimeModels) },
  "runtime.models.cancel": { payload: noPayload, project: (result) => inDomain(result,"runtime",runtimeModels) },
  "runtime.models.remove": { payload: runtimeModel, project: (result) => inDomain(result,"runtime",runtimeModels) },
  "runtime.settings": { payload: noPayload, project: (result) => inDomain(result,"runtime",runtimeSettings) },
  "runtime.settings.set": { payload: runtimeSettingsSet, project: (result) => inDomain(result,"runtime",runtimeSettings) },
  "memory.status": {
    payload: noPayload,
    project: (result) => inDomain(result, "memory", memoryStatus),
  },
  "memory.stats": {
    payload: (raw) => ({ action: SCORED_ACTIONS.has(String(raw.action)) ? String(raw.action) : SCORED_ACTION }),
    project: (result) => inDomain(result, "memory", memoryScore),
  },
  "memory.list": { payload: memoryListPayload, project: (result) => inDomain(result, "memory", memoryPage) },
  "memory.resolve": { payload: memoryResolvePayload, project: (result) => inDomain(result, "memory", memoryResolution) },
  "memory.get": { payload: memoryGetPayload, project: (result) => inDomain(result, "memory", memoryDetail) },
  "realtime.snapshot": {payload:noPayload,project:result=>inDomain(result,"conversation",observerSnapshot)},
  "voice.desktop.start": {payload:noPayload,project:result=>inDomain(result,"chat",body=>{
    if (typeof body.voice_session_id !== "string" || !VOICE_SESSION.test(body.voice_session_id)) throw new Error("Invalid microphone session");
    return {voice_session_id:body.voice_session_id};
  })},
  "voice.desktop.stop": {payload:raw=>typeof raw.voice_session_id === "string" && VOICE_SESSION.test(raw.voice_session_id) ? {voice_session_id:raw.voice_session_id}:undefined,project:()=>({stopped:true})},
  "voice.transcribe": {maxPayloadChars:MAX_UTTERANCE_BASE64+1024,payload:transcribeInput,project:result=>inDomain(result,"communications",body=>transcript(isRecord(body.voice)?body.voice:{}))},
  "voice.reply.speak": {maxPayloadChars:MAX_SPEAK_TEXT+1024,payload:speakInput,project:result=>inDomain(result,"chat",speech)},
  "knowledge.status": {
    payload: noPayload,
    project: (result) => inDomain(result, "knowledge", knowledgeStatus),
  },
  "knowledge.search": {
    payload: (raw) => {
      const query = text(raw.query);
      if (query === "" || query.length > MAX_QUERY_CHARS) return undefined;
      return { query, k: clampInt(raw.k, 1, 10, 5) };
    },
    project: (result) => inDomain(result, "knowledge", knowledgeSearch),
  },
  "meme.status": {
    payload: noPayload,
    project: (result) => inDomain(result, "meme", memeStatus),
  },
  // The orchestrator's own bound applies (20 per source); the screen chooses nothing.
  "meme.pool.refresh": {
    payload: () => ({}),
    project: (result) => inDomain(result, "meme", (body): MemePoolRefresh => ({
      added: count(body.added),
      sources: Array.isArray(body.scrapers) ? body.scrapers.filter((name): name is string => typeof name === "string").slice(0, 32).map((name) => name.slice(0, 80)) : [],
    })),
  },
  "meme.list": {
    payload: (raw) => ({
      scope: raw.scope === "sent" ? "sent" : "unsent",
      limit: clampInt(raw.limit, 1, 24, 12),
      offset: clampInt(raw.offset, 0, 100_000, 0),
    }),
    project: (result) => inDomain(result, "meme", memePage),
    media: (projected) =>
      isRecord(projected) && Array.isArray(projected.memes)
        ? projected.memes.filter(isRecord).map((meme) => text(meme.url)).filter((url) => url !== "")
        : [],
  },
  "digest.status": {
    payload: noPayload,
    project: (result) => inDomain(result, "digest", digestStatus),
  },
  "digest.items": {
    // The first page is short on purpose; the screen asks for a longer one to see more.
    payload: (raw) => ({
      limit: clampInt(raw.limit, 1, 50, 8),
      offset: clampInt(raw.offset, 0, 1000, 0),
      ...(raw.kind === "media" || raw.kind === "reading" ? { kind: raw.kind } : {}),
      ...Object.fromEntries(["source", "query", "from", "to"].filter(key => typeof raw[key] === "string" && (raw[key] as string).trim()).map(key => [key, (raw[key] as string).trim().slice(0, key === "source" || key === "query" ? 200 : 10)])),
    }),
    project: (result) => inDomain(result, "digest", digestPage),
    media: (projected) => isRecord(projected) && Array.isArray(projected.items)
      ? projected.items.filter(isRecord).map(item => text(item.mediaUrl)).filter(Boolean) : [],
  },
  "digest.link.read": {
    payload: postLink,
    project: (result) => inDomain(result, "digest", postReply),
    settle: async (projected) => (posts ? posts.hold(projected) : { status: "refused", refused: "failed" }),
  },
  "price.search": {
    // The words of the search, the store, the best buys first and always the history: the screen
    // draws it. Asking to watch the search changes what is collected, so it needs a real press.
    writes: (payload) => payload.watch === true,
    payload: (raw) => {
      if (typeof raw.merchant === "string" && raw.merchant.trim() && !PRICE_KEY.test(raw.merchant.trim())) return undefined;
      return {
        ...Object.fromEntries(["query", "brand", "merchant"].filter((key) => typeof raw[key] === "string" && (raw[key] as string).trim())
          .map((key) => [key, (raw[key] as string).trim().slice(0, MAX_PRICE_SEARCH_CHARS)])),
        order: "opportunity",
        history: true,
        ...(raw.watch === true ? { watch: true } : {}),
      };
    },
    project: (result) => inDomain(result, "price", priceSearch),
  },
  "price.watches": {
    payload: noPayload,
    project: (result) => inDomain(result, "price", priceWatches),
  },
  "price.unwatch": {
    payload: (raw) => {
      const category = typeof raw.category === "string" ? raw.category.trim().slice(0, MAX_WATCH_CHARS) : "";
      const brand = typeof raw.brand === "string" ? raw.brand.trim().slice(0, MAX_WATCH_CHARS) : "";
      return category ? { category, brand } : undefined;
    },
    project: (result) => inDomain(result, "price", (body) => ({ removed: body.removed === true })),
  },
  "knowledge.ingest": {
    // A book travels whole as base64 text, however large it is.
    maxPayloadChars: Number.POSITIVE_INFINITY,
    payload: (raw) => (raw.mode === "reading" ? readingIngest(raw) : raw.mode === "post" ? postIngest(raw) : buildIngest(raw)),
    prepare: savePost,
    abandon: async (wire) => {
      const documentId = text(wire.source_id);
      if (POST_ID.test(documentId) && wire.kind === "post") await posts?.unsave(documentId);
    },
    project: (result) => inDomain(result, "knowledge", ingestResult),
  },
  "knowledge.list": {
    // The text of a document comes only one document at a time: it is what a document's tab shows,
    // and a page of twenty texts would be large for nothing.
    payload: (raw) => {
      // One document by its id, as a search hit names it: with its text, never a page of them.
      if (raw.source_id !== undefined) {
        if (typeof raw.source_id !== "string" || !INGEST_ID.test(raw.source_id)) return undefined;
        const locator = raw.locator === undefined ? undefined : passageLocator(raw.locator);
        if (raw.locator !== undefined && !locator) return undefined;
        return { limit: 1, offset: 0, source_id: raw.source_id, ...(raw.include_text === true ? { include_text: true } : {}), ...(locator ? { locator } : {}) };
      }
      const limit = clampInt(raw.limit, 1, 100, 20);
      return {
        limit,
        offset: clampInt(raw.offset, 0, 100_000, 0),
        ...(raw.include_text === true && limit === 1 ? { include_text: true } : {}),
        // The Library's filter: "documents" leaves out the kinds that have a filter of their own, and
        // a kind names one of them (the memes' tags). With neither, everything is shown.
        ...(raw.external === true ? { exclude_kinds: [...INTERNAL_KINDS] } : {}),
        ...(typeof raw.kind === "string" && (INTERNAL_KINDS as readonly string[]).includes(raw.kind) ? { kind: raw.kind } : {}),
      };
    },
    project: (result) => inDomain(result, "knowledge", knowledgeDocuments),
  },
  "knowledge.classify": {
    payload: classificationPayload,
    writes: (wire) => "answers" in wire,
    project: (result) => inDomain(result, "knowledge", classificationResult),
  },
  "knowledge.delete": {
    // The id of one document, in the shape the service allows. It is what the question names.
    payload: (raw) => {
      const id = text(raw.id);
      return INGEST_ID.test(id) ? { source_id: id } : undefined;
    },
    project: (result) =>
      inDomain(result, "knowledge", (body): DeleteResult => ({ deleted: body.deleted === true })),
  },
  "knowledge.reindex": {
    // One small batch per click. A change needs a click just before it, so there is no loop to
    // run on the screen's own, and a long batch would keep one of the orchestrator's few request
    // workers busy. The service embeds 16 passages per call to the embedder.
    payload: (raw) => ({ limit: clampInt(raw.limit, 1, 64, 32) }),
    project: (result) => inDomain(result, "knowledge", reindexResult),
  },

  "knowledge.proposals.list": {
    payload: noPayload,
    project: (result) => inDomain(result, "knowledge", knowledgeProposals),
  },
  "knowledge.proposal.approve": {
    payload: proposalDecisionPayload,
    project: (result) => inDomain(result, "knowledge", proposalDecision),
  },
  "knowledge.proposal.reject": {
    payload: proposalDecisionPayload,
    project: (result) => inDomain(result, "knowledge", proposalDecision),
  },

  // The Data Studio reads the checkout's data through the orchestrator. Paths come from the
  // discovered sources, never typed by the screen: the orchestrator validates them again.
  "datastudio.sources.list": {
    payload: noPayload,
    // Postgres DSNs carry credentials: the screen gets host:port/database only.
    project: (result) => inDomain(result, "data-studio", (body) => ({
      sources: (Array.isArray(body.sources) ? body.sources.filter(isRecord).slice(0, 200) : [])
        .map((source) => (typeof source.dsn === "string" ? { ...source, dsn: maskPostgresDSN(source.dsn) } : source)),
    })),
  },
  "datastudio.sqlite.schema": {
    payload: (raw) => dataStudioPath(raw),
    project: (result) => inDomain(result, "data-studio", (body) => ({
      schema: {
        objects: isRecord(body.schema) && Array.isArray(body.schema.objects) ? body.schema.objects.filter(isRecord).slice(0, 500) : [],
      },
    })),
  },
  "datastudio.sqlite.table": {
    payload: (raw) => {
      const base = dataStudioPath(raw);
      const table = text(raw.table).slice(0, 200);
      return base && table ? { ...base, table } : undefined;
    },
    project: (result) => inDomain(result, "data-studio", (body) => ({
      schema: {
        columns: isRecord(body.schema) && Array.isArray(body.schema.columns) ? body.schema.columns.filter(isRecord).slice(0, 200) : [],
        count: clampInt(isRecord(body.schema) ? body.schema.count : undefined, 0, Number.MAX_SAFE_INTEGER, 0),
      },
    })),
  },
  "datastudio.sqlite.rows": {
    payload: (raw) => {
      const base = dataStudioPath(raw);
      const table = text(raw.table).slice(0, 200);
      if (!base || !table) return undefined;
      const sort = dataStudioSort(raw);
      return { ...base, table, limit: clampInt(raw.limit, 1, 500, 100), offset: clampInt(raw.offset, 0, 1_000_000, 0), ...(sort ?? {}) };
    },
    project: (result) => inDomain(result, "data-studio", (body) => ({
      result: queryResultOf(body.result),
    })),
  },
  "datastudio.sqlite.query": {
    payload: (raw) => {
      const base = dataStudioPath(raw);
      const query = text(raw.query).slice(0, 4000);
      return base && query ? { ...base, query, limit: clampInt(raw.limit, 1, 500, 100), offset: clampInt(raw.offset, 0, 1_000_000, 0) } : undefined;
    },
    project: (result) => inDomain(result, "data-studio", (body) => ({
      result: queryResultOf(body.result),
    })),
  },
  "datastudio.postgres.schemas": {
    payload: (raw) => postgresRef(raw),
    project: (result) => inDomain(result, "data-studio", (body) => ({
      schemas: Array.isArray(body.schemas) ? body.schemas.filter((s): s is string => typeof s === "string").slice(0, 200) : [],
    })),
  },
  "datastudio.postgres.tables": {
    payload: (raw) => {
      const base = postgresRef(raw);
      const schema = text(raw.schema).slice(0, 200);
      return base && schema ? { ...base, schema } : undefined;
    },
    project: (result) => inDomain(result, "data-studio", (body) => ({
      tables: Array.isArray(body.tables) ? body.tables.filter(isRecord).slice(0, 500) : [],
    })),
  },
  "datastudio.postgres.table": {
    payload: (raw) => {
      const base = postgresRef(raw);
      const schema = text(raw.schema).slice(0, 200);
      const table = text(raw.table).slice(0, 200);
      return base && schema && table ? { ...base, schema, table } : undefined;
    },
    project: (result) => inDomain(result, "data-studio", (body) => ({
      schema: {
        columns: isRecord(body.schema) && Array.isArray(body.schema.columns) ? body.schema.columns.filter(isRecord).slice(0, 200) : [],
        count: clampInt(isRecord(body.schema) ? body.schema.count : undefined, 0, Number.MAX_SAFE_INTEGER, 0),
      },
    })),
  },
  "datastudio.postgres.rows": {
    payload: (raw) => {
      const base = postgresRef(raw);
      const schema = text(raw.schema).slice(0, 200);
      const table = text(raw.table).slice(0, 200);
      if (!base || !schema || !table) return undefined;
      const sort = dataStudioSort(raw);
      return { ...base, schema, table, limit: clampInt(raw.limit, 1, 500, 100), offset: clampInt(raw.offset, 0, 1_000_000, 0), ...(sort ?? {}) };
    },
    project: (result) => inDomain(result, "data-studio", (body) => ({
      result: queryResultOf(body.result),
    })),
  },
  "datastudio.postgres.query": {
    payload: (raw) => {
      const base = postgresRef(raw);
      const query = text(raw.query).slice(0, 4000);
      return base && query ? { ...base, query, limit: clampInt(raw.limit, 1, 500, 100), offset: clampInt(raw.offset, 0, 1_000_000, 0) } : undefined;
    },
    project: (result) => inDomain(result, "data-studio", (body) => ({
      result: queryResultOf(body.result),
    })),
  },
  "datastudio.json.read": {
    payload: (raw) => dataStudioPath(raw),
    project: (result) => inDomain(result, "data-studio", (body) => ({ content: body.content ?? null })),
  },
  "datastudio.markdown.read": {
    payload: (raw) => dataStudioPath(raw),
    project: (result) => inDomain(result, "data-studio", (body) => ({ content: text(body.content).slice(0, MAX_MARKDOWN_CHARS) })),
  },
  "datastudio.diagnostics.run": {
    payload: noPayload,
    project: (result) => inDomain(result, "data-studio", (body) => ({
      sources: clampInt(body.sources, 0, 100_000, 0),
      issues: Array.isArray(body.issues) ? body.issues.filter(isRecord).slice(0, 200) : [],
    })),
  },
};

// The proposals queue is the owner's own: every pending submission with who
// proposed and sent it, where, and the stored record its decision would affect.
const PROPOSAL_ID = /^proposal:[A-Za-z0-9._:-]{1,240}$/;
const MAX_TAG_EDIT_CHARS = 60;
const MAX_TEXT_EDIT_CHARS = 8000;

function knowledgeProposals(body: Record<string, unknown>): KnowledgeProposals {
  return {
    proposals: records(body.proposals, (proposal) => {
      const source = isRecord(proposal.source) ? proposal.source : {};
      const current = isRecord(proposal.current) ? proposal.current : undefined;
      return {
        id: text(proposal.id),
        kind: shorten(text(proposal.kind), 40),
        payload: isRecord(proposal.payload) ? proposal.payload : {},
        proposedBy: shorten(text(proposal.proposed_by), 300),
        sentBy: shorten(text(proposal.sent_by), 300),
        source: {
          channelId: shorten(text(source.channel_id), 80),
          messageId: shorten(text(source.message_id), 80),
          permalink: shorten(text(source.permalink), 400),
        },
        proposedAt: text(proposal.proposed_at),
        ...(current
          ? { current: { origin: shorten(text(current.origin), 20), title: shorten(text(current.title), 300) } }
          : {}),
      };
    }),
  };
}

function proposalDecision(body: Record<string, unknown>): ProposalDecision {
  const decision: ProposalDecision = {
    proposalId: text(body.proposal_id),
    approved: body.approved === true || body.rejected === true,
  };
  const reason = shorten(text(body.reason), 80);
  if (reason) decision.reason = reason;
  const replaced = shorten(text(body.replaced_origin), 20);
  if (replaced) decision.replacedOrigin = replaced;
  if (typeof body.stored === "number" && Number.isFinite(body.stored)) decision.stored = Math.trunc(body.stored);
  return decision;
}

function proposalDecisionPayload(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const id = text(raw.proposal_id);
  if (!PROPOSAL_ID.test(id)) return undefined;
  if (isRecord(raw.edit)) {
    // The owner may correct the tag, and give the text of a meme when none could be read from it.
    const tag = text(raw.edit.tag).trim();
    const body = text(raw.edit.text).trim();
    if ((tag === "" && body === "") || tag.length > MAX_TAG_EDIT_CHARS || body.length > MAX_TEXT_EDIT_CHARS) return undefined;
    return { proposal_id: id, edit: { ...(tag !== "" ? { tag } : {}), ...(body !== "" ? { text: body } : {}) } };
  }
  return { proposal_id: id };
}


// A path the Data Studio asks for must be one the orchestrator already discovered: absolute,
// inside the checkout, and not absurdly long. The orchestrator validates it again on its side.
const MAX_DATA_STUDIO_PATH = 4096;
const MAX_MARKDOWN_CHARS = 8 * 1024 * 1024;

function dataStudioPath(raw: Record<string, unknown>): { path: string } | undefined {
  const path = text(raw.path);
  return path !== "" && path.length <= MAX_DATA_STUDIO_PATH && path.startsWith("/") ? { path } : undefined;
}

function postgresRef(raw: Record<string, unknown>): { connection_id: string } | undefined {
  const id = text(raw.connection_id);
  return id !== "" && id.length <= 200 ? { connection_id: id } : undefined;
}

// Optional ordering for a rows page. The orchestrator validates the column
// against the live schema; the shell only bounds its shape.
function dataStudioSort(raw: Record<string, unknown>): { sort_column: string; sort_dir: string } | undefined {
  const column = text(raw.sort_column).slice(0, 200);
  if (column === "") return undefined;
  return { sort_column: column, sort_dir: text(raw.sort_dir) === "desc" ? "desc" : "asc" };
}

// A postgres:// DSN carries user and password; only host:port/database may reach the screen.
function maskPostgresDSN(dsn: string): string {
  try {
    const url = new URL(dsn);
    const host = url.hostname + (url.port ? `:${url.port}` : "");
    const database = url.pathname.replace(/^\//, "");
    return database ? `${host}/${database}` : host;
  } catch {
    return "(configured)";
  }
}

function queryResultOf(raw: unknown): { columns: string[]; rows: unknown[][]; total: number } {
  if (!isRecord(raw)) return { columns: [], rows: [], total: 0 };
  return {
    columns: Array.isArray(raw.columns) ? raw.columns.filter((c): c is string => typeof c === "string").slice(0, 200) : [],
    rows: Array.isArray(raw.rows) ? raw.rows.filter(Array.isArray).slice(0, 500) : [],
    total: clampInt(raw.total, 0, Number.MAX_SAFE_INTEGER, 0),
  };
}
