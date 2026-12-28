//! The document server: the one owner of every open file's text, for every
//! window. Windows are clients — they open a file, send their edits as
//! CodeMirror changes, and get everyone's edits back — and only this decides
//! what is written to disk and when.
//!
//! The one rule, unchanged from the TypeScript store it replaces: text the
//! user typed is dropped only once the file on disk holds it, or the user
//! says so.
//!
//! - Edits arrive as numbered changes (CodeMirror's collab model). A window
//!   whose change was based on an older version is turned away, takes in
//!   what it missed, and sends its change again rebased on top; so two
//!   windows typing into one file never lose each other's text.
//! - Saves of one file run one after the other, so an older text can't land
//!   on top of a newer one, and a failed save is retried until it works.
//! - Right before writing, the file is read: if another program changed it
//!   in the meantime, that is a conflict for the user to decide.
//! - Text that can't be saved right now (conflict, failing disk, quitting)
//!   is also stashed (StashStore) and picked up at the next launch; so is
//!   unsaved text a second after it was typed, in case of a crash.
//!
//! This module does no I/O and keeps no clock. It asks for reads, writes and
//! file operations as `Effect`s, is told how they went, and is given the
//! time; driver.rs does the rest. That keeps every ordering — a slow write,
//! a read overtaken by a save, a rename in the middle of typing — testable.

use std::collections::{HashMap, HashSet, VecDeque};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::text::{apply_changes, diff_changes, normalize_newlines};

pub type Ms = u64;
pub type Token = u64;
pub type RequestId = u64;

/// Saved this long after the last edit…
pub const SAVE_DELAY_MS: Ms = 700;
/// …and at least this often while typing without a pause.
pub const SAVE_DEADLINE_MS: Ms = 3000;
pub const RETRY_MS: Ms = 3000;
/// Unsaved text is also copied to the stash this soon after an edit, so a
/// crash (the app's, or the machine's) loses at most about this much typing.
/// A save usually comes first and makes the copy unnecessary.
pub const RESCUE_MS: Ms = 1000;
/// Files kept in memory after every window let go of them, for a quick reopen.
const MAX_IDLE_DOCS: usize = 20;
/// Changes kept per file for a window that has to catch up.
const MAX_HISTORY: usize = 500;
/// How often a read is retried when a save of ours overlapped it.
const MAX_REFRESH_ATTEMPTS: u32 = 10;
/// The client id of changes the server makes itself (a file changed on disk,
/// the user giving up their text).
pub const DISK_CLIENT: &str = "disk";

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocState {
    /// There is text to show.
    pub loaded: bool,
    pub unsaved: bool,
    /// Another program changed the file while there was unsaved text.
    pub conflict: bool,
    /// Why the last save failed; it is being retried.
    pub error: Option<String>,
}

const NOT_LOADED: DocState = DocState { loaded: false, unsaved: false, conflict: false, error: None };

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    pub client_id: String,
    /// A CodeMirror ChangeSet, as its toJSON() gives it.
    pub changes: Value,
}

/// What the server tells the windows.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event {
    /// Changes accepted for `path`: they take it from `version` to
    /// `version + updates.len()`.
    #[serde(rename_all = "camelCase")]
    Updates { path: String, version: u64, updates: Vec<Update> },
    #[serde(rename_all = "camelCase")]
    State { path: String, state: DocState },
    /// Files whose text can't be saved without the user, or keeps failing to.
    #[serde(rename_all = "camelCase")]
    Attention { paths: Vec<String> },
    /// Written to disk: lists of files and their dates are out of date.
    #[serde(rename_all = "camelCase")]
    Saved { path: String },
    /// A file or folder was renamed or moved (`to`), or deleted (None).
    #[serde(rename_all = "camelCase")]
    Relocated { from: String, to: Option<String> },
}

/// A file operation the server runs once the files it touches are saved and
/// held still. driver.rs carries it out.
#[derive(Clone, Debug, PartialEq)]
pub enum FsOp {
    Rename { path: String, new_name: String },
    Move { path: String, dest_dir: String },
    Delete { path: String },
}

