//! The document server against a fake disk and a fake clock. The first
//! group is the TypeScript store's test suite (src/lib/documentStore.test.ts)
//! carried over case by case; the rest covers what's new: several windows on
//! one file.

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

use serde_json::json;

use super::core::*;
use super::text::diff_changes;

const A: &str = "/w/a.md";

#[derive(Default)]
struct MemStash {
    items: BTreeMap<String, (Option<String>, String)>,
    /// Longest text it takes; anything longer doesn't fit.
    capacity: Option<usize>,
}

#[derive(Clone, Default)]
struct SharedStash(Rc<RefCell<MemStash>>);

impl StashStore for SharedStash {
    fn put(&mut self, path: &str, base: Option<&str>, text: &str) -> bool {
        let mut s = self.0.borrow_mut();
        let size = text.len() + base.map_or(0, str::len);
        if s.capacity.is_some_and(|c| size > c) {
            return false;
        }
        s.items.insert(path.into(), (base.map(Into::into), text.into()));
        true
    }
    fn remove(&mut self, path: &str) {
        self.0.borrow_mut().items.remove(path);
    }
    fn list(&self) -> Vec<Stashed> {
        let s = self.0.borrow();
        s.items.iter().map(|(p, (b, t))| Stashed { path: p.clone(), base: b.clone(), text: t.clone() }).collect()
    }
}

impl SharedStash {
    fn len(&self) -> usize {
        self.0.borrow().items.len()
    }
}

/// The disk, the clock and the windows around one server.
struct World {
    server: DocServer<SharedStash>,
    stash: SharedStash,
    now: Ms,
    files: BTreeMap<String, String>,
    /// Every text written, in order.
    writes: Vec<String>,
    write_ms: Ms,
    failing: bool,
    /// Settled reads (refreshes, discards) wait here instead of answering.
    hold_settled_reads: bool,
    held_reads: Vec<(Token, String)>,
    /// File operations wait here until `finish_run`.
    hold_runs: bool,
    held_runs: Vec<(Token, FsOp)>,
    /// Writes under way: when they land, and what.
    in_flight: Vec<(Ms, Token, String, String)>,
    events: Vec<Event>,
    replies: HashMap<RequestId, Reply>,
    next_request: RequestId,
}

impl World {
    fn new() -> World {
        let stash = SharedStash::default();
        let mut world = World {
            server: DocServer::new(stash.clone()),
            stash,
            now: 0,
            files: BTreeMap::new(),
            writes: Vec::new(),
            write_ms: 0,
            failing: false,
            hold_settled_reads: false,
            held_reads: Vec::new(),
            hold_runs: false,
            held_runs: Vec::new(),
            in_flight: Vec::new(),
            events: Vec::new(),
            replies: HashMap::new(),
            next_request: 1,
        };
        world.files.insert(A.into(), "one".into());
        world
    }

    /// A new launch: a fresh server over the same disk and stash.
    fn restart(&mut self) {
        self.server = DocServer::new(self.stash.clone());
        self.in_flight.clear();
        self.held_reads.clear();
    }

    fn read(&self, path: &str) -> Result<String, String> {
        self.files.get(path).cloned().ok_or_else(|| "not found".into())
    }

    /// Carries out what the server asked for until it asks for nothing more.
    fn pump(&mut self) {
        loop {
            let effects = self.server.take_effects();
            if effects.is_empty() {
                return;
            }
            for effect in effects {
                match effect {
                    Effect::Read { token, path, settled } => {
                        if settled && self.hold_settled_reads {
                            self.held_reads.push((token, path));
                        } else {
                            let result = self.read(&path);
                            self.server.read_done(token, result);
                        }
                    }
                    Effect::Write { token, path, text } => {
                        if self.write_ms == 0 {
                            self.land_write(token, path, text);
                        } else {
                            self.in_flight.push((self.now + self.write_ms, token, path, text));
                        }
                    }
                    Effect::Run { token, op } => {
                        if self.hold_runs {
                            self.held_runs.push((token, op));
                        } else {
                            let result = self.run(&op);
                            self.server.run_done(token, result);
                        }
                    }
                    Effect::Broadcast(event) => self.events.push(event),
                    Effect::Reply { request, reply } => {
                        self.replies.insert(request, reply);
                    }
                }
            }
        }
    }

