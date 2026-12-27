//! Text in the shape the editors see it, and CodeMirror changes applied to it.
//!
//! CodeMirror reads "\r\n", "\r" and "\n" all as one line break and counts
//! positions in UTF-16 code units. The server's copy of a document is kept
//! the same way (line breaks normalized to "\n"), so a change a window sends
//! means the same thing here as it did in that window's editor.

use serde_json::{json, Value};

/// The text as an editor holds it: every line break a single "\n".
pub fn normalize_newlines(text: &str) -> String {
    if !text.contains('\r') {
        return text.to_string();
    }
    text.replace("\r\n", "\n").replace('\r', "\n")
}

/// Applies a change in CodeMirror's `ChangeSet.toJSON()` form: a list whose
/// entries are either a number (that many units kept) or an array
/// `[deleted, ...inserted lines]` (that many units replaced by the lines,
/// joined with "\n"). The change must cover the whole text.
pub fn apply_changes(text: &str, changes: &Value) -> Result<String, String> {
    let parts = changes.as_array().ok_or("a change must be a list")?;
    let src: Vec<u16> = text.encode_utf16().collect();
    let mut out: Vec<u16> = Vec::with_capacity(src.len() + 16);
    let mut pos = 0usize;
    for part in parts {
        if let Some(keep) = part.as_u64() {
            let end = pos + keep as usize;
            if end > src.len() {
                return Err("change runs past the end of the text".into());
            }
            out.extend_from_slice(&src[pos..end]);
            pos = end;
        } else if let Some(section) = part.as_array() {
            let deleted = section.first().and_then(Value::as_u64).ok_or("a replacement needs a length")? as usize;
            if pos + deleted > src.len() {
                return Err("change runs past the end of the text".into());
            }
            pos += deleted;
            for (i, line) in section[1..].iter().enumerate() {
                let line = line.as_str().ok_or("inserted lines must be strings")?;
                if i > 0 {
                    out.push(b'\n' as u16);
                }
                out.extend(line.encode_utf16());
            }
        } else {
            return Err("a change part must be a number or a list".into());
        }
    }
    if pos != src.len() {
        return Err("change doesn't cover the whole text".into());
    }
    String::from_utf16(&out).map_err(|_| "change splits a character".to_string())
}

/// The smallest single replacement turning `old` into `new`, as a change
/// `apply_changes` (and CodeMirror's `ChangeSet.fromJSON`) takes, or None
/// when they're the same. Only the differing middle is replaced, so an
/// editor maps its caret and scroll position through untouched text; one
/// replacing everything would send it back to the top.
pub fn diff_changes(old: &str, new: &str) -> Option<Value> {
    if old == new {
        return None;
    }
    let a: Vec<u16> = old.encode_utf16().collect();
    let b: Vec<u16> = new.encode_utf16().collect();
    let max = a.len().min(b.len());

    let mut prefix = 0;
    while prefix < max && a[prefix] == b[prefix] {
        prefix += 1;
    }
    if prefix > 0 && is_high_surrogate(a[prefix - 1]) {
        prefix -= 1;
    }
    let mut suffix = 0;
    while suffix < max - prefix && a[a.len() - 1 - suffix] == b[b.len() - 1 - suffix] {
        suffix += 1;
    }
    if suffix > 0 && is_low_surrogate(a[a.len() - suffix]) {
        suffix -= 1;
    }

    let inserted = String::from_utf16_lossy(&b[prefix..b.len() - suffix]);
    let mut section = vec![json!(a.len() - prefix - suffix)];
    if !inserted.is_empty() {
        section.extend(inserted.split('\n').map(|line| json!(line)));
    }
    let mut parts = Vec::new();
    if prefix > 0 {
        parts.push(json!(prefix));
    }
    parts.push(Value::Array(section));
    if suffix > 0 {
        parts.push(json!(suffix));
    }
    Some(Value::Array(parts))
}

fn is_high_surrogate(unit: u16) -> bool {
    (0xd800..=0xdbff).contains(&unit)
}

fn is_low_surrogate(unit: u16) -> bool {
    (0xdc00..=0xdfff).contains(&unit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn applies_codemirror_changes() {
        // "hello world" -> "hello, brave\nnew world": keep 5, insert, keep 6.
        let change = json!([5, [0, ", brave", "new"], 6]);
        assert_eq!(apply_changes("hello world", &change).unwrap(), "hello, brave\nnew world");
        // Delete only.
        assert_eq!(apply_changes("abcdef", &json!([1, [3], 2])).unwrap(), "aef");
    }

    #[test]
    fn counts_positions_like_the_editor() {
        // "😀" is two UTF-16 units; "ä" is one.
        assert_eq!(apply_changes("😀ä!", &json!([3, [1, "?"]])).unwrap(), "😀ä?");
    }

    #[test]
    fn refuses_changes_that_dont_fit() {
        assert!(apply_changes("abc", &json!([2])).is_err());
        assert!(apply_changes("abc", &json!([4])).is_err());
        assert!(apply_changes("abc", &json!(["x"])).is_err());
        // Splitting a surrogate pair would leave half a character.
        assert!(apply_changes("😀", &json!([1, [1]])).is_err());
    }

    #[test]
    fn diffs_only_the_middle_and_round_trips() {
        for (old, new) in [
            ("one two three", "one 2 three"),
            ("", "new"),
            ("gone", ""),
            ("a\nb\nc", "a\nB\nb\nc"),
            ("x😀y", "x😁y"),
            ("same", "same!"),
            ("b\nc\n", "a\nb\nc\n"),
            ("old text", "entirely different"),
            ("x\nx\nx\n", "x\nx\n"),
        ] {
            let change = diff_changes(old, new).unwrap();
            assert_eq!(apply_changes(old, &change).unwrap(), new, "{old:?} -> {new:?}");
        }
        assert_eq!(diff_changes("one two three", "one 2 three").unwrap(), json!([4, [3, "2"], 6]));
        assert_eq!(diff_changes("same", "same"), None);
    }

    #[test]
    fn never_splits_a_surrogate_pair() {
        // 😀 and 😁 share their high surrogate: the boundary must not fall
        // between the halves, or a lone surrogate would be left behind.
        assert_eq!(diff_changes("hi 😀 there", "hi 😁 there").unwrap(), json!([3, [2, "😁"], 6]));
    }

    #[test]
    fn normalizes_every_kind_of_line_break() {
        assert_eq!(normalize_newlines("a\r\nb\rc\nd"), "a\nb\nc\nd");
    }
}
