// The orchestrator actions the desktop interface may ask for. The main process refuses anything
// else before it touches the socket: the orchestrator has no authentication and also exposes
// administrative actions, so an action has to be listed here before the screen can ask for it.
// Almost all of them only read. The ones in WRITE_ACTION_TYPES change something, and the shell lets
// them through only just after a real click or key press, and the ones that cannot be undone also
// need the person to say yes in a window the shell opens. The switches (services.set and
// scheduler.jobs.set) are changes too, but the operator can switch them back at once, so they ask
// for no window. Linking WhatsApp is the same: reading the code (communications.link.status) is
// only a read, asking for a new one is a change, and starting over also unlinks the device and
// erases the saved session, so it is asked in a window. Experience feedback (memory.resolve) also requires a gesture and confirmation because the first verdict is retained. What else changes something (forget, record, discord.send, the scheduler's own
// heartbeat) is not here: communications.send is the one way to send.
export const ACTION_TYPES = [
  // Talk by voice: the microphone opens only on a press; an utterance is transcribed, sent as an
  // ordinary message, and the kept reply is read aloud.
  "voice.desktop.start",
  "voice.desktop.stop",
  "voice.transcribe",
  "voice.reply.speak",
  "realtime.snapshot",
  "runtime.modules",
  "runtime.logs",
  "message.created",
  // The owner's conversations with Ningo: starting one records it, so it is a change; reading one is
  // only a read.
  "conversation.start",
  "conversation.list",
  "conversation.read",
  "conversation.study_card",
  // What this orchestrator does with conversations (stop, retry...), so Talk offers only what works.
  "conversation.capabilities",
  // Stopping a reply on its way is a change on a real press, like renaming.
  "conversation.stop",
  "conversation.feedback",
  // Renaming is a change on a real press; deleting also asks in the shell's own window.
  "conversation.rename",
  "conversation.delete",
  // What known people asked Ningo to keep: reading it is a read, deleting asks in the shell's window.
  "conversation.facts",
  "conversation.fact_delete",
  // How Ningo deals with each person: reading is a read; inferring one again costs a model call and
  // replaces the last reading, so it is a change on a real press, never asked in a window.
  "conversation.profiles",
  "conversation.profile_generate",
  // Reading the same exchanges three times at once to see how much the readings agree: a change like
  // the one above, and three model calls.
  "conversation.profile_stability",
  "runtime.set",
  "runtime.providers",
  "runtime.tasks.profiles",
  "runtime.tasks.diagnostics",
  "runtime.chat",
  "runtime.providers.configure",
  "runtime.tasks.configure",
  "runtime.chat.configure",
  "runtime.settings",
  "runtime.settings.set",
  // The local engine's models: reading their state is a read; starting the engine, downloading,
  // cancelling and removing are changes, and a download or a removal is asked in a window.
  "runtime.models.status",
  "runtime.models.engine.start",
  "runtime.models.pull",
  "runtime.models.cancel",
  "runtime.models.remove",
  "communications.channels",
  "communications.history",
  "communications.send",
  "meme.hashtag.tag",
  "meme.hashtag.suggest",
  "communications.link.status",
  "communications.link.start",
  "communications.link.reset",
  // Listing the linked account's groups only reads; choosing one still goes through the settings.
  "communications.link.groups",
  "services.set",
  "scheduler.jobs.set",
  "ningo.status",
  "memory.status",
  "memory.stats",
  "memory.list",
  "memory.get",
  "memory.resolve",
  "knowledge.status",
  "knowledge.search",
  "meme.status",
  "meme.list",
  // Fetching new memes from the sources: a change, on a real press, never asked in a window.
  "meme.pool.refresh",
  "digest.status",
  "digest.items",
  // Opening a post link reaches the outside world through a reader and downloads its files, so it
  // needs a real press, like a change; it changes nothing and asks for no window.
  "digest.link.read",
  // Reading the watched prices only reads; asking to watch the search is a change (see writes).
  "price.search",
  "price.watches",
  // Forgetting a watched search is a change, but it can be asked again: no window.
  "price.unwatch",
  "knowledge.ingest",
  "knowledge.list",
  "knowledge.classify",
  "knowledge.delete",
  "knowledge.reindex",
  // What people proposed for Ningo to learn: the owner's queue. Reading it is a
  // read; approving stores it, rejecting forgets it, and a rejection asks in the
  // shell's window because nothing of it is kept.
  "knowledge.proposals.list",
  "knowledge.proposal.approve",
  "knowledge.proposal.reject",
  // The Data Studio only reads through the orchestrator: sources, schemas, rows and files.
  "datastudio.sources.list",
  "datastudio.sqlite.schema",
  "datastudio.sqlite.table",
  "datastudio.sqlite.rows",
  "datastudio.sqlite.query",
  "datastudio.postgres.schemas",
  "datastudio.postgres.tables",
  "datastudio.postgres.table",
  "datastudio.postgres.rows",
  "datastudio.postgres.query",
  "datastudio.json.read",
  "datastudio.markdown.read",
  "datastudio.diagnostics.run",
] as const;

export type ActionType = (typeof ACTION_TYPES)[number];

export const WRITE_ACTION_TYPES: readonly ActionType[] = [
  "voice.desktop.start",
  "memory.resolve",
  "runtime.set",
  "runtime.providers.configure",
  "runtime.tasks.configure",
  "runtime.chat.configure",
  "runtime.settings.set",
  "runtime.models.engine.start",
  "runtime.models.pull",
  "runtime.models.cancel",
  "runtime.models.remove",
  "message.created",
  "conversation.start",
  "conversation.stop",
  "conversation.feedback",
  "conversation.rename",
  "conversation.delete",
  "conversation.fact_delete",
  "conversation.profile_generate",
  "conversation.profile_stability",
  "communications.send",
  "meme.hashtag.tag",
  "meme.pool.refresh",
  "communications.link.start",
  "communications.link.reset",
  "services.set",
  "scheduler.jobs.set",
  "digest.link.read",
  "price.unwatch",
  "knowledge.ingest",
  "knowledge.delete",
  "knowledge.reindex",
  "knowledge.proposal.approve",
  "knowledge.proposal.reject",
];

// The ones that cannot be undone: the shell asks the person first, in a window of its own.
export const CONFIRMED_ACTION_TYPES: readonly ActionType[] = [
  "memory.resolve",
  "conversation.delete",
  "communications.send",
  "communications.link.reset",
  "knowledge.delete",
  "knowledge.proposal.reject",
  "runtime.models.pull",
  "runtime.models.remove",
];

export function needsConfirmation(type: ActionType, payload?: Record<string, unknown>): boolean {
  if (type === "communications.send") return payload?.force_nsfw === true;
  return CONFIRMED_ACTION_TYPES.includes(type);
}

export function isWriteAction(type: ActionType): boolean {
  return WRITE_ACTION_TYPES.includes(type);
}
