//! PowerPoint 页码轮询 + 屏幕感知哈希（识图兜底）

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowOpts {
    /// off | ppt | vision | auto
    pub mode: String,
    /// 每页 aHash（64bit hex），可空
    pub page_hashes: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowSlideEvent {
    /// 0-based 提词页（与 PPT 页按序映射）
    pub index: u32,
    pub source: String,
    /// 1-based PPT 页码（若有）
    pub ppt_index: Option<u32>,
    pub score: Option<f64>,
}

pub struct FollowState {
    pub running: AtomicBool,
    pub mode: Mutex<String>,
    pub page_hashes: Mutex<Vec<u64>>,
}

impl FollowState {
    pub fn new() -> Self {
        Self {
            running: AtomicBool::new(false),
            mode: Mutex::new("off".into()),
            page_hashes: Mutex::new(Vec::new()),
        }
    }
}

fn parse_hash(s: &str) -> Option<u64> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    u64::from_str_radix(t, 16).ok()
}

pub fn start_follow(app: AppHandle, state: Arc<FollowState>, opts: FollowOpts) {
    stop_follow(&state);
    let mode = opts.mode.trim().to_lowercase();
    if mode == "off" || mode.is_empty() {
        return;
    }
    {
        let mut m = state.mode.lock().unwrap_or_else(|e| e.into_inner());
        *m = mode.clone();
        let mut hashes = state.page_hashes.lock().unwrap_or_else(|e| e.into_inner());
        *hashes = opts
            .page_hashes
            .iter()
            .map(|s| parse_hash(s).unwrap_or(0))
            .collect();
    }
    state.running.store(true, Ordering::SeqCst);
    let st = Arc::clone(&state);
    thread::spawn(move || follow_loop(app, st));
}

pub fn stop_follow(state: &FollowState) {
    state.running.store(false, Ordering::SeqCst);
    thread::sleep(Duration::from_millis(30));
}

fn follow_loop(app: AppHandle, state: Arc<FollowState>) {
    let mut last_emit: Option<u32> = None;
    let mut pending: Option<(u32, String, Option<u32>, Option<f64>)> = None;
    let mut pending_hits: u32 = 0;

    while state.running.load(Ordering::SeqCst) {
        let mode = state
            .mode
            .lock()
            .map(|m| m.clone())
            .unwrap_or_else(|_| "off".into());

        let mut candidate: Option<(u32, String, Option<u32>, Option<f64>)> = None;

        let want_ppt = mode == "ppt" || mode == "auto";
        let want_vision = mode == "vision" || mode == "auto";

        if want_ppt {
            if let Some(ppt_1based) = query_ppt_slide_index() {
                if ppt_1based >= 1 {
                    candidate = Some((ppt_1based - 1, "ppt".into(), Some(ppt_1based), None));
                }
            }
        }

        if candidate.is_none() && want_vision {
            let hashes = state
                .page_hashes
                .lock()
                .map(|h| h.clone())
                .unwrap_or_default();
            if hashes.iter().any(|&h| h != 0) {
                if let Some(screen) = capture_primary_ahash() {
                    if let Some((idx, score)) = best_hash_match(screen, &hashes) {
                        if score >= 0.82 {
                            candidate = Some((idx, "vision".into(), None, Some(score)));
                        }
                    }
                }
            }
        }

        if let Some(c) = candidate {
            if pending.as_ref().map(|p| p.0 == c.0 && p.1 == c.1) == Some(true) {
                pending_hits += 1;
            } else {
                pending = Some(c);
                pending_hits = 1;
            }
            // PPT COM 较慢：1 次即切；识图需连续 2 帧一致
            let need = if pending.as_ref().map(|p| p.1.as_str()) == Some("ppt") {
                1
            } else {
                2
            };
            if pending_hits >= need {
                if let Some((idx, source, ppt, score)) = pending.take() {
                    if last_emit != Some(idx) {
                        last_emit = Some(idx);
                        let _ = app.emit(
                            "medprompt-follow-slide",
                            FollowSlideEvent {
                                index: idx,
                                source,
                                ppt_index: ppt,
                                score,
                            },
                        );
                    }
                    pending_hits = 0;
                }
            }
        } else {
            pending = None;
            pending_hits = 0;
        }

        // PPT 走 PowerShell COM，不宜过高频
        let sleep_ms = if mode == "vision" { 120 } else { 220 };
        thread::sleep(Duration::from_millis(sleep_ms));
    }
}

fn best_hash_match(screen: u64, hashes: &[u64]) -> Option<(u32, f64)> {
    let mut best_i = 0u32;
    let mut best_score = -1.0f64;
    for (i, &h) in hashes.iter().enumerate() {
        if h == 0 {
            continue;
        }
        let score = hash_similarity(screen, h);
        if score > best_score {
            best_score = score;
            best_i = i as u32;
        }
    }
    if best_score < 0.0 {
        None
    } else {
        Some((best_i, best_score))
    }
}

