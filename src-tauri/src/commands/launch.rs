//! The color a window has before its page has drawn anything. The page knows
//! it (it depends on the OS appearance and the custom colors, which live in
//! localStorage), so it reports it here, and the next window starts in it
//! instead of flashing the toolkit's gray and the webview's white.

use tauri::window::Color;
use tauri::AppHandle;
use tauri_plugin_store::StoreExt;

const STORE_FILE: &str = "launch.json";
const BACKGROUND_KEY: &str = "background";

/// `#rrggbb`, the only form the page sends.
fn parse_color(hex: &str) -> Option<Color> {
    let digits = hex.strip_prefix('#')?;
    if digits.len() != 6 || !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let n = u32::from_str_radix(digits, 16).ok()?;
    Some(Color((n >> 16) as u8, (n >> 8) as u8, n as u8, 255))
}

/// The background the app had last, if it has run before.
pub fn window_background(app: &AppHandle) -> Option<Color> {
    let store = app.store(STORE_FILE).ok()?;
    parse_color(store.get(BACKGROUND_KEY)?.as_str()?)
}

#[tauri::command(async)]
pub fn set_window_background(app: AppHandle, color: String) -> Result<(), String> {
    if parse_color(&color).is_none() {
        return Err(format!("not a color: {color}"));
    }
    let store = app.store(STORE_FILE).map_err(|e| e.to_string())?;
    if store.get(BACKGROUND_KEY).is_some_and(|v| v.as_str() == Some(&color)) {
        return Ok(());
    }
    store.set(BACKGROUND_KEY, color);
    store.save().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_six_digit_hex() {
        assert_eq!(parse_color("#2f333a"), Some(Color(0x2f, 0x33, 0x3a, 255)));
        for bad in ["", "#fff", "2f333a", "#2f333g", "#+f333a", "rgb(1,2,3)"] {
            assert_eq!(parse_color(bad), None, "{bad:?}");
        }
    }
}
