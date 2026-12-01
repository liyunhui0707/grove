use crate::catalog::Result;
use image::{Rgb, RgbImage};
use std::{fs, path::Path};

// Original procedural landscapes, not downloaded photographs. Files are generated outside Git.
pub fn generate(root: &Path) -> Result<()> {
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    for index in 0..24 {
        let ext = match index {
            20 => "png",
            21 => "webp",
            _ => "jpg",
        };
        let file = root.join(format!("山海_{:02}.{ext}", index + 1));
        if file.exists() {
            continue;
        }
        let (w, h) = if index % 5 == 0 {
            (960, 1280)
        } else {
            (1440, 960)
        };
        let palettes = [
            ([178., 199., 196.], [232., 216., 182.], [46., 83., 79.]),
            ([165., 183., 205.], [231., 215., 202.], [58., 78., 106.]),
            ([220., 191., 158.], [243., 224., 187.], [111., 114., 77.]),
            ([187., 191., 180.], [231., 221., 199.], [59., 86., 77.]),
        ];
        let (sky, sand, dark) = palettes[index % 4];
        let phase = index as f32 * 0.61;
        let img = RgbImage::from_fn(w, h, |x, y| {
            let fx = x as f32 / w as f32;
            let fy = y as f32 / h as f32;
            let horizon = 0.48 + 0.06 * (phase + fx * 4.).sin();
            let hill1 = horizon - 0.12 * (fx * 8. + phase).sin() - 0.06 * (fx * 19. + phase).cos();
            let hill2 = 0.64 + 0.08 * (fx * 9. + phase + 1.).sin();
            let hill3 = 0.85 + 0.09 * (fx * 5. + phase).sin();
            let grain = ((x * 1973 + y * 9277 + index as u32 * 26699) % 127) as f32 / 127. - 0.5;
            let sun = ((fx - 0.72).powi(2) + (fy - 0.23).powi(2)).sqrt();
            let mut c = sky.map(|v| v + (1. - fy) * 17.);
            if sun < 0.053 {
                c = [246., 232., 199.];
            }
            if fy > hill1 {
                c = std::array::from_fn(|i| sky[i] * 0.40 + dark[i] * 0.60 + 22.);
            }
            if fy > hill2 {
                c = if index % 3 == 0 {
                    std::array::from_fn(|i| {
                        sky[i] * 0.7 + dark[i] * 0.3 + (fx * 120. + fy * 210.).sin() * 3.
                    })
                } else {
                    std::array::from_fn(|i| dark[i] * 0.9 + 14.)
                };
            }
            if fy > hill3 {
                c = if index % 3 == 0 { sand } else { dark };
            }
            Rgb(c.map(|v| (v + grain * 3.).clamp(0., 255.) as u8))
        });
        img.save(&file).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn generate_video(root: &Path) -> Result<()> {
    use std::{ffi::CString, io::ErrorKind, os::unix::ffi::OsStrExt};
    unsafe extern "C" {
        fn grove_demo_movie(path: *const std::ffi::c_char) -> bool;
    }

    let destination = root.join("山海日出.mp4");
    match fs::symlink_metadata(&destination) {
        Ok(metadata) if metadata.is_file() => return Ok(()),
        Ok(_) => return Err("示例短片的位置已被其他项目占用".into()),
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    // Encode off the visible path. Interrupted or concurrent opens cannot publish half a clip.
    let staging = tempfile::Builder::new()
        .prefix(".grove-demo-")
        .tempdir_in(root)
        .map_err(|error| error.to_string())?;
    let movie = staging.path().join("sunrise.mp4");
    let path = CString::new(movie.as_os_str().as_bytes()).map_err(|error| error.to_string())?;
    if !unsafe { grove_demo_movie(path.as_ptr()) } {
        return Err("系统未能生成示例短片，请重试".into());
    }
    match fs::hard_link(movie, &destination) {
        Ok(()) => Ok(()),
        Err(error)
            if error.kind() == ErrorKind::AlreadyExists
                && fs::symlink_metadata(&destination).is_ok_and(|m| m.is_file()) =>
        {
            Ok(())
        }
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use std::os::unix::fs::MetadataExt;

    #[test]
    fn demo_video_has_its_own_file_and_keeps_its_identity_on_reopen() {
        let root = tempfile::tempdir().unwrap();
        generate_video(root.path()).unwrap();
        let clip = root.path().join("山海日出.mp4");
        let first = fs::metadata(&clip).unwrap();
        assert!(first.len() > 1024);
        assert_eq!(&fs::read(&clip).unwrap()[4..8], b"ftyp");
        generate_video(root.path()).unwrap();
        assert_eq!(fs::metadata(&clip).unwrap().ino(), first.ino());
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }
}