impl FsOp {
    fn path(&self) -> &str {
        match self {
            FsOp::Rename { path, .. } | FsOp::Move { path, .. } | FsOp::Delete { path } => path,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Reply {
    Opened { text: String, version: u64, state: DocState },
    OpenFailed(String),
    /// The changes were taken.
    Accepted,
    /// The changes weren't based on the current version: the window takes in
    /// what it missed (it gets the Updates events) and sends them again.
    Rejected,
    /// The changes couldn't be applied, or the file isn't open here: the
    /// window should open it again.
    Invalid(String),
    /// What a window that fell behind is missing, or None if those changes
    /// are no longer kept and it has to open the file again.
    Missed(Option<Vec<Update>>),
    Done(bool),
    /// A file operation's outcome: the entry's new path, None if deleted.
    Relocated(Result<Option<String>, String>),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Effect {
    /// Read a file. `settled`: another program may be writing it, wait until
    /// it stops changing (src/lib/readSettledFile.ts did this before).
    Read { token: Token, path: String, settled: bool },
    Write { token: Token, path: String, text: String },
    Run { token: Token, op: FsOp },
    Broadcast(Event),
    Reply { request: RequestId, reply: Reply },
}

/// Where text that can't be saved waits for the next launch.
pub trait StashStore {
    /// False if it can't be kept.
    fn put(&mut self, path: &str, base: Option<&str>, text: &str) -> bool;
    fn remove(&mut self, path: &str);
    fn list(&self) -> Vec<Stashed>;
}

#[derive(Clone, Debug, PartialEq)]
pub struct Stashed {
    pub path: String,
    /// What the file held when the text was based on it; None if unknown.
    pub base: Option<String>,
    pub text: String,
}

type DocId = u64;

struct Doc {
    path: String,
    /// The file's content as last read or written: what the text started from.
    base: Option<String>,
    /// The text, as the editors hold it. None until first read.
    text: Option<String>,
    /// Changes accepted so far.
    version: u64,
    /// The most recent changes, the last one taking the text to `version`.
    history: VecDeque<Update>,
    /// The text has changes the file doesn't.
    unsaved: bool,
    conflict: bool,
    /// What the file held when the conflict was found.
    theirs: Option<String>,
    error: Option<String>,
    /// Held while the file is renamed, moved or deleted.
    locks: u32,
    /// A save (the read before it, or the write) is under way.
    saving: bool,
    /// Another save was asked for while one was under way.
    save_again: bool,
    /// Counts starts and ends of writes: did a read overlap one?
    writes: u64,
    /// A refresh waits for the save under way to finish.
    refresh_waiting: bool,
    save_at: Option<Ms>,
    deadline_at: Option<Ms>,
    /// When unsaved text is next copied to the stash.
    rescue_at: Option<Ms>,
    /// The version last copied there.
    rescued: Option<u64>,
    clients: HashSet<String>,
    /// Waiting for the first read.
    opening: Vec<(RequestId, String)>,
    stashed: bool,
    /// For evicting the least recently used idle files.
    used: u64,
    state: DocState,
}

enum Pending {
    Open(DocId),
    /// The read right before a write: has the file changed under us?
    CheckBeforeWrite { doc: DocId, version: u64, text: String },
    Write { doc: DocId, version: u64, text: String },
    Refresh { doc: DocId, writes: u64, attempt: u32 },
    Discard { doc: DocId, request: RequestId },
    Run { relocation: u64 },
}

struct Relocation {
    request: RequestId,
    op: FsOp,
    /// The files it touches have been saved and are held still.
    locked: Vec<DocId>,
    running: bool,
}

struct ExitWait {
    request: RequestId,
    deadline: Ms,
    /// Waiting for the files under this path only, and not quitting: nothing
    /// is stashed at the end (FlushWait).
    flush: Option<String>,
}

pub struct DocServer<S: StashStore> {
    docs: HashMap<DocId, Doc>,
    by_path: HashMap<String, DocId>,
    pending: HashMap<Token, Pending>,
    relocations: HashMap<u64, Relocation>,
    exits: Vec<ExitWait>,
    attention: Vec<String>,
    stash: S,
    next_id: u64,
    now: Ms,
    out: Vec<Effect>,
}

fn is_under(path: &str, parent: &str) -> bool {
    path == parent || (path.starts_with(parent) && path[parent.len()..].starts_with('/'))
}

impl<S: StashStore> DocServer<S> {
    pub fn new(stash: S) -> Self {
        DocServer {
            docs: HashMap::new(),
            by_path: HashMap::new(),
            pending: HashMap::new(),
            relocations: HashMap::new(),
            exits: Vec::new(),
            attention: Vec::new(),
            stash,
            next_id: 1,
            now: 0,
            out: Vec::new(),
        }
    }

    /// What the server wants done, oldest first.
    pub fn take_effects(&mut self) -> Vec<Effect> {
        std::mem::take(&mut self.out)
    }

    /// When `tick` next has something to do.
    pub fn next_deadline(&self) -> Option<Ms> {
        let timers = self.docs.values().flat_map(|d| [d.save_at, d.deadline_at, d.rescue_at]).flatten();
        timers.chain(self.exits.iter().map(|e| e.deadline)).min()
    }

    /// Fires the saves that are due. Called by the driver with the time
    /// before everything else it hands over, so timers set by what follows
    /// count from now.
    pub fn tick(&mut self, now: Ms) {
        self.now = now;
        let due: Vec<DocId> = self
            .docs
            .iter()
            .filter(|(_, d)| d.save_at.is_some_and(|t| t <= now) || d.deadline_at.is_some_and(|t| t <= now))
            .map(|(id, _)| *id)
            .collect();
        for id in due {
            self.save(id);
        }
        let rescue: Vec<DocId> =
            self.docs.iter().filter(|(_, d)| d.rescue_at.is_some_and(|t| t <= now)).map(|(id, _)| *id).collect();
        for id in rescue {
            let doc = self.docs.get_mut(&id).unwrap();
            doc.rescue_at = None;
            let version = doc.version;
            if doc.unsaved && doc.rescued != Some(version) && self.stash_doc(id) {
                self.docs.get_mut(&id).unwrap().rescued = Some(version);
            }
        }
        self.settle_waiters();
    }

    // --- what the windows ask -------------------------------------------

    /// `client` shows `path`. Answered with the text and its version.
    pub fn open(&mut self, request: RequestId, client: &str, path: &str) {
        let id = self.doc_for(path);
        let doc = self.docs.get_mut(&id).unwrap();
        doc.clients.insert(client.to_string());
        doc.used = self.next_id;
        self.next_id += 1;
        if doc.text.is_some() {
            let reply = Reply::Opened { text: doc.text.clone().unwrap(), version: doc.version, state: doc.state.clone() };
            self.reply(request, reply);
            self.refresh_doc(id);
            return;
        }
        doc.opening.push((request, client.to_string()));
        if doc.opening.len() == 1 {
            let path = doc.path.clone();
            let token = self.token(Pending::Open(id));
            self.out.push(Effect::Read { token, path, settled: false });
        }
    }

    /// `client` no longer shows `path`: what it typed is saved now.
    pub fn close(&mut self, client: &str, path: &str) {
        let Some(&id) = self.by_path.get(path) else { return };
        self.docs.get_mut(&id).unwrap().clients.remove(client);
        self.save(id);
        self.evict(None);
    }

    /// A window went away: it shows nothing any more.
    pub fn client_gone(&mut self, client: &str) {
        let ids: Vec<DocId> = self.docs.iter().filter(|(_, d)| d.clients.contains(client)).map(|(id, _)| *id).collect();
        for id in ids {
            self.docs.get_mut(&id).unwrap().clients.remove(client);
            self.save(id);
        }
        self.evict(None);
    }

    /// Changes `client` made, based on `version`.
    pub fn push(&mut self, request: RequestId, path: &str, version: u64, updates: Vec<Update>) {
        let Some(id) = self.loaded(path) else {
            return self.reply(request, Reply::Invalid("not open".into()));
        };
        if self.docs[&id].version != version {
            return self.reply(request, Reply::Rejected);
        }
        // All of them or none.
        let mut text = self.docs[&id].text.clone().unwrap();
        for update in &updates {
            match apply_changes(&text, &update.changes) {
                Ok(next) => text = next,
                Err(e) => return self.reply(request, Reply::Invalid(e)),
            }
        }
        self.accept(id, text, updates);
        self.reply(request, Reply::Accepted);
    }

    /// `client` replaces the whole text (the CSV table, which isn't a
    /// CodeMirror editor). Never turned away: it becomes one change.
    pub fn replace(&mut self, request: RequestId, client: &str, path: &str, text: &str) {
        let Some(id) = self.loaded(path) else {
            return self.reply(request, Reply::Invalid("not open".into()));
        };
        let text = normalize_newlines(text);
        if let Some(changes) = diff_changes(self.docs[&id].text.as_deref().unwrap(), &text) {
            self.accept(id, text, vec![Update { client_id: client.to_string(), changes }]);
        }
        self.reply(request, Reply::Accepted);
    }

    /// The changes after `version`, for a window that fell behind.
    pub fn missed(&mut self, request: RequestId, path: &str, version: u64) {
        let reply = match self.loaded(path).map(|id| &self.docs[&id]) {
            Some(doc) if version <= doc.version => {
                let behind = (doc.version - version) as usize;
                (behind <= doc.history.len()).then(|| doc.history.iter().skip(doc.history.len() - behind).cloned().collect())
            }
            _ => None,
        };
        self.reply(request, Reply::Missed(reply));
    }

    /// Looks at the file again after it may have changed: another program
    /// wrote it (the watcher saw it), or a window came to the front.
    pub fn refresh(&mut self, path: &str) {
        if let Some(id) = self.loaded(path) {
            self.refresh_doc(id);
        }
    }

    /// The same for every open file: changes may have gone unseen.
    pub fn refresh_all(&mut self) {
        let paths: Vec<String> = self.by_path.keys().cloned().collect();
        for path in paths {
            self.refresh(&path);
        }
    }

    /// Saves now whatever is unsaved.
    pub fn flush(&mut self) {
        let ids: Vec<DocId> = self.docs.keys().copied().collect();
        for id in ids {
            self.save(id);
        }
    }

    /// The user keeps their own text over what another program wrote.
    pub fn keep_mine(&mut self, path: &str) {
        let Some(&id) = self.by_path.get(path) else { return };
        let doc = self.docs.get_mut(&id).unwrap();
        if !doc.conflict {
            return;
        }
        doc.base = doc.theirs.take();
        self.end_conflict(id);
    }

    /// The user gives up their text for the file's. Answered false, and
    /// nothing given up, if the file can't be read.
    pub fn discard(&mut self, request: RequestId, path: &str) {
        let Some(&id) = self.by_path.get(path) else {
            return self.reply(request, Reply::Done(false));
        };
        let path = path.to_string();
        let token = self.token(Pending::Discard { doc: id, request });
        self.out.push(Effect::Read { token, path, settled: true });
    }

    /// Renames, moves or deletes an entry: first saves what's unsaved in it,
    /// then keeps saves away until it's done, so that none brings the old
    /// file back. Text typed meanwhile follows the file to its new place.
    pub fn relocate(&mut self, request: RequestId, op: FsOp) {
        let id = self.next_id;
        self.next_id += 1;
        let path = op.path().to_string();
        self.relocations.insert(id, Relocation { request, op, locked: Vec::new(), running: false });
        for doc in self.under(&path) {
            self.save(doc);
        }
        self.settle_waiters();
    }

    /// The app is quitting: saves everything, waiting at most until
    /// `deadline`, and stashes what couldn't be saved. Answered true if all
    /// of it is safe.
    pub fn exit(&mut self, request: RequestId, deadline: Ms) {
        self.flush();
        self.exits.push(ExitWait { request, deadline, flush: None });
        self.settle_waiters();
    }

    /// Saves what's unsaved in `path` (a file or a folder) and answers once
    /// it's on disk, or once `deadline` passes: true if all of it was saved.
    /// For operations that read the files themselves, like duplicating one.
    pub fn flush_wait(&mut self, request: RequestId, path: &str, deadline: Ms) {
        for id in self.under(path) {
            self.save(id);
        }
        self.exits.push(ExitWait { request, deadline, flush: Some(path.to_string()) });
        self.settle_waiters();
    }

    /// Takes up the text a previous run couldn't save. It goes into its file
    /// if that hasn't changed since; otherwise it's a conflict like any other.
    pub fn recover(&mut self) {
        for stashed in self.stash.list() {
            self.take_up(stashed.path, stashed.base, &stashed.text, true);
        }
    }

    /// Text a window still has stashed from before the server existed (the
    /// webview's localStorage): taken up like the server's own stash.
    pub fn adopt(&mut self, path: &str, base: Option<String>, text: &str) {
        let id = self.take_up(path.to_string(), base, text, false);
        if let Some(id) = id {
            self.stash_doc(id);
        }
    }

    /// Unsaved text from elsewhere becomes this file's unsaved text, unless
    /// it already has some. It goes into the file if that hasn't changed
    /// since the text was based on it; otherwise it's a conflict.
    fn take_up(&mut self, path: String, base: Option<String>, text: &str, stashed: bool) -> Option<DocId> {
        let id = self.doc_for(&path);
        let doc = self.docs.get_mut(&id).unwrap();
        if doc.unsaved {
            return None;
        }
        doc.base = base;
        doc.text = Some(normalize_newlines(text));
        doc.unsaved = true;
        doc.stashed = stashed;
        self.changed(id);
        self.save(id);
        Some(id)
    }

    // --- what the driver reports -----------------------------------------

    pub fn read_done(&mut self, token: Token, result: Result<String, String>) {
        let Some(pending) = self.pending.remove(&token) else { return };
        match pending {
            Pending::Open(id) => self.opened(id, result),
            Pending::CheckBeforeWrite { doc, version, text } => self.checked(doc, version, text, result.ok()),
            Pending::Refresh { doc, writes, attempt } => self.refreshed(doc, writes, attempt, result.ok()),
            Pending::Discard { doc, request } => {
                let ok = match result {
                    Ok(fresh) if self.docs.contains_key(&doc) => {
                        let d = self.docs.get_mut(&doc).unwrap();
                        d.base = Some(fresh.clone());
                        self.settled(doc);
                        self.set_text_from_disk(doc, &fresh);
                        true
                    }
                    _ => false,
                };
                self.reply(request, Reply::Done(ok));
            }
            Pending::Write { .. } | Pending::Run { .. } => {}
        }
        self.settle_waiters();
    }

    pub fn write_done(&mut self, token: Token, result: Result<(), String>) {
        let Some(Pending::Write { doc: id, version, text }) = self.pending.remove(&token) else { return };
        if let Some(doc) = self.docs.get_mut(&id) {
            doc.writes += 1;
        }
        self.wrote(id, version, text, result);
        self.settle_waiters();
    }

    /// A save is through: written, found already on disk, or failed.
    fn wrote(&mut self, id: DocId, version: u64, text: String, result: Result<(), String>) {
        if let Some(doc) = self.docs.get_mut(&id) {
            match result {
                Ok(()) => {
                    doc.base = Some(text);
                    doc.error = None;
                    let path = doc.path.clone();
                    // Anything typed in the meantime has its own save scheduled.
                    if doc.version == version {
                        self.settled(id);
                    } else {
                        self.changed(id);
                    }
                    self.out.push(Effect::Broadcast(Event::Saved { path }));
                }
                Err(e) => {
                    doc.error = Some(e);
                    doc.save_at.get_or_insert(self.now + RETRY_MS);
                    self.stash_doc(id);
                    self.changed(id);
                }
            }
            self.save_finished(id);
        }
    }

    pub fn run_done(&mut self, token: Token, result: Result<Option<String>, String>) {
        let Some(Pending::Run { relocation }) = self.pending.remove(&token) else { return };
        let Some(r) = self.relocations.remove(&relocation) else { return };
        let from = r.op.path().to_string();
        if let Ok(to) = &result {
            for &id in &r.locked {
                let Some(doc) = self.docs.get_mut(&id) else { continue };
                let old = doc.path.clone();
                let stashed = doc.stashed;
                self.unstash(id);
                self.by_path.remove(&old);
                match to {
                    None => {
                        // Gone: nothing is saved back into it.
                        self.docs.remove(&id);
                    }
                    Some(to) => {
                        let doc = self.docs.get_mut(&id).unwrap();
                        doc.path = format!("{to}{}", &old[from.len()..]);
                        self.by_path.insert(doc.path.clone(), id);
                        if stashed {
                            self.stash_doc(id);
                        }
                    }
                }
            }
            self.out.push(Effect::Broadcast(Event::Relocated { from, to: to.clone() }));
        }
        for &id in &r.locked {
            if let Some(doc) = self.docs.get_mut(&id) {
                doc.locks -= 1;
                if doc.unsaved {
                    self.save(id);
                }
            }
        }
        self.update_attention();
        self.reply(r.request, Reply::Relocated(result));
        self.settle_waiters();
    }

    // --- inside ------------------------------------------------------------

    fn opened(&mut self, id: DocId, result: Result<String, String>) {
        let Some(doc) = self.docs.get_mut(&id) else { return };
        let waiting = std::mem::take(&mut doc.opening);
        match result {
            // An edit or a recovered stash may have come first.
            Ok(text) if doc.text.is_none() => {
                doc.text = Some(normalize_newlines(&text));
                doc.base = Some(text);
                self.changed(id);
            }
            Ok(_) => {}
            Err(e) if self.docs[&id].text.is_none() => {
                let doc = self.docs.get_mut(&id).unwrap();
                for (request, client) in waiting {
                    doc.clients.remove(&client);
                    self.out.push(Effect::Reply { request, reply: Reply::OpenFailed(e.clone()) });
                }
                self.evict(None);
                return;
            }
            Err(_) => {}
        }
        let doc = &self.docs[&id];
        for (request, _) in waiting {
            let reply = Reply::Opened { text: doc.text.clone().unwrap(), version: doc.version, state: doc.state.clone() };
            self.out.push(Effect::Reply { request, reply });
        }
        let path = doc.path.clone();
        self.evict(Some(&path));
    }

    fn accept(&mut self, id: DocId, text: String, updates: Vec<Update>) {
        let now = self.now;
        let doc = self.docs.get_mut(&id).unwrap();
        let version = doc.version;
        doc.text = Some(text);
        doc.version += updates.len() as u64;
        doc.history.extend(updates.iter().cloned());
        while doc.history.len() > MAX_HISTORY {
            doc.history.pop_front();
        }
        doc.unsaved = true;
        doc.save_at = Some(now + SAVE_DELAY_MS);
        doc.deadline_at.get_or_insert(now + SAVE_DEADLINE_MS);
        doc.rescue_at.get_or_insert(now + RESCUE_MS);
        let path = doc.path.clone();
        self.out.push(Effect::Broadcast(Event::Updates { path, version, updates }));
        self.changed(id);
    }

    /// The editors are brought up to what the file holds, as a change of the
    /// server's own, so they keep their place.
    fn set_text_from_disk(&mut self, id: DocId, fresh: &str) {
        let fresh = normalize_newlines(fresh);
        let doc = self.docs.get_mut(&id).unwrap();
        let Some(changes) = diff_changes(doc.text.as_deref().unwrap_or(""), &fresh) else { return };
        let version = doc.version;
        let update = Update { client_id: DISK_CLIENT.into(), changes };
        doc.text = Some(fresh);
        doc.version += 1;
        doc.history.push_back(update.clone());
        if doc.history.len() > MAX_HISTORY {
            doc.history.pop_front();
        }
        let path = doc.path.clone();
        self.out.push(Effect::Broadcast(Event::Updates { path, version, updates: vec![update] }));
    }

    fn save(&mut self, id: DocId) {
        let Some(doc) = self.docs.get_mut(&id) else { return };
        doc.save_at = None;
        doc.deadline_at = None;
        if doc.saving {
            doc.save_again = true;
            return;
        }
        if !doc.unsaved || doc.locks > 0 {
            return;
        }
        if doc.conflict {
            self.stash_doc(id);
            return;
        }
        doc.saving = true;
        let (version, text, path) = (doc.version, doc.text.clone().unwrap(), doc.path.clone());
        let token = self.token(Pending::CheckBeforeWrite { doc: id, version, text });
        self.out.push(Effect::Read { token, path, settled: false });
    }

    fn checked(&mut self, id: DocId, version: u64, text: String, on_disk: Option<String>) {
        let Some(doc) = self.docs.get_mut(&id) else { return };
        if let Some(on_disk) = &on_disk {
            if Some(on_disk) != doc.base.as_ref() && *on_disk != text {
                let theirs = on_disk.clone();
                self.start_conflict(id, theirs);
                self.save_finished(id);
                return;
            }
        }
        if on_disk.as_deref() == Some(text.as_str()) {
            // Already there: nothing to write.
            return self.wrote(id, version, text, Ok(()));
        }
        doc.writes += 1;
        let path = doc.path.clone();
        let token = self.token(Pending::Write { doc: id, version, text: text.clone() });
        self.out.push(Effect::Write { token, path, text });
    }

    fn save_finished(&mut self, id: DocId) {
        let Some(doc) = self.docs.get_mut(&id) else { return };
        doc.saving = false;
        if std::mem::take(&mut doc.save_again) {
            self.save(id);
        }
        let doc = &mut self.docs.get_mut(&id).unwrap();
        if !doc.saving && std::mem::take(&mut doc.refresh_waiting) {
            self.refresh_doc(id);
        }
    }

    fn refresh_doc(&mut self, id: DocId) {
        let doc = self.docs.get_mut(&id).unwrap();
        if doc.saving {
            doc.refresh_waiting = true;
            return;
        }
        let (writes, path) = (doc.writes, doc.path.clone());
        let token = self.token(Pending::Refresh { doc: id, writes, attempt: 1 });
        self.out.push(Effect::Read { token, path, settled: true });
    }

    fn refreshed(&mut self, id: DocId, writes: u64, attempt: u32, fresh: Option<String>) {
        let Some(doc) = self.docs.get_mut(&id) else { return };
        // Read while we were writing: it may be the text from before, and
        // taking that would undo the user's last edits. Look again.
        if doc.writes != writes || doc.saving {
            if attempt < MAX_REFRESH_ATTEMPTS {
                if doc.saving {
                    doc.refresh_waiting = true;
                } else {
                    let (writes, path) = (doc.writes, doc.path.clone());
                    let token = self.token(Pending::Refresh { doc: id, writes, attempt: attempt + 1 });
                    self.out.push(Effect::Read { token, path, settled: true });
                }
            }
            return;
        }
        let Some(fresh) = fresh else { return };
        if Some(&fresh) == doc.base.as_ref() {
            if doc.conflict {
                self.end_conflict(id);
            }
            return;
        }
        if !doc.unsaved {
            doc.base = Some(fresh.clone());
            self.set_text_from_disk(id, &fresh);
            self.changed(id);
            return;
        }
        if normalize_newlines(&fresh) == *doc.text.as_ref().unwrap() {
            doc.base = Some(fresh);
            self.settled(id);
            return;
        }
        self.start_conflict(id, fresh);
    }

    fn start_conflict(&mut self, id: DocId, theirs: String) {
        let doc = self.docs.get_mut(&id).unwrap();
        doc.conflict = true;
        doc.theirs = Some(theirs);
        doc.error = None;
        self.stash_doc(id);
        self.changed(id);
    }

    fn end_conflict(&mut self, id: DocId) {
        let doc = self.docs.get_mut(&id).unwrap();
        doc.conflict = false;
        doc.theirs = None;
        self.changed(id);
        self.save(id);
    }

    /// The file holds everything.
    fn settled(&mut self, id: DocId) {
        let doc = self.docs.get_mut(&id).unwrap();
        doc.save_at = None;
        doc.deadline_at = None;
        doc.rescue_at = None;
        doc.rescued = None;
        doc.unsaved = false;
        doc.conflict = false;
        doc.theirs = None;
        doc.error = None;
        self.unstash(id);
        self.changed(id);
    }

    fn stash_doc(&mut self, id: DocId) -> bool {
        let doc = self.docs.get_mut(&id).unwrap();
        let Some(text) = doc.text.as_deref() else { return false };
        // Without the base if there's no room for both: it only serves to
        // tell whether the file changed in between, and without it we ask.
        let ok = self.stash.put(&doc.path, doc.base.as_deref(), text) || self.stash.put(&doc.path, None, text);
        if ok {
            doc.stashed = true;
        }
        ok
    }

    fn unstash(&mut self, id: DocId) {
        let doc = self.docs.get_mut(&id).unwrap();
        if std::mem::take(&mut doc.stashed) {
            self.stash.remove(&doc.path);
        }
    }

    /// Answers whoever waits for files to be saved: renames waiting to run,
    /// and the app waiting to quit.
    fn settle_waiters(&mut self) {
        // A file is as saved as it gets when nothing is under way and either
        // nothing is unsaved or it can't be saved without the user.
        let quiet = |d: &Doc| !d.saving && (!d.unsaved || d.conflict || d.error.is_some());

        let ready: Vec<u64> = self
            .relocations
            .iter()
            .filter(|(_, r)| !r.running && self.under(r.op.path()).iter().all(|id| quiet(&self.docs[id])))
            .map(|(id, _)| *id)
            .collect();
        for rid in ready {
            let path = self.relocations[&rid].op.path().to_string();
            let locked = self.under(&path);
            for id in &locked {
                self.docs.get_mut(id).unwrap().locks += 1;
            }
            let r = self.relocations.get_mut(&rid).unwrap();
            r.locked = locked;
            r.running = true;
            let op = r.op.clone();
            let token = self.token(Pending::Run { relocation: rid });
            self.out.push(Effect::Run { token, op });
        }

        let now = self.now;
        let mut answers = Vec::new();
        for wait in std::mem::take(&mut self.exits) {
            let docs: Vec<DocId> = match &wait.flush {
                Some(path) => self.under(path),
                None => self.docs.keys().copied().collect(),
            };
            if !docs.iter().all(|id| quiet(&self.docs[id])) && wait.deadline > now {
                self.exits.push(wait);
                continue;
            }
            let unsaved: Vec<DocId> = docs.into_iter().filter(|id| self.docs[id].unsaved).collect();
            let safe = match wait.flush {
                Some(_) => unsaved.is_empty(),
                // Quitting: what isn't saved goes to the stash.
                None => unsaved.into_iter().fold(true, |safe, id| self.stash_doc(id) && safe),
            };
            answers.push((wait.request, safe));
        }
        for (request, safe) in answers {
            self.reply(request, Reply::Done(safe));
        }
    }

    fn changed(&mut self, id: DocId) {
        let doc = self.docs.get_mut(&id).unwrap();
        let state = DocState {
            loaded: doc.text.is_some(),
            unsaved: doc.unsaved,
            conflict: doc.conflict,
            error: doc.error.clone(),
        };
        if state != doc.state {
            doc.state = state.clone();
            let path = doc.path.clone();
            self.out.push(Effect::Broadcast(Event::State { path, state }));
        }
        self.update_attention();
    }

    fn update_attention(&mut self) {
        let mut paths: Vec<String> =
            self.docs.values().filter(|d| d.conflict || d.error.is_some()).map(|d| d.path.clone()).collect();
        paths.sort();
        if paths != self.attention {
            self.attention = paths.clone();
            self.out.push(Effect::Broadcast(Event::Attention { paths }));
        }
    }

    /// Forgets the least recently used files nobody shows and nothing is
    /// unsaved in.
    fn evict(&mut self, keep: Option<&str>) {
        let mut idle: Vec<(u64, DocId)> = self
            .docs
            .iter()
            .filter(|(_, d)| {
                d.clients.is_empty()
                    && !d.unsaved
                    && !d.saving
                    && d.locks == 0
                    && d.opening.is_empty()
                    && Some(d.path.as_str()) != keep
            })
            .map(|(id, d)| (d.used, *id))
            .collect();
        if idle.len() <= MAX_IDLE_DOCS {
            return;
        }
        idle.sort();
        let excess = idle.len() - MAX_IDLE_DOCS;
        for (_, id) in idle.into_iter().take(excess) {
            if let Some(doc) = self.docs.remove(&id) {
                self.by_path.remove(&doc.path);
            }
        }
        self.pending.retain(|_, p| match p {
            Pending::Refresh { doc, .. } => self.docs.contains_key(doc),
            _ => true,
        });
    }

    fn doc_for(&mut self, path: &str) -> DocId {
        if let Some(&id) = self.by_path.get(path) {
            return id;
        }
        let id = self.next_id;
        self.next_id += 1;
        self.docs.insert(
            id,
            Doc {
                path: path.to_string(),
                base: None,
                text: None,
                version: 0,
                history: VecDeque::new(),
                unsaved: false,
                conflict: false,
                theirs: None,
                error: None,
                locks: 0,
                saving: false,
                save_again: false,
                writes: 0,
                refresh_waiting: false,
                save_at: None,
                deadline_at: None,
                rescue_at: None,
                rescued: None,
                clients: HashSet::new(),
                opening: Vec::new(),
                stashed: false,
                used: 0,
                state: NOT_LOADED,
            },
        );
        self.by_path.insert(path.to_string(), id);
        id
    }

    fn loaded(&self, path: &str) -> Option<DocId> {
        self.by_path.get(path).copied().filter(|id| self.docs[id].text.is_some())
    }

    fn under(&self, path: &str) -> Vec<DocId> {
        self.docs.iter().filter(|(_, d)| is_under(&d.path, path)).map(|(id, _)| *id).collect()
    }

    fn token(&mut self, pending: Pending) -> Token {
        let token = self.next_id;
        self.next_id += 1;
        self.pending.insert(token, pending);
        token
    }

    fn reply(&mut self, request: RequestId, reply: Reply) {
        self.out.push(Effect::Reply { request, reply });
    }

    // --- for the tests -----------------------------------------------------

    #[cfg(test)]
    pub fn state(&self, path: &str) -> DocState {
        self.by_path.get(path).map(|id| self.docs[id].state.clone()).unwrap_or(NOT_LOADED)
    }

    pub fn attention(&self) -> &[String] {
        &self.attention
    }

    #[cfg(test)]
    pub fn version(&self, path: &str) -> Option<u64> {
        self.by_path.get(path).map(|id| self.docs[id].version)
    }

    #[cfg(test)]
    pub fn text(&self, path: &str) -> Option<String> {
        self.by_path.get(path).and_then(|id| self.docs[id].text.clone())
    }
}