    fn land_write(&mut self, token: Token, path: String, text: String) {
        if self.failing {
            self.server.write_done(token, Err("disk full".into()));
        } else {
            self.files.insert(path, text.clone());
            self.writes.push(text);
            self.server.write_done(token, Ok(()));
        }
    }

    fn run(&mut self, op: &FsOp) -> Result<Option<String>, String> {
        let (from, to) = match op {
            FsOp::Rename { path, new_name } => {
                let parent = &path[..path.rfind('/').unwrap()];
                (path.clone(), Some(format!("{parent}/{new_name}")))
            }
            FsOp::Move { path, dest_dir } => (path.clone(), Some(format!("{dest_dir}{}", &path[path.rfind('/').unwrap()..]))),
            FsOp::Delete { path } => (path.clone(), None),
        };
        let inside: Vec<String> =
            self.files.keys().filter(|p| *p == &from || p.starts_with(&format!("{from}/"))).cloned().collect();
        if inside.is_empty() {
            return Err("not found".into());
        }
        for old in inside {
            let text = self.files.remove(&old).unwrap();
            if let Some(to) = &to {
                self.files.insert(format!("{to}{}", &old[from.len()..]), text);
            }
        }
        Ok(to)
    }

    fn finish_run(&mut self) {
        let (token, op) = self.held_runs.remove(0);
        let result = self.run(&op);
        self.server.run_done(token, result);
        self.pump();
    }

    fn release_reads(&mut self) {
        for (token, path) in std::mem::take(&mut self.held_reads) {
            let result = self.read(&path);
            self.server.read_done(token, result);
        }
        self.pump();
    }

    /// Lets `ms` pass: writes land and timers fire as their time comes.
    fn advance(&mut self, ms: Ms) {
        let target = self.now + ms;
        loop {
            let next_write = self.in_flight.iter().map(|w| w.0).min();
            let next = [next_write, self.server.next_deadline()].into_iter().flatten().min();
            match next {
                Some(t) if t <= target => {
                    self.now = self.now.max(t);
                    let (due, later): (Vec<_>, Vec<_>) =
                        std::mem::take(&mut self.in_flight).into_iter().partition(|w| w.0 <= self.now);
                    self.in_flight = later;
                    for (_, token, path, text) in due {
                        self.land_write(token, path, text);
                    }
                    self.server.tick(self.now);
                    self.pump();
                }
                _ => break,
            }
        }
        self.now = target;
        self.server.tick(self.now);
        self.pump();
    }

    fn request(&mut self) -> RequestId {
        self.next_request += 1;
        self.next_request
    }

    fn reply(&mut self, request: RequestId) -> Option<Reply> {
        self.replies.remove(&request)
    }

    // --- a window --------------------------------------------------------

    fn open(&mut self, client: &str, path: &str) -> Reply {
        let r = self.request();
        self.server.tick(self.now);
        self.server.open(r, client, path);
        self.pump();
        self.reply(r).expect("open answered")
    }

    fn version(&self, path: &str) -> u64 {
        self.server.version(path).expect("open")
    }

    /// A window in step with the server types until the text is `new`.
    fn edit(&mut self, client: &str, path: &str, new: &str) -> Reply {
        let current = self.server.text(path).expect("open");
        let changes = diff_changes(&current, new).expect("a change");
        let version = self.version(path);
        self.push(path, version, vec![Update { client_id: client.into(), changes }])
    }

    fn push(&mut self, path: &str, version: u64, updates: Vec<Update>) -> Reply {
        let r = self.request();
        self.server.tick(self.now);
        self.server.push(r, path, version, updates);
        self.pump();
        self.reply(r).unwrap()
    }

    fn close(&mut self, client: &str, path: &str) {
        self.server.tick(self.now);
        self.server.close(client, path);
        self.pump();
    }

    fn flush(&mut self) {
        self.server.flush();
        self.pump();
    }

    fn refresh(&mut self, path: &str) {
        self.server.refresh(path);
        self.pump();
    }

