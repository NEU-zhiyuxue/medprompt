#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod follow;

use follow::{FollowOpts, FollowState};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, State,
    WebviewWindow,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

#[cfg(windows)]
use windows::Win32::Foundation::HWND;
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
};

#[derive(Clone, Copy)]
struct WindowGeom {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

struct AppState {
    hide_from_capture: Mutex<bool>,
    saved_geom: Mutex<Option<WindowGeom>>,
    follow: Arc<FollowState>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompactOpts {
    width: f64,
    height: f64,
    /// bottom-right | bottom-left | top-right | center
    anchor: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HotkeyBinding {
    action: String,
    shortcut: String,
}

fn default_hotkey_bindings() -> Vec<HotkeyBinding> {
    vec![
        HotkeyBinding {
            action: "prev".into(),
            shortcut: "Control+Alt+Shift+[".into(),
        },
        HotkeyBinding {
            action: "next".into(),
            shortcut: "Control+Alt+Shift+]".into(),
        },
        HotkeyBinding {
            action: "playPause".into(),
            shortcut: "Control+Alt+Space".into(),
        },
        HotkeyBinding {
            action: "reset".into(),
            shortcut: "Control+Alt+R".into(),
        },
        HotkeyBinding {
            action: "toggle".into(),
            shortcut: "Control+Alt+Shift+W".into(),
        },
        HotkeyBinding {
            action: "rewind".into(),
            shortcut: "Control+Alt+U".into(),
        },
        HotkeyBinding {
            action: "forward".into(),
            shortcut: "Control+Alt+J".into(),
        },
        HotkeyBinding {
            action: "speedUp".into(),
            shortcut: "Control+Alt+Shift+=".into(),
        },
        HotkeyBinding {
            action: "speedDown".into(),
            shortcut: "Control+Alt+Shift+-".into(),
        },
        HotkeyBinding {
            action: "fontUp".into(),
            shortcut: "Control+Alt+=".into(),
        },
        HotkeyBinding {
            action: "fontDown".into(),
            shortcut: "Control+Alt+-".into(),
        },
    ]
}

#[cfg(windows)]
fn apply_capture_protection(window: &WebviewWindow, enabled: bool) {
    if let Ok(hwnd) = window.hwnd() {
        let hwnd = HWND(hwnd.0);
        let affinity = if enabled {
            WDA_EXCLUDEFROMCAPTURE
        } else {
            WDA_NONE
        };
        let _ = unsafe { SetWindowDisplayAffinity(hwnd, affinity) };
    }
}

#[cfg(not(windows))]
fn apply_capture_protection(_window: &WebviewWindow, _enabled: bool) {}

#[tauri::command]
fn set_capture_protection(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<(), String> {
    *state
        .hide_from_capture
        .lock()
        .map_err(|e| e.to_string())? = enabled;
    if let Some(main) = app.get_webview_window("main") {
        apply_capture_protection(&main, enabled);
    }
    Ok(())
}

#[tauri::command]
fn set_main_always_on_top(app: AppHandle, enabled: bool) -> Result<(), String> {
    if let Some(main) = app.get_webview_window("main") {
        main.set_always_on_top(enabled)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 提词态：去系统边框 + 透明底；必须允许鼠标命中，否则点击会全部穿透
#[tauri::command]
fn set_prompting_chrome(app: AppHandle, enabled: bool) -> Result<(), String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "main window missing".to_string())?;
    // 任何提词态都禁止「忽略鼠标」，否则只能靠快捷键/Esc
    let _ = win.set_ignore_cursor_events(false);
    if enabled {
        let _ = win.set_resizable(true);
        let _ = win.set_decorations(false);
        let _ = win.set_shadow(false);
        // 必须真透明；任何非 0 RGB（即使 alpha=1）在 Windows 上常会画成不透明深蓝底
        let _ = win.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
        let _ = win.set_always_on_top(true);
    } else {
        let _ = win.set_resizable(true);
        let _ = win.set_decorations(true);
        let _ = win.set_shadow(true);
        let _ = win.set_background_color(Some(tauri::window::Color(244, 250, 252, 255)));
        let _ = win.set_always_on_top(false);
    }
    Ok(())
}

#[tauri::command]
fn get_capture_protection(state: State<'_, AppState>) -> bool {
    state
        .hide_from_capture
        .lock()
        .map(|v| *v)
        .unwrap_or(false)
}

/// 进入 PPT 汇报紧凑浮窗：缩小窗口并贴边，避免挡住幻灯片
#[tauri::command]
fn enter_compact_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    opts: CompactOpts,
) -> Result<(), String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "main window missing".to_string())?;

