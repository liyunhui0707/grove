//! Date/city derivatives, separate from originals and portable-copy exports.
use crate::catalog::Result;
use serde::{Deserialize, Serialize};
use std::io::Read;

pub const MAX_INPUT_BYTES: u64 = 32 * 1024 * 1024;
pub const MAX_CROPPED_JPEG_BYTES: u64 = 50_000_000;
pub const MAX_PIXELS: u64 = 24_000_000;
/// Integer pixel edges in the EXIF-oriented source, measured from its top left.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Crop {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub city: String,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub crops: std::collections::BTreeMap<String, Crop>,
    #[serde(skip)]
    pub photo_crop: Option<Crop>,
    // Journal format 8 predates fixed ratios and adaptive JPEG compression.
    #[serde(skip)]
    pub legacy_crop: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub jpeg_only: bool,
    // Absent in existing jobs, where city is the fixed caption for the batch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub city_overrides: Option<std::collections::BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub date_overrides: std::collections::BTreeMap<String, String>,
    // Resolved by for_photo; an empty override omits the date even with a batch fallback.
    #[serde(skip)]
    pub photo_date: Option<String>,
    pub fallback_date: Option<String>,
    pub font: String,
    pub size_percent: f64,
    pub color: String,
    pub opacity: f64,
    pub margin_percent: f64,
    pub shadow: bool,
    #[serde(default)]
    pub output_max_edge: Option<u32>,
    #[serde(default = "default_jpeg_quality")]
    pub jpeg_quality: u8,
}
fn default_jpeg_quality() -> u8 {
    92
}
impl Default for Options {
    fn default() -> Self {
        Self {
            city: String::new(),
            crops: Default::default(),
            photo_crop: None,
            legacy_crop: false,
            jpeg_only: false,
            city_overrides: None,
            date_overrides: Default::default(),
            photo_date: None,
            fallback_date: None,
            font: "sans".into(),
            size_percent: 2.0,
            color: "#FFFFFF".into(),
            opacity: 0.88,
            margin_percent: 2.5,
            shadow: true,
            output_max_edge: None,
            jpeg_quality: default_jpeg_quality(),
        }
    }
}
fn valid_city(city: &str) -> bool {
    city.chars().count() <= 32
        && !city
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
}
impl Options {
    pub fn for_photo(&self, id: &str) -> Self {
        let mut o = self.clone();
        o.photo_crop = std::mem::take(&mut o.crops).remove(id);
        o.photo_date = std::mem::take(&mut o.date_overrides).remove(id);
        if let Some(overrides) = o.city_overrides.take() {
            if let Some(city) = overrides.get(id) {
                o.city = city.clone();
            } else {
                o.city.clear();
                o.city_overrides = Some(Default::default());
            }
        }
        o
    }

    pub fn frame(&self, width: u32, height: u32) -> Result<Crop> {
        let crop = self.photo_crop.unwrap_or(Crop {
            x: 0,
            y: 0,
            width,
            height,
        });
        if crop.width == 0
            || crop.height == 0
            || crop.x.checked_add(crop.width).is_none_or(|v| v > width)
            || crop.y.checked_add(crop.height).is_none_or(|v| v > height)
        {
            return Err("裁剪框超出照片范围，请重新框选".into());
        }
        if self.fixed_crop() {
            let (w, h) = (u64::from(crop.width), u64::from(crop.height));
            if w * 2 != h * 3 && w * 3 != h * 2 {
                return Err("裁剪比例须为横向 3∶2 或纵向 2∶3".into());
            }
        }
        Ok(crop)
    }

    pub fn fixed_crop(&self) -> bool {
        self.photo_crop.is_some() && !self.legacy_crop
    }

    pub fn frame_dimensions(&self, frame: Crop, max: Option<u32>) -> (u32, u32) {
        // A multiple of three on the long side keeps both edges integer pixels.
        let edge = if self.fixed_crop() {
            max.map(|n| n / 3 * 3)
        } else {
            max
        };
        output_dimensions(frame.width, frame.height, edge)
    }

