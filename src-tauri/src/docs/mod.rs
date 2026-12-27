//! The document server: one owner of every open file's text, for all
//! windows. core.rs decides, driver.rs runs it, commands.rs is what the
//! windows call, stash.rs keeps unsaved text across launches.

pub mod commands;
pub mod core;
pub mod driver;
pub mod stash;
pub mod text;

#[cfg(test)]
mod tests;
