//! Independent recordings share the occurrence catalog with photos.
use crate::{AppState, catalog::Result, imaging};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

pub fn is_video(path: &Path) -> bool {
    path.extension().and_then(|s| s.to_str()).is_some_and(|s| {
        matches!(
            s.to_ascii_lowercase().as_str(),
            "mov" | "mp4" | "m4v" | "avi" | "mkv" | "webm" | "3gp"
        )
    })
}

pub type StillIndex = HashMap<String, PathBuf>;
fn stem(path: &Path) -> String {
    path.file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase()
}

pub fn stills(dir: &Path) -> Result<StillIndex> {
    let mut result = StillIndex::new();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map_err(|e| e.to_string())?.is_file() {
            continue;
        }
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()).is_some_and(|s| {
            matches!(
                s.to_ascii_lowercase().as_str(),
                "jpg" | "jpeg" | "heic" | "heif" | "png" | "webp"
            )
        }) {
            result.insert(stem(&path), path);
        }
    }
    Ok(result)
}

#[derive(PartialEq)]
pub enum Pair {
    Independent,
    Uncertain,
    Confirmed,
}
pub fn pairing(path: &Path, stills: &StillIndex) -> Pair {
    match stills.get(&stem(path)) {
        None => Pair::Independent,
        Some(photo)
            if crate::resources::export_motion(photo)
                .ok()
                .flatten()
                .as_deref()
                == Some(path) =>
        {
            Pair::Confirmed
        }
        Some(_) => Pair::Uncertain,
    }
}
pub fn check_export(path: &Path) -> Result<()> {
    if pairing(path, &stills(path.parent().ok_or("路径无效")?)?) == Pair::Confirmed {
        return Err("已确认配对的动态片段请随 Live Photo 导出".into());
    }
    Ok(())
}
fn authorized(state: &AppState, id: &str) -> Result<PathBuf> {
    let path = imaging::allowed_path(state, id)?;
    if !is_video(&path) {
        return Err("请选择录像".into());
    }
    Ok(path)
}
#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn grove_video_card(
        path: *const std::ffi::c_char,
        seconds: *mut f64,
        length: *mut usize,
    ) -> *mut u8;
    fn grove_video_free(pointer: *mut u8);
    fn grove_video_player(paths: *const std::ffi::c_char, index: usize);
    fn grove_video_close();
}
#[derive(serde::Serialize)]
pub struct Card {
    seconds: f64,
    poster: Option<String>,
}

#[tauri::command]
pub async fn video_card(id: String, state: tauri::State<'_, Arc<AppState>>) -> Result<Card> {
    let state = state.inner().clone();
    let permit = state
        .decode
        .clone()
        .acquire_owned()
        .await
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let path = authorized(&state, &id)?;
        #[cfg(target_os = "macos")]
        {
            use base64::Engine;
            use std::os::unix::ffi::OsStrExt;
            let path =
                std::ffi::CString::new(path.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
            let mut seconds = 0.;
            let mut len = 0;
            let data = unsafe { grove_video_card(path.as_ptr(), &mut seconds, &mut len) };
            let poster = if data.is_null() {
                None
            } else {
                let encoded = base64::engine::general_purpose::STANDARD
                    .encode(unsafe { std::slice::from_raw_parts(data, len) });
                unsafe { grove_video_free(data) };
                Some(format!("data:image/jpeg;base64,{encoded}"))
            };
            Ok(Card { seconds, poster })
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = path;
            Err("此平台尚未支持视频预览".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn play_videos(
    ids: Vec<String>,
    index: usize,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<()> {
    if index >= ids.len() {
        return Err("录像选择已变化".into());
    }
    let mut paths = Vec::with_capacity(ids.len());
    let mut start = 0;
    for (position, id) in ids.iter().enumerate() {
        match authorized(&state, id) {
            Ok(path) => {
                if position == index {
                    start = paths.len();
                }
                paths.push(path);
            }
            Err(error) if position == index => return Err(error),
            Err(_) => continue,
        }
    }
    #[cfg(target_os = "macos")]
    {
        let json = std::ffi::CString::new(serde_json::to_vec(&paths).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        unsafe { grove_video_player(json.as_ptr(), start) };
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = paths;
        Err("此平台尚未支持播放".into())
    }
}
#[tauri::command]
pub fn close_video_player() {
    #[cfg(target_os = "macos")]
    unsafe {
        grove_video_close()
    }
}
#[tauri::command]
pub fn reveal_video(id: String, state: tauri::State<'_, Arc<AppState>>) -> Result<()> {
    let path = authorized(&state, &id)?;
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open")
            .arg("-R")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("此平台尚未支持此操作".into())
    }
}
