use std::path::{Path, PathBuf};

/// What `brain [-n] [<folder>]` asks for.
#[derive(Debug, PartialEq)]
pub struct CliRequest {
    /// The folder, resolved (see resolve_cli_folder).
    pub folder: Option<String>,
    /// `-n` / `--new-window`: open it in a new window rather than in the
    /// window used last.
    pub new_window: bool,
}

pub fn parse_cli(args: &[String], cwd: &Path) -> CliRequest {
    let new_window = args.iter().any(|a| a == "-n" || a == "--new-window");
    let rest: Vec<String> = args.iter().filter(|a| !a.starts_with('-')).cloned().collect();
    CliRequest { folder: resolve_cli_folder(&rest, cwd), new_window }
}

/// Resolves the `brain <folder>` CLI argument (first non-flag arg) against
/// `cwd` into an absolute, existing-directory path. Returns `None` for
/// anything else — no arg, a path that doesn't exist, or a path that isn't
/// a directory — so a bad invocation is a silent no-op rather than an error
/// dialog or a crash.
pub fn resolve_cli_folder(args: &[String], cwd: &Path) -> Option<String> {
    let arg = args.iter().find(|a| !a.starts_with('-'))?;
    let candidate = if Path::new(arg).is_absolute() {
        PathBuf::from(arg)
    } else {
        cwd.join(arg)
    };
    let canonical = std::fs::canonicalize(&candidate).ok()?;
    if !canonical.is_dir() {
        return None;
    }
    Some(canonical.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("brain-cli-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn resolves_a_relative_arg_against_cwd() {
        let cwd = temp_dir("relative");
        fs::create_dir(cwd.join("notes")).unwrap();
        let resolved = resolve_cli_folder(&["notes".to_string()], &cwd).unwrap();
        assert_eq!(resolved, cwd.join("notes").canonicalize().unwrap().to_string_lossy());
        fs::remove_dir_all(&cwd).unwrap();
    }

    #[test]
    fn resolves_an_absolute_arg_ignoring_cwd() {
        let dir = temp_dir("absolute");
        let resolved = resolve_cli_folder(&[dir.to_string_lossy().to_string()], Path::new("/nonexistent")).unwrap();
        assert_eq!(resolved, dir.canonicalize().unwrap().to_string_lossy());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reads_the_new_window_flag_wherever_it_is() {
        let cwd = temp_dir("flag");
        fs::create_dir(cwd.join("notes")).unwrap();
        let notes = cwd.join("notes").canonicalize().unwrap().to_string_lossy().to_string();
        for args in [vec!["-n", "notes"], vec!["notes", "-n"], vec!["--new-window", "notes"]] {
            let args: Vec<String> = args.into_iter().map(String::from).collect();
            assert_eq!(parse_cli(&args, &cwd), CliRequest { folder: Some(notes.clone()), new_window: true });
        }
        assert_eq!(parse_cli(&["notes".into()], &cwd), CliRequest { folder: Some(notes), new_window: false });
        assert_eq!(parse_cli(&["-n".into()], &cwd), CliRequest { folder: None, new_window: true });
        fs::remove_dir_all(&cwd).unwrap();
    }

    #[test]
    fn returns_none_for_no_args() {
        assert_eq!(resolve_cli_folder(&[], &std::env::temp_dir()), None);
    }

    #[test]
    fn returns_none_for_a_nonexistent_path() {
        let cwd = temp_dir("missing");
        assert_eq!(resolve_cli_folder(&["nope".to_string()], &cwd), None);
        fs::remove_dir_all(&cwd).unwrap();
    }

    #[test]
    fn returns_none_for_a_file_not_a_directory() {
        let cwd = temp_dir("file");
        fs::write(cwd.join("note.md"), "x").unwrap();
        assert_eq!(resolve_cli_folder(&["note.md".to_string()], &cwd), None);
        fs::remove_dir_all(&cwd).unwrap();
    }
}