    let mut saved = state.saved_geom.lock().map_err(|e| e.to_string())?;
    if saved.is_none() {
        let pos = win.outer_position().map_err(|e| e.to_string())?;
        let size = win.outer_size().map_err(|e| e.to_string())?;
        let scale = win.scale_factor().unwrap_or(1.0);
        *saved = Some(WindowGeom {
            x: pos.x as f64 / scale,
            y: pos.y as f64 / scale,
            w: size.width as f64 / scale,
            h: size.height as f64 / scale,
        });
    }
    drop(saved);

    let w = opts.width.clamp(280.0, 1200.0);
    let h = opts.height.clamp(140.0, 800.0);

    win.set_min_size(Some(LogicalSize::new(260.0, 120.0)))
        .map_err(|e| e.to_string())?;
    win.set_size(LogicalSize::new(w, h))
        .map_err(|e| e.to_string())?;
    let _ = win.set_title("提词板");

    if let Ok(Some(monitor)) = win.current_monitor() {
        let screen = monitor.size();
        let scale = monitor.scale_factor();
        let margin = (16.0 * scale) as i32;
        let pw = (w * scale) as i32;
        let ph = (h * scale) as i32;
        let (x, y) = match opts.anchor.as_str() {
            "bottom-left" => (margin, screen.height as i32 - ph - margin * 3),
            "top-right" => (screen.width as i32 - pw - margin, margin * 2),
            "center" => (
                (screen.width as i32 - pw) / 2,
                (screen.height as i32 - ph) / 2,
            ),
            _ => (
                screen.width as i32 - pw - margin,
                screen.height as i32 - ph - margin * 3,
            ),
        };
        let _ = win.set_position(PhysicalPosition::new(x, y));
    } else {
        let _ = win.set_position(LogicalPosition::new(40.0, 40.0));
    }

    win.set_always_on_top(true)
        .map_err(|e| e.to_string())?;
    let _ = win.set_ignore_cursor_events(false);
    let _ = win.set_resizable(true);
    let _ = win.set_decorations(false);
    let _ = win.set_shadow(false);
    let _ = win.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    let _ = win.set_focus();
    Ok(())
}

#[tauri::command]
fn start_slide_follow(
    app: AppHandle,
    state: State<'_, AppState>,
    opts: FollowOpts,
) -> Result<(), String> {
    follow::start_follow(app, Arc::clone(&state.follow), opts);
    Ok(())
}

#[tauri::command]
fn stop_slide_follow(state: State<'_, AppState>) -> Result<(), String> {
    follow::stop_follow(&state.follow);
    Ok(())
}

#[tauri::command]
fn capture_screen_ahash() -> Result<String, String> {
    follow::capture_primary_ahash()
        .map(follow::format_hash)
        .ok_or_else(|| "截屏失败（仅支持 Windows）".into())
}

#[tauri::command]
fn query_ppt_slide() -> Option<u32> {
    follow::query_ppt_slide_index()
}

#[tauri::command]
fn leave_compact_mode(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "main window missing".to_string())?;

    let geom = state
        .saved_geom
        .lock()
        .map_err(|e| e.to_string())?
        .take();

    win.set_min_size(Some(LogicalSize::new(720.0, 420.0)))
        .map_err(|e| e.to_string())?;
    let _ = win.set_title("MedPrompt 提词器");
    let _ = win.set_always_on_top(false);
    let _ = win.set_decorations(true);
    let _ = win.set_shadow(true);
    // 编辑态恢复不透明底，避免编辑区“发灰”
    let _ = win.set_background_color(Some(tauri::window::Color(244, 250, 252, 255)));

    if let Some(g) = geom {
        let _ = win.set_size(LogicalSize::new(g.w.max(720.0), g.h.max(420.0)));
        let _ = win.set_position(LogicalPosition::new(g.x, g.y));
    } else {
        let _ = win.set_size(LogicalSize::new(1100.0, 720.0));
    }
    Ok(())
}