    fn exit(&mut self) -> RequestId {
        let r = self.request();
        self.server.tick(self.now);
        self.server.exit(r, self.now + 3000);
        self.pump();
        r
    }

    fn relocate(&mut self, op: FsOp) -> RequestId {
        let r = self.request();
        self.server.relocate(r, op);
        self.pump();
        r
    }

    fn state(&self, path: &str) -> DocState {
        self.server.state(path)
    }

    /// What reached the editors from disk, as texts.
    fn from_disk(&self) -> usize {
        self.events
            .iter()
            .filter(|e| matches!(e, Event::Updates { updates, .. } if updates.iter().any(|u| u.client_id == DISK_CLIENT)))
            .count()
    }
}

fn opened_text(reply: Reply) -> String {
    match reply {
        Reply::Opened { text, .. } => text,
        other => panic!("not opened: {other:?}"),
    }
}

// --- carried over from documentStore.test.ts -------------------------------

#[test]
fn saves_what_was_typed_right_before_switching_to_another_file() {
    let mut w = World::new();
    w.open("win", A);
    w.edit("win", A, "one two");
    w.close("win", A);
    assert_eq!(w.files[A], "one two");
}

#[test]
fn shows_unsaved_text_when_a_file_is_reopened_before_its_save_is_through() {
    let mut w = World::new();
    w.write_ms = 500;
    w.open("win", A);
    w.edit("win", A, "one two");
    w.close("win", A);
    assert_eq!(w.files[A], "one");
    assert_eq!(opened_text(w.open("win", A)), "one two");
    w.advance(1000);
    assert_eq!(w.server.text(A).unwrap(), "one two");
    assert!(!w.state(A).unsaved);
}

#[test]
fn saves_after_a_pause_and_regularly_while_typing_without_one() {
    let mut w = World::new();
    w.open("win", A);
    w.edit("win", A, "x");
    w.advance(SAVE_DELAY_MS);
    assert_eq!(w.files[A], "x");

    let mut ms = 0;
    while ms <= SAVE_DEADLINE_MS {
        w.edit("win", A, &format!("typing {ms}"));
        w.advance(100);
        ms += 100;
    }
    assert!(w.files[A].starts_with("typing"));
}

#[test]
fn never_lets_an_older_save_land_on_a_newer_one() {
    let mut w = World::new();
    w.open("win", A);
    w.write_ms = 1000;
    w.edit("win", A, "older");
    w.flush();
    w.advance(10);
    w.write_ms = 1;
    w.edit("win", A, "newer");
    w.flush();
    w.advance(5000);
    assert_eq!(w.writes, ["older", "newer"]);
    assert!(!w.state(A).unsaved);
}

#[test]
fn keeps_and_retries_text_whose_save_failed() {
    let mut w = World::new();
    w.open("win", A);
    w.failing = true;
    w.edit("win", A, "precious");
    w.close("win", A);
    assert!(w.state(A).unsaved);
    assert_eq!(w.state(A).error.as_deref(), Some("disk full"));
    assert_eq!(w.server.attention(), [A]);
    assert_eq!(w.server.text(A).unwrap(), "precious");
    assert_eq!(w.stash.len(), 1);

    w.failing = false;
    w.advance(RETRY_MS);
    assert_eq!(w.files[A], "precious");
    assert_eq!(w.state(A), DocState { loaded: true, unsaved: false, conflict: false, error: None });
    assert!(w.server.attention().is_empty());
    assert_eq!(w.stash.len(), 0);
}

#[test]
fn adopts_another_programs_change_only_when_nothing_is_unsaved() {
    let mut w = World::new();
    w.open("win", A);
    w.files.insert(A.into(), "theirs".into());
    w.refresh(A);
    assert_eq!(w.from_disk(), 1);
    assert_eq!(w.server.text(A).unwrap(), "theirs");

    w.edit("win", A, "mine");
    w.files.insert(A.into(), "theirs again".into());
    w.refresh(A);
    assert_eq!(w.from_disk(), 1);
    assert!(w.state(A).conflict);
    assert_eq!(w.server.text(A).unwrap(), "mine");
}