fn hash_similarity(a: u64, b: u64) -> f64 {
    let dist = (a ^ b).count_ones();
    1.0 - (dist as f64 / 64.0)
}

/// PowerPoint COM：当前放映窗口的 CurrentShowPosition（1-based）
#[cfg(windows)]
pub fn query_ppt_slide_index() -> Option<u32> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let script = r#"
$ErrorActionPreference='Stop'
try {
  $p=[Runtime.InteropServices.Marshal]::GetActiveObject('PowerPoint.Application')
  if ($p.SlideShowWindows.Count -lt 1) { '' } else { [string]$p.SlideShowWindows.Item(1).View.CurrentShowPosition }
} catch { '' }
"#;
    let output = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() {
        return None;
    }
    text.parse::<u32>().ok().filter(|&n| n >= 1)
}

#[cfg(not(windows))]
pub fn query_ppt_slide_index() -> Option<u32> {
    None
}

/// 主显示器 ROI aHash（64bit）
#[cfg(windows)]
pub fn capture_primary_ahash() -> Option<u64> {
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS,
        HGDIOBJ, SRCCOPY,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

    unsafe {
        let w = GetSystemMetrics(SM_CXSCREEN);
        let h = GetSystemMetrics(SM_CYSCREEN);
        if w <= 0 || h <= 0 {
            return None;
        }
        // 取中心 70% 区域，减少任务栏/提词窗边缘干扰
        let rw = ((w as f64) * 0.7) as i32;
        let rh = ((h as f64) * 0.7) as i32;
        let rx = (w - rw) / 2;
        let ry = (h - rh) / 2;

        let hdc = GetDC(None);
        if hdc.is_invalid() {
            return None;
        }
        let mem = CreateCompatibleDC(Some(hdc));
        if mem.is_invalid() {
            ReleaseDC(None, hdc);
            return None;
        }
        let bmp = CreateCompatibleBitmap(hdc, rw, rh);
        if bmp.is_invalid() {
            let _ = DeleteDC(mem);
            ReleaseDC(None, hdc);
            return None;
        }
        let old = SelectObject(mem, HGDIOBJ(bmp.0));
        let blit_ok = BitBlt(mem, 0, 0, rw, rh, Some(hdc), rx, ry, SRCCOPY).is_ok();
        if !blit_ok {
            let _ = SelectObject(mem, old);
            let _ = DeleteObject(HGDIOBJ(bmp.0));
            let _ = DeleteDC(mem);
            ReleaseDC(None, hdc);
            return None;
        }

        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: rw,
                biHeight: -rh, // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: 0, // BI_RGB
                biSizeImage: 0,
                biXPelsPerMeter: 0,
                biYPelsPerMeter: 0,
                biClrUsed: 0,
                biClrImportant: 0,
            },
            bmiColors: [Default::default()],
        };
        let mut buf = vec![0u8; (rw * rh * 4) as usize];
        let got = GetDIBits(
            mem,
            bmp,
            0,
            rh as u32,
            Some(buf.as_mut_ptr() as *mut _),
            &mut bmi,
            DIB_RGB_COLORS,
        );
        let _ = SelectObject(mem, old);
        let _ = DeleteObject(HGDIOBJ(bmp.0));
        let _ = DeleteDC(mem);
        ReleaseDC(None, hdc);
        if got == 0 {
            return None;
        }
        Some(ahash_from_bgra(&buf, rw as usize, rh as usize))
    }
}

#[cfg(not(windows))]
pub fn capture_primary_ahash() -> Option<u64> {
    None
}

fn ahash_from_bgra(buf: &[u8], w: usize, h: usize) -> u64 {
    const N: usize = 8;
    let mut grid = [0f64; N * N];
    for gy in 0..N {
        for gx in 0..N {
            let x0 = gx * w / N;
            let x1 = ((gx + 1) * w / N).max(x0 + 1);
            let y0 = gy * h / N;
            let y1 = ((gy + 1) * h / N).max(y0 + 1);
            let mut sum = 0f64;
            let mut count = 0f64;
            for y in y0..y1 {
                for x in x0..x1 {
                    let i = (y * w + x) * 4;
                    if i + 2 < buf.len() {
                        let b = buf[i] as f64;
                        let g = buf[i + 1] as f64;
                        let r = buf[i + 2] as f64;
                        sum += 0.299 * r + 0.587 * g + 0.114 * b;
                        count += 1.0;
                    }
                }
            }
            grid[gy * N + gx] = if count > 0.0 { sum / count } else { 0.0 };
        }
    }
    let mean = grid.iter().sum::<f64>() / (N * N) as f64;
    let mut hash = 0u64;
    for (i, v) in grid.iter().enumerate() {
        if *v >= mean {
            hash |= 1u64 << i;
        }
    }
    hash
}

pub fn format_hash(h: u64) -> String {
    format!("{:016x}", h)
}