fn validate_shortcut(raw: &str) -> Result<Shortcut, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("快捷键不能为空".into());
    }
    let parts: Vec<&str> = trimmed
        .split('+')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if parts.len() < 2 {
        return Err(format!(
            "「{trimmed}」至少需要两个按键（修饰键 + 主键），例如 Control+Alt+Space"
        ));
    }
    let shortcut = Shortcut::from_str(trimmed).map_err(|e| e.to_string())?;
    if shortcut.mods == Modifiers::empty() {
        return Err(format!(
            "「{trimmed}」必须包含至少一个修饰键（Ctrl / Alt / Shift）"
        ));
    }
    // 避免单独修饰键被当成主键
    match shortcut.key {
        Code::ControlLeft
        | Code::ControlRight
        | Code::AltLeft
        | Code::AltRight
        | Code::ShiftLeft
        | Code::ShiftRight
        | Code::MetaLeft
        | Code::MetaRight => {
            return Err(format!("「{trimmed}」主键不能是修饰键"));
        }
        _ => {}
    }
    Ok(shortcut)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApplyHotkeysResult {
    /// 实际生效的绑定（冲突项已剔除为空）
    bindings: Vec<HotkeyBinding>,
    /// 因冲突 / 无效被置空的动作名
    cleared: Vec<String>,
}

fn register_bindings(app: &AppHandle, bindings: &[HotkeyBinding]) -> ApplyHotkeysResult {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();

    let mut seen_actions = HashSet::new();
    let mut seen_ids = HashMap::<u32, String>::new();
    let mut applied: Vec<HotkeyBinding> = Vec::new();
    let mut cleared: Vec<String> = Vec::new();

    for b in bindings {
        let action = b.action.trim().to_string();
        if action.is_empty() {
            continue;
        }
        if !seen_actions.insert(action.clone()) {
            cleared.push(action);
            continue;
        }

        let raw = b.shortcut.trim().to_string();
        if raw.is_empty() {
            applied.push(HotkeyBinding {
                action: action.clone(),
                shortcut: String::new(),
            });
            continue;
        }

        let shortcut = match validate_shortcut(&raw) {
            Ok(s) => s,
            Err(_) => {
                cleared.push(action.clone());
                applied.push(HotkeyBinding {
                    action: action.clone(),
                    shortcut: String::new(),
                });
                continue;
            }
        };

        if let Some(_other) = seen_ids.insert(shortcut.id(), action.clone()) {
            // 与本批其他动作冲突 → 本项置空，保留先注册的
            cleared.push(action.clone());
            applied.push(HotkeyBinding {
                action: action.clone(),
                shortcut: String::new(),
            });
            continue;
        }

        let register_one = |shortcut_raw: &str, action_name: &str| -> Result<(), String> {
            let app_handle = app.clone();
            let action_clone = action_name.to_string();
            gs.on_shortcut(shortcut_raw, move |_app, _sc, event| {
                if event.state == ShortcutState::Pressed {
                    let _ = app_handle.emit("medprompt-hotkey", action_clone.clone());
                }
            })
            .map_err(|e| e.to_string())
        };

        let mut ok = register_one(&raw, &action).is_ok();
        if !ok {
            let _ = gs.unregister(raw.as_str());
            ok = register_one(&raw, &action).is_ok();
        }

        if !ok {
            // 冲突或占用：该项置空，继续注册其余热键
            cleared.push(action.clone());
            seen_ids.remove(&shortcut.id());
            applied.push(HotkeyBinding {
                action: action.clone(),
                shortcut: String::new(),
            });
            continue;
        }

        applied.push(HotkeyBinding {
            action,
            shortcut: raw,
        });
    }

    ApplyHotkeysResult { bindings: applied, cleared }
}

#[tauri::command]
fn apply_hotkeys(app: AppHandle, bindings: Vec<HotkeyBinding>) -> ApplyHotkeysResult {
    register_bindings(&app, &bindings)
}

#[tauri::command]
fn get_default_hotkeys() -> Vec<HotkeyBinding> {
    default_hotkey_bindings()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(AppState {
            hide_from_capture: Mutex::new(false),
            saved_geom: Mutex::new(None),
            follow: Arc::new(FollowState::new()),
        })
        .invoke_handler(tauri::generate_handler![
            set_capture_protection,
            set_main_always_on_top,
            set_prompting_chrome,
            get_capture_protection,
            enter_compact_mode,
            leave_compact_mode,
            apply_hotkeys,
            get_default_hotkeys,
            start_slide_follow,
            stop_slide_follow,
            capture_screen_ahash,
            query_ppt_slide,
        ])
        .setup(|app| {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
            }
            let result = register_bindings(app.handle(), &default_hotkey_bindings());
            if !result.cleared.is_empty() {
                eprintln!(
                    "some default hotkeys cleared due to conflict: {:?}",
                    result.cleared
                );
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running MedPrompt");
}