#[test]
fn doesnt_overwrite_a_change_it_hasnt_been_told_about_yet() {
    let mut w = World::new();
    w.open("win", A);
    w.files.insert(A.into(), "theirs".into());
    w.edit("win", A, "mine");
    w.advance(SAVE_DELAY_MS);
    assert_eq!(w.files[A], "theirs");
    assert!(w.state(A).conflict);

    w.server.keep_mine(A);
    w.pump();
    assert_eq!(w.files[A], "mine");
    assert!(!w.state(A).unsaved && !w.state(A).conflict);
}

#[test]
fn gives_up_unsaved_text_only_when_told_to_and_only_if_there_is_something_to_load() {
    let mut w = World::new();
    w.open("win", A);
    w.files.insert(A.into(), "theirs".into());
    w.edit("win", A, "mine");
    w.refresh(A);
    w.files.remove(A);
    let r = w.request();
    w.server.discard(r, A);
    w.pump();
    assert_eq!(w.reply(r), Some(Reply::Done(false)));
    assert_eq!(w.server.text(A).unwrap(), "mine");

    w.files.insert(A.into(), "theirs".into());
    let r = w.request();
    w.server.discard(r, A);
    w.pump();
    assert_eq!(w.reply(r), Some(Reply::Done(true)));
    assert_eq!(w.server.text(A).unwrap(), "theirs");
    assert_eq!(w.from_disk(), 1);
}

#[test]
fn ignores_a_read_that_was_overtaken_by_our_own_save() {
    let mut w = World::new();
    w.open("win", A);
    // open() refreshes an already loaded file only; this one was just read.
    w.hold_settled_reads = true;
    w.refresh(A);
    assert_eq!(w.held_reads.len(), 1);
    w.edit("win", A, "new text");
    w.flush();
    assert_eq!(w.files[A], "new text");
    // The read from before the save comes back with the old text.
    let (token, _) = w.held_reads.remove(0);
    w.hold_settled_reads = false;
    w.server.read_done(token, Ok("one".into()));
    w.pump();
    assert_eq!(w.from_disk(), 0);
    assert_eq!(w.server.text(A).unwrap(), "new text");
}

#[test]
fn takes_unsaved_text_along_when_the_file_or_its_folder_is_renamed() {
    let mut w = World::new();
    w.open("win", A);
    w.edit("win", A, "before");
    w.hold_runs = true;
    let r = w.relocate(FsOp::Move { path: "/w".into(), dest_dir: "/v".into() });
    assert_eq!(w.files[A], "before");
    w.edit("win", A, "typed during the rename");
    w.advance(SAVE_DELAY_MS * 2);
    // Fake disk: "/w" moved into "/v" lands at "/v/w"; rename the folder instead.
    w.held_runs[0].1 = FsOp::Rename { path: "/w".into(), new_name: "v".into() };
    w.finish_run();
    assert_eq!(w.reply(r), Some(Reply::Relocated(Ok(Some("/v".into())))));
    w.advance(SAVE_DELAY_MS);
    assert_eq!(w.files, BTreeMap::from([("/v/a.md".to_string(), "typed during the rename".to_string())]));

    w.edit("win", "/v/a.md", "and after");
    w.flush();
    assert_eq!(w.files, BTreeMap::from([("/v/a.md".to_string(), "and after".to_string())]));
}

#[test]
fn keeps_the_text_when_a_rename_fails_and_doesnt_bring_back_a_deleted_file() {
    let mut w = World::new();
    w.open("win", A);
    w.edit("win", A, "text");
    let r = w.relocate(FsOp::Rename { path: "/w/missing.md".into(), new_name: "x.md".into() });
    assert!(matches!(w.reply(r), Some(Reply::Relocated(Err(_)))));
    w.edit("win", A, "more text");
    w.flush();
    assert_eq!(w.files[A], "more text");

    let r = w.relocate(FsOp::Delete { path: A.into() });
    assert_eq!(w.reply(r), Some(Reply::Relocated(Ok(None))));
    assert!(w.events.contains(&Event::Relocated { from: A.into(), to: None }));
    // The window, still showing it for a moment, types and lets go.
    assert!(matches!(w.edit_after_delete(), Reply::Invalid(_)));
    w.close("win", A);
    w.advance(10_000);
    assert!(!w.files.contains_key(A));
}