    pub fn normalized(&self) -> Result<Self> {
        let mut o = self.clone();
        if !matches!(o.output_max_edge, None | Some(2048 | 4096))
            || ![80, 92, 98].contains(&o.jpeg_quality)
        {
            return Err("导出尺寸或JPEG质量无效".into());
        }
        o.city = o.city.trim().to_string();
        if !valid_city(&o.city)
            || o.city_overrides
                .as_ref()
                .is_some_and(|cities| cities.values().any(|city| !valid_city(city.trim())))
        {
            return Err("城市限32个字符，不含换行或控制字符".into());
        }
        if !["sans", "serif"].contains(&o.font.as_str())
            || !o.size_percent.is_finite()
            || !(0.8..=5.0).contains(&o.size_percent)
            || !o.opacity.is_finite()
            || !(0.15..=1.0).contains(&o.opacity)
            || !o.margin_percent.is_finite()
            || !(0.5..=8.0).contains(&o.margin_percent)
        {
            return Err("水印字体、字号、透明度或边距无效".into());
        }
        if o.color.len() != 7
            || !o.color.starts_with('#')
            || !o.color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
        {
            return Err("水印颜色无效".into());
        }
        if o.date_overrides
            .values()
            .chain(o.photo_date.iter())
            .any(|s| !s.is_empty() && !valid_date(s))
        {
            return Err("单张水印日期必须留空或填写有效的 YYYY-MM-DD".into());
        }
        o.fallback_date = o.fallback_date.filter(|s| !s.is_empty());
        if o.fallback_date.as_deref().is_some_and(|s| !valid_date(s)) {
            return Err("备用日期必须为有效的YYYY-MM-DD，不会自动使用文件时间".into());
        }
        Ok(o)
    }
}
/// Preserve aspect ratio, round to the nearest pixel, and never enlarge.
pub fn output_dimensions(width: u32, height: u32, max: Option<u32>) -> (u32, u32) {
    let long = width.max(height);
    let edge = max.unwrap_or(long).min(long);
    if long == 0 || edge == long {
        return (width, height);
    }
    let scale = |n: u32| {
        ((u64::from(n) * u64::from(edge) + u64::from(long / 2)) / u64::from(long)).max(1) as u32
    };
    (scale(width), scale(height))
}
pub fn valid_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10
        || b[4] != b'-'
        || b[7] != b'-'
        || b.iter()
            .enumerate()
            .any(|(i, c)| i != 4 && i != 7 && !c.is_ascii_digit())
    {
        return false;
    }
    let year = s[..4].parse::<u32>().unwrap_or(0);
    let month = s[5..7].parse::<u32>().unwrap_or(0);
    let day = s[8..].parse::<u32>().unwrap_or(0);
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if year.is_multiple_of(400) || (year.is_multiple_of(4) && !year.is_multiple_of(100)) {
                29
            } else {
                28
            }
        }
        _ => 0,
    };
    (1..=9999).contains(&year) && day > 0 && day <= days
}
pub fn exif_date(s: &str) -> Option<String> {
    let s = s.trim_matches('\0').trim();
    let b = s.as_bytes();
    if b.len() != 19
        || b[4] != b':'
        || b[7] != b':'
        || b[10] != b' '
        || b[13] != b':'
        || b[16] != b':'
        || !b
            .iter()
            .enumerate()
            .all(|(i, c)| [4, 7, 10, 13, 16].contains(&i) || c.is_ascii_digit())
    {
        return None;
    }
    let date = s[..10].replace(':', "-");
    if !valid_date(&date)
        || s[11..13].parse::<u8>().ok()? > 23
        || s[14..16].parse::<u8>().ok()? > 59
        || s[17..19].parse::<u8>().ok()? > 59
    {
        return None;
    }
    Some(date)
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub width: u32,
    pub height: u32,
    pub date: Option<String>,
    pub date_source: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detected_city: Option<String>,
    pub source_profile: Option<String>,
    pub warning: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderInfo {
    pub source: Info,
    pub output_width: u32,
    pub output_height: u32,
    pub bounds: Option<Bounds>,
    pub font_size: f64,
}
pub struct Rendered {
    pub jpeg: Vec<u8>,
    pub info: RenderInfo,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub data_url: String,
    pub info: RenderInfo,
    pub can_export: bool,
    pub export_width: u32,
    pub export_height: u32,
}
pub fn read_input(file: std::fs::File) -> Result<Vec<u8>> {
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    if size == 0 || size > MAX_INPUT_BYTES {
        return Err("首版水印限单张32MiB以内".into());
    }
    // Reserve once from the already-open file. Repeated geometric growth of
    // Take<File>'s generic read buffer can retain hundreds of MiB in a batch.
    // The extra byte detects growth without allocating another large buffer.
    let mut bytes = Vec::with_capacity(size as usize + 1);
    file.take(size + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 != size {
        return Err("照片在读取时发生变化，请重新核对".into());
    }
    Ok(bytes)
}
pub fn caption(
    width: u32,
    height: u32,
    date: Option<String>,
    profile: Option<String>,
    o: &Options,
) -> Result<Info> {
    if width == 0
        || height == 0
        || width.max(height) > 12000
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        return Err("首版水印限2400万像素、最长边12000px".into());
    }
    let (date, date_source) = match (&o.photo_date, date) {
        (Some(d), _) if d.is_empty() => (None, "omitted"),
        (Some(d), _) => (Some(d.clone()), "override"),
        (None, Some(d)) => (Some(d), "exif"),
        (None, None) => (
            o.fallback_date.clone(),
            if o.fallback_date.is_some() {
                "manual"
            } else {
                "missing"
            },
        ),
    };
    let text = match (&date, o.city.is_empty()) {
        (Some(d), false) => format!("{d} {}", o.city),
        (Some(d), true) => d.clone(),
        (None, _) => o.city.clone(),
    };
    Ok(Info {
        width,
        height,
        date,
        date_source: date_source.into(),
        text,
        detected_city: None,
        source_profile: profile,
        warning: None,
    })
}
#[cfg(target_os = "macos")]
mod cities;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub(crate) mod movie;
#[cfg(target_os = "macos")]
pub use macos::{inspect, render, render_planned};
#[cfg(not(target_os = "macos"))]
pub fn inspect(_: &[u8], _: &Options) -> Result<Info> {
    Err("此平台水印渲染尚未验证".into())
}
#[cfg(not(target_os = "macos"))]
pub fn render(_: &[u8], _: &Options, _: Option<u32>) -> Result<Rendered> {
    Err("此平台水印渲染尚未验证".into())
}

#[cfg(not(target_os = "macos"))]
pub fn render_planned(_: &[u8], _: &Options, _: &Info) -> Result<Rendered> {
    Err("此平台水印渲染尚未验证".into())
}

#[cfg(test)]
pub(crate) mod tests;
