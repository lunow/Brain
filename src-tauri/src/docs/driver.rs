//! Runs the document server (core.rs): one thread owns it and hands it the
//! windows' requests, the clock and how its disk work went. The disk work
//! itself runs on threads of its own, so a slow or hanging disk (a network
//! share) holds up only the file it's about, never the server.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

use super::core::{DocServer, Effect, FsOp, Ms, Reply, RequestId, Update};
use super::stash::FileStash;
use crate::commands::{crud, files};

/// How long quitting waits for saves before stashing what's left.
const EXIT_WAIT_MS: Ms = 3000;
/// How long an operation that reads files itself (duplicating) waits for
/// their saves.
const FLUSH_WAIT_MS: Ms = 3000;

pub const EVENT: &str = "docs://event";

enum Msg {
    Open { client: String, path: String, reply: oneshot::Sender<Reply> },
    Close { client: String, path: String },
    ClientGone(String),
    Push { path: String, version: u64, updates: Vec<Update>, reply: oneshot::Sender<Reply> },
    Replace { client: String, path: String, text: String, reply: oneshot::Sender<Reply> },
    Missed { path: String, version: u64, reply: oneshot::Sender<Reply> },
    Refresh(Vec<String>),
    RefreshAll,
    KeepMine(String),
    Discard { path: String, reply: oneshot::Sender<Reply> },
    Relocate { op: FsOp, reply: oneshot::Sender<Reply> },
    FlushWait { path: String, reply: oneshot::Sender<Reply> },
    Exit { reply: oneshot::Sender<Reply> },
    Attention { reply: oneshot::Sender<Vec<String>> },
    Adopt { path: String, base: Option<String>, text: String },
    ReadDone(u64, Result<String, String>),
    WriteDone(u64, Result<(), String>),
    RunDone(u64, Result<Option<String>, String>),
}

/// The handle commands and the watcher talk to the server through.
#[derive(Clone)]
pub struct Docs {
    tx: Sender<Msg>,
}

impl Docs {
    /// Starts the server, taking up what the last run stashed.
    pub fn start(app: AppHandle, stash_dir: PathBuf) -> Docs {
        let (tx, rx) = mpsc::channel::<Msg>();
        let io = tx.clone();
        thread::Builder::new()
            .name("docs".into())
            .spawn(move || {
                let started = Instant::now();
                let now = || started.elapsed().as_millis() as Ms;
                let mut server = DocServer::new(FileStash::new(stash_dir));
                let mut waiting: HashMap<RequestId, oneshot::Sender<Reply>> = HashMap::new();
                let mut next_request: RequestId = 1;
                server.recover();
                loop {
                    let msg = match server.next_deadline() {
                        Some(at) => match rx.recv_timeout(Duration::from_millis(at.saturating_sub(now()))) {
                            Ok(msg) => Some(msg),
                            Err(RecvTimeoutError::Timeout) => None,
                            Err(RecvTimeoutError::Disconnected) => break,
                        },
                        None => match rx.recv() {
                            Ok(msg) => Some(msg),
                            Err(_) => break,
                        },
                    };
                    server.tick(now());
                    if let Some(msg) = msg {
                        let mut ask = |reply: oneshot::Sender<Reply>| {
                            next_request += 1;
                            waiting.insert(next_request, reply);
                            next_request
                        };
                        match msg {
                            Msg::Open { client, path, reply } => server.open(ask(reply), &client, &path),
                            Msg::Close { client, path } => server.close(&client, &path),
                            Msg::ClientGone(client) => server.client_gone(&client),
                            Msg::Push { path, version, updates, reply } => server.push(ask(reply), &path, version, updates),
                            Msg::Replace { client, path, text, reply } => server.replace(ask(reply), &client, &path, &text),
                            Msg::Missed { path, version, reply } => server.missed(ask(reply), &path, version),
                            Msg::Refresh(paths) => paths.iter().for_each(|p| server.refresh(p)),
                            Msg::RefreshAll => server.refresh_all(),
                            Msg::KeepMine(path) => server.keep_mine(&path),
                            Msg::Discard { path, reply } => server.discard(ask(reply), &path),
                            Msg::Relocate { op, reply } => server.relocate(ask(reply), op),
                            Msg::FlushWait { path, reply } => server.flush_wait(ask(reply), &path, now() + FLUSH_WAIT_MS),
                            Msg::Exit { reply } => server.exit(ask(reply), now() + EXIT_WAIT_MS),
                            Msg::Attention { reply } => {
                                let _ = reply.send(server.attention().to_vec());
                            }
                            Msg::Adopt { path, base, text } => server.adopt(&path, base, &text),
                            Msg::ReadDone(token, result) => server.read_done(token, result),
                            Msg::WriteDone(token, result) => server.write_done(token, result),
                            Msg::RunDone(token, result) => server.run_done(token, result),
                        }
                    }
                    for effect in server.take_effects() {
                        match effect {
                            Effect::Read { token, path, settled } => {
                                let io = io.clone();
                                thread::spawn(move || {
                                    let result = if settled { read_settled(&path) } else { files::read_file(path) };
                                    let _ = io.send(Msg::ReadDone(token, result));
                                });
                            }
                            Effect::Write { token, path, text } => {
                                let io = io.clone();
                                thread::spawn(move || {
                                    let result = files::write_atomically(&path, text.as_bytes());
                                    let _ = io.send(Msg::WriteDone(token, result));
                                });
                            }
                            Effect::Run { token, op } => {
                                let io = io.clone();
                                thread::spawn(move || {
                                    let _ = io.send(Msg::RunDone(token, run(op)));
                                });
                            }
                            Effect::Broadcast(event) => {
                                let _ = app.emit(EVENT, &event);
                            }
                            Effect::Reply { request, reply } => {
                                if let Some(waiter) = waiting.remove(&request) {
                                    let _ = waiter.send(reply);
                                }
                            }
                        }
                    }
                }
            })
            .expect("the document server's thread starts");
        Docs { tx }
    }