impl World {
    fn edit_after_delete(&mut self) -> Reply {
        self.push(A, 99, vec![Update { client_id: "win".into(), changes: json!([[0, "x"]]) }])
    }
}

#[test]
fn saves_on_exit_and_stashes_what_it_cant_save_for_the_next_launch() {
    let mut w = World::new();
    w.open("win", A);
    w.edit("win", A, "last words");
    let r = w.exit();
    assert_eq!(w.reply(r), Some(Reply::Done(true)));
    assert_eq!(w.files[A], "last words");
    assert_eq!(w.stash.len(), 0);

    w.failing = true;
    w.edit("win", A, "unsaveable");
    let r = w.exit();
    w.advance(3000);
    assert_eq!(w.reply(r), Some(Reply::Done(true)));

    w.failing = false;
    w.restart();
    w.server.recover();
    w.pump();
    assert_eq!(w.files[A], "unsaveable");
    assert_eq!(w.stash.len(), 0);

    // With the disk hanging, quitting doesn't wait forever.
    w.events.clear();
    w.open("win", A);
    w.write_ms = 1_000_000_000;
    w.edit("win", A, "hanging");
    let r = w.exit();
    w.advance(5000);
    assert_eq!(w.reply(r), Some(Reply::Done(true)));
    assert_eq!(w.stash.len(), 1);
}

#[test]
fn refuses_to_exit_when_text_is_safe_nowhere() {
    let mut w = World::new();
    w.open("win", A);
    w.failing = true;
    w.stash.0.borrow_mut().capacity = Some(0);
    w.edit("win", A, "unsaveable");
    let r = w.exit();
    w.advance(3000);
    assert_eq!(w.reply(r), Some(Reply::Done(false)));
}

#[test]
fn asks_when_a_stashed_texts_file_changed_in_the_meantime() {
    let mut w = World::new();
    w.stash.clone().put(A, Some("zero"), "stashed");
    w.server.recover();
    w.pump();
    assert_eq!(w.files[A], "one");
    assert!(w.state(A).conflict);
    assert_eq!(w.server.text(A).unwrap(), "stashed");
}

// --- several windows ---------------------------------------------------------

#[test]
fn two_windows_typing_into_one_file_keep_both_edits() {
    let mut w = World::new();
    w.files.insert(A.into(), "ab".into());
    w.open("left", A);
    w.open("right", A);
    // Both start from version 0: "left" adds X at the front, "right" Y at the end.
    let left = Update { client_id: "left".into(), changes: json!([[0, "X"], 2]) };
    let right = Update { client_id: "right".into(), changes: json!([2, [0, "Y"]]) };
    assert_eq!(w.push(A, 0, vec![left.clone()]), Reply::Accepted);
    assert_eq!(w.push(A, 0, vec![right]), Reply::Rejected);

    // "right" fetches what it missed, rebases (CodeMirror's collab does this
    // in the window) and sends again.
    let r = w.request();
    w.server.missed(r, A, 0);
    w.pump();
    assert_eq!(w.reply(r), Some(Reply::Missed(Some(vec![left]))));
    let rebased = Update { client_id: "right".into(), changes: json!([3, [0, "Y"]]) };
    assert_eq!(w.push(A, 1, vec![rebased]), Reply::Accepted);
    assert_eq!(w.server.text(A).unwrap(), "XabY");
    w.flush();
    assert_eq!(w.files[A], "XabY");
}

#[test]
fn every_window_hears_every_change_with_its_version() {
    let mut w = World::new();
    w.open("left", A);
    w.open("right", A);
    w.edit("left", A, "one two");
    w.edit("right", A, "one two three");
    let versions: Vec<(u64, String)> = w
        .events
        .iter()
        .filter_map(|e| match e {
            Event::Updates { version, updates, .. } => Some((*version, updates[0].client_id.clone())),
            _ => None,
        })
        .collect();
    assert_eq!(versions, [(0, "left".to_string()), (1, "right".to_string())]);
}

