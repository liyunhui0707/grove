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
/// Only standalone recordings can be moved without a companion manifest.
pub fn check_trash(path: &Path) -> Result<()> {
    let basename = stem(path);
    let filename = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    for entry in fs::read_dir(path.parent().ok_or("视频路径无效")?).map_err(|e| e.to_string())?
    {
        let sibling = entry.map_err(|e| e.to_string())?.path();
        let key = stem(&sibling);
        if key != basename && key != filename {
            continue;
        }
        let ext = sibling
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        if ext == "xmp"
            || (key == basename
                && (matches!(
                    ext.as_str(),
                    "jpg" | "jpeg" | "png" | "webp" | "heif" | "heic"
                ) || crate::resources::is_raw_extension(&ext)))
        {
            return Err("发现同名照片、RAW 或 XMP，请核对关联文件后再处理视频".into());
        }
    }
    if crate::resources::movie_matches(path, None) {
        return Err("视频含 Live Photo 配对标识，请保留关联的视频和照片".into());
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
    fn grove_movie_creation_time(path: *const std::ffi::c_char) -> *mut std::ffi::c_char;
    fn grove_video_free(pointer: *mut u8);
    fn grove_video_player(
        paths: *const std::ffi::c_char,
        index: usize,
        session: *const std::ffi::c_char,
        auto_advance: bool,
        context: *mut std::ffi::c_void,
        event: extern "C" fn(*mut std::ffi::c_void, *const std::ffi::c_char, i32),
    );
    fn grove_video_rated(
        session: *const std::ffi::c_char,
        id: *const std::ffi::c_char,
        rating: i32,
        advance: bool,
        next: *const std::ffi::c_char,
    );
    fn grove_video_close();
}
pub fn capture_time(path: &Path) -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        use std::{
            ffi::{CStr, CString},
            os::unix::ffi::OsStrExt,
        };
        let path = CString::new(path.as_os_str().as_bytes()).ok()?;
        unsafe {
            let raw = grove_movie_creation_time(path.as_ptr());
            if raw.is_null() {
                return None;
            }
            let value = CStr::from_ptr(raw).to_str().ok().map(str::to_owned);
            grove_video_free(raw.cast());
            value
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        None
    }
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
#[derive(serde::Serialize, Clone)]
pub struct PlayerEvent {
    id: String,
    action: &'static str,
    rating: Option<i32>,
}
#[cfg(target_os = "macos")]
extern "C" fn player_event(
    context: *mut std::ffi::c_void,
    id: *const std::ffi::c_char,
    value: i32,
) {
    let channel = context.cast::<tauri::ipc::Channel<PlayerEvent>>();
    // The native window owns this channel until its single close notification.
    if id.is_null() {
        drop(unsafe { Box::from_raw(channel) });
        return;
    }
    let id = unsafe { std::ffi::CStr::from_ptr(id) }
        .to_string_lossy()
        .into_owned();
    let _ = unsafe { &*channel }.send(PlayerEvent {
        id,
        action: match value {
            -5 => "closed",
            -2 => "select",
            -3 => "advanceOn",
            -4 => "advanceOff",
            _ => "rate",
        },
        rating: (value >= 0).then_some(value),
    });
}
#[tauri::command]
pub fn player_rated(
    session: String,
    id: String,
    rating: Option<i32>,
    advance: bool,
    next: Option<String>,
) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let session = std::ffi::CString::new(session).map_err(|e| e.to_string())?;
        let id = std::ffi::CString::new(id).map_err(|e| e.to_string())?;
        let next = next
            .map(std::ffi::CString::new)
            .transpose()
            .map_err(|e| e.to_string())?;
        unsafe {
            grove_video_rated(
                session.as_ptr(),
                id.as_ptr(),
                rating.unwrap_or(-1),
                advance,
                next.as_ref().map_or(std::ptr::null(), |id| id.as_ptr()),
            );
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn play_videos(
    ids: Vec<String>,
    session: String,
    on_event: tauri::ipc::Channel<PlayerEvent>,
    auto_advance: bool,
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
                paths.push(serde_json::json!({"id":id,"path":path}));
            }
            Err(error) if position == index => return Err(error),
            Err(_) => continue,
        }
    }
    #[cfg(target_os = "macos")]
    {
        let json = std::ffi::CString::new(serde_json::to_vec(&paths).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        let session = std::ffi::CString::new(session).map_err(|e| e.to_string())?;
        let context = Box::into_raw(Box::new(on_event)).cast();
        unsafe {
            grove_video_player(
                json.as_ptr(),
                start,
                session.as_ptr(),
                auto_advance,
                context,
                player_event,
            )
        };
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
