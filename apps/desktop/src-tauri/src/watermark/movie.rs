// AVFoundation opens media by URL. Give it a private snapshot of the already
// authorized descriptor so replacements at the original path cannot change the input.
use super::{Info, Options, Preview, RenderInfo, caption, cities, valid_date};
use crate::{catalog::Result, exports::files};
use base64::Engine;
use std::{
    ffi::{CStr, CString, c_char, c_void},
    fs::File,
    io::{Read, Write},
    os::{fd::AsRawFd, unix::ffi::OsStrExt},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
unsafe extern "C" {
    fn fclonefileat(src: i32, dst: i32, name: *const c_char, flags: u32) -> i32;
    fn grove_movie_metadata(path: *const c_char) -> *mut c_char;
    fn grove_movie_render(
        path: *const c_char,
        output: *const c_char,
        style: *const c_char,
        preview: bool,
        check: extern "C" fn(*const c_void) -> bool,
        context: *const c_void,
    ) -> *mut c_char;
    fn grove_video_free(p: *mut u8);
}
fn string(p: *mut c_char) -> Result<String> {
    if p.is_null() {
        return Err("无法读取录像信息".into());
    }
    let s = unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned();
    unsafe { grove_video_free(p.cast()) };
    Ok(s)
}
extern "C" fn cancelled(context: *const c_void) -> bool {
    unsafe { &*context.cast::<AtomicBool>() }.load(Ordering::Relaxed)
}
pub struct Movie {
    dir: tempfile::TempDir,
    pub source: PathBuf,
}
impl Movie {
    pub fn snapshot(mut file: File, original: &Path, cancel: &AtomicBool) -> Result<Self> {
        let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
        let name = Path::new("source").with_extension(original.extension().unwrap_or_default());
        let source = dir.path().join(&name);
        let handle = File::open(dir.path()).map_err(|e| e.to_string())?;
        let leaf = CString::new(name.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
        if unsafe { fclonefileat(file.as_raw_fd(), handle.as_raw_fd(), leaf.as_ptr(), 0) } != 0 {
            let mut out = File::create_new(&source).map_err(|e| e.to_string())?;
            let mut buffer = vec![0; 256 * 1024];
            loop {
                files::cancelled(cancel)?;
                let count = file.read(&mut buffer).map_err(|e| e.to_string())?;
                if count == 0 {
                    break;
                }
                out.write_all(&buffer[..count]).map_err(|e| e.to_string())?;
            }
        }
        Ok(Self { dir, source })
    }
    fn path(&self) -> Result<CString> {
        CString::new(self.source.as_os_str().as_bytes()).map_err(|e| e.to_string())
    }
    pub fn inspect(&self, options: &Options) -> Result<Info> {
        let json = string(unsafe { grove_movie_metadata(self.path()?.as_ptr()) })?;
        let value: serde_json::Value = serde_json::from_str(&json).map_err(|e| e.to_string())?;
        if let Some(error) = value["error"].as_str() {
            return Err(error.into());
        }
        let mut effective = options.normalized()?;
        let city = value["lat"]
            .as_f64()
            .zip(value["lon"].as_f64())
            .and_then(|(lat, lon)| cities::nearby(lat, lon))
            .map(str::to_owned);
        if effective.city_overrides.is_some() {
            effective.city = city.clone().unwrap_or_default()
        }
        let mut info = caption(
            value["width"].as_u64().unwrap_or(0) as u32,
            value["height"].as_u64().unwrap_or(0) as u32,
            value["date"]
                .as_str()
                .filter(|s| valid_date(s))
                .map(str::to_owned),
            None,
            &effective,
        )?;
        info.detected_city = city;
        Ok(info)
    }
    pub fn render(
        &self,
        options: &Options,
        info: &Info,
        preview: bool,
        cancel: &AtomicBool,
    ) -> Result<(File, RenderInfo)> {
        let mut style = serde_json::to_value(options).map_err(|e| e.to_string())?;
        style["text"] = info.text.clone().into();
        style["width"] = info.width.into();
        style["height"] = info.height.into();
        let json = CString::new(style.to_string()).map_err(|e| e.to_string())?;
        let output = self
            .dir
            .path()
            .join(if preview { "poster.jpg" } else { "output.mp4" });
        let path = CString::new(output.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
        let error = unsafe {
            grove_movie_render(
                self.path()?.as_ptr(),
                path.as_ptr(),
                json.as_ptr(),
                preview,
                cancelled,
                (cancel as *const AtomicBool).cast(),
            )
        };
        if !error.is_null() {
            return Err(string(error)?);
        }
        Ok((
            File::open(output).map_err(|e| e.to_string())?,
            RenderInfo {
                source: info.clone(),
                output_width: info.width,
                output_height: info.height,
                bounds: None,
                font_size: 0.,
            },
        ))
    }
    pub fn preview(&self, options: &Options) -> Result<Preview> {
        let info = self.inspect(options)?;
        let (mut file, render) = self.render(options, &info, true, &AtomicBool::new(false))?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        Ok(Preview {
            can_export: true,
            export_width: info.width,
            export_height: info.height,
            data_url: format!(
                "data:image/jpeg;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            ),
            info: render,
        })
    }
}