    fn send(&self, msg: Msg) {
        let _ = self.tx.send(msg);
    }

    async fn ask(&self, make: impl FnOnce(oneshot::Sender<Reply>) -> Msg) -> Result<Reply, String> {
        let (reply, answer) = oneshot::channel();
        self.send(make(reply));
        answer.await.map_err(|_| "the document server stopped".to_string())
    }

    pub async fn open(&self, client: String, path: String) -> Result<Reply, String> {
        self.ask(|reply| Msg::Open { client, path, reply }).await
    }
    pub fn close(&self, client: String, path: String) {
        self.send(Msg::Close { client, path });
    }
    pub fn client_gone(&self, client: String) {
        self.send(Msg::ClientGone(client));
    }
    pub async fn push(&self, path: String, version: u64, updates: Vec<Update>) -> Result<Reply, String> {
        self.ask(|reply| Msg::Push { path, version, updates, reply }).await
    }
    pub async fn replace(&self, client: String, path: String, text: String) -> Result<Reply, String> {
        self.ask(|reply| Msg::Replace { client, path, text, reply }).await
    }
    pub async fn missed(&self, path: String, version: u64) -> Result<Reply, String> {
        self.ask(|reply| Msg::Missed { path, version, reply }).await
    }
    pub fn refresh(&self, paths: Vec<String>) {
        self.send(Msg::Refresh(paths));
    }
    pub fn refresh_all(&self) {
        self.send(Msg::RefreshAll);
    }
    pub fn keep_mine(&self, path: String) {
        self.send(Msg::KeepMine(path));
    }
    pub async fn discard(&self, path: String) -> Result<Reply, String> {
        self.ask(|reply| Msg::Discard { path, reply }).await
    }
    pub async fn relocate(&self, op: FsOp) -> Result<Reply, String> {
        self.ask(|reply| Msg::Relocate { op, reply }).await
    }
    pub async fn flush_wait(&self, path: String) -> Result<Reply, String> {
        self.ask(|reply| Msg::FlushWait { path, reply }).await
    }
    pub async fn attention(&self) -> Vec<String> {
        let (reply, answer) = oneshot::channel();
        self.send(Msg::Attention { reply });
        answer.await.unwrap_or_default()
    }
    pub fn adopt(&self, path: String, base: Option<String>, text: String) {
        self.send(Msg::Adopt { path, base, text });
    }

    /// Quitting: saves, stashes what it can't, and returns once that's done
    /// (true if everything is safe). Blocks; call it off the main thread.
    pub fn exit_blocking(&self) -> bool {
        let (reply, answer) = oneshot::channel();
        self.send(Msg::Exit { reply });
        matches!(answer.blocking_recv(), Ok(Reply::Done(true)))
    }
}

/// A read that waits for another program to finish writing: most writers
/// empty the file and then fill it, and a watcher event can land in between.
/// Two identical reads a moment apart mean the write is done. Fails if the
/// file can't be read (an atomic save mid-rename, a deletion).
fn read_settled(path: &str) -> Result<String, String> {
    const SETTLE_DELAY: Duration = Duration::from_millis(150);
    const MAX_READS: usize = 6;
    let mut previous: Option<String> = None;
    for i in 0..MAX_READS {
        if i > 0 {
            thread::sleep(SETTLE_DELAY);
        }
        match files::read_file(path.to_string()) {
            Ok(current) => {
                if previous.as_deref() == Some(current.as_str()) {
                    return Ok(current);
                }
                previous = Some(current);
            }
            Err(_) => previous = None,
        }
    }
    previous.ok_or_else(|| "can't be read".into())
}

fn run(op: FsOp) -> Result<Option<String>, String> {
    match op {
        FsOp::Rename { path, new_name } => crud::rename_entry(path, new_name).map(Some),
        FsOp::Move { path, dest_dir } => crud::move_entry(path, dest_dir).map(Some),
        FsOp::Delete { path } => crud::delete_entry(path).map(|()| None),
    }
}