#[test]
fn a_window_letting_go_doesnt_take_the_file_from_the_other() {
    let mut w = World::new();
    w.open("left", A);
    w.open("right", A);
    w.edit("left", A, "from left");
    w.server.client_gone("left");
    w.pump();
    assert_eq!(w.files[A], "from left");
    assert_eq!(w.edit("right", A, "from right"), Reply::Accepted);
}

#[test]
fn turns_away_a_change_that_doesnt_fit_the_text() {
    let mut w = World::new();
    w.open("win", A);
    let bad = Update { client_id: "win".into(), changes: json!([10]) };
    assert!(matches!(w.push(A, 0, vec![bad]), Reply::Invalid(_)));
    assert_eq!(w.server.text(A).unwrap(), "one");
}

#[test]
fn a_whole_text_replacement_becomes_one_change() {
    let mut w = World::new();
    w.files.insert("/w/t.csv".into(), "a,b\n1,2".into());
    w.open("win", "/w/t.csv");
    let r = w.request();
    w.server.replace(r, "win", "/w/t.csv", "a,b\n1,3");
    w.pump();
    assert_eq!(w.reply(r), Some(Reply::Accepted));
    assert!(w.events.iter().any(|e| matches!(e, Event::Updates { updates, .. } if updates[0].changes == json!([6, [1, "3"]]))));
    w.flush();
    assert_eq!(w.files["/w/t.csv"], "a,b\n1,3");
}

#[test]
fn opens_crlf_files_as_the_editor_sees_them_without_rewriting_them() {
    let mut w = World::new();
    w.files.insert(A.into(), "a\r\nb".into());
    assert_eq!(opened_text(w.open("win", A)), "a\nb");
    w.close("win", A);
    w.advance(10_000);
    assert_eq!(w.files[A], "a\r\nb");
    assert!(w.writes.is_empty());
}

#[test]
fn a_file_that_cant_be_read_isnt_opened() {
    let mut w = World::new();
    assert!(matches!(w.open("win", "/w/missing.md"), Reply::OpenFailed(_)));
    assert_eq!(w.state("/w/missing.md"), DocState { loaded: false, unsaved: false, conflict: false, error: None });
}

#[test]
fn copies_unsaved_text_to_the_stash_a_second_after_it_was_typed() {
    let mut w = World::new();
    w.open("win", A);
    w.write_ms = 10_000;
    w.edit("win", A, "one two");
    w.advance(RESCUE_MS);
    assert_eq!(w.stash.list()[0].text, "one two");
    assert_eq!(w.stash.list()[0].base.as_deref(), Some("one"));

    w.edit("win", A, "one two three");
    w.advance(RESCUE_MS);
    assert_eq!(w.stash.list()[0].text, "one two three");

    // Once the file holds it, the copy goes.
    w.write_ms = 0;
    w.advance(20_000);
    assert_eq!(w.files[A], "one two three");
    assert_eq!(w.stash.len(), 0);
}

#[test]
fn a_crash_after_the_rescue_copy_brings_the_text_back() {
    let mut w = World::new();
    w.open("win", A);
    w.write_ms = 10_000;
    w.edit("win", A, "nearly lost");
    w.advance(RESCUE_MS);
    // Killed before the save landed.
    w.write_ms = 0;
    w.restart();
    w.server.recover();
    w.pump();
    assert_eq!(w.files[A], "nearly lost");
}

#[test]
fn answers_a_flush_once_the_files_under_a_path_are_saved() {
    let mut w = World::new();
    w.files.insert("/x/b.md".into(), "b".into());
    w.open("win", A);
    w.open("win", "/x/b.md");
    w.write_ms = 500;
    w.edit("win", A, "a2");
    w.edit("win", "/x/b.md", "b2");
    let r = w.request();
    w.server.flush_wait(r, "/w", 3000);
    w.pump();
    assert_eq!(w.reply(r), None);
    w.advance(500);
    assert_eq!(w.reply(r), Some(Reply::Done(true)));
    assert_eq!(w.files[A], "a2");
}
