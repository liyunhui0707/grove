use super::*;
use crate::{
    exports::files::{self, Dir},
    imaging, resources, sidecar,
};
use objc2::rc::{Retained, autoreleasepool};
use objc2_foundation::{NSFileManager, NSString, NSURL};
use rusqlite::params;
use std::{
    collections::HashSet,
    fs,
    io::Read,
    os::unix::fs::MetadataExt,
    sync::atomic::Ordering,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const LIMIT: usize = 100;
#[derive(Clone)]
struct FileCheck {
    name: String,
    identity: String,
    hash: String,
    bytes: u64,
}
struct Item {
    id: String,
    revision: i64,
    path: PathBuf,
    parent_key: String,
    files: Vec<FileCheck>,
}
pub struct Plan {
    token: String,
    root: PathBuf,
    root_key: String,
    items: Vec<Item>,
    report: Report,
}
fn check_cancel(cancel: &AtomicBool) -> Result<()> {
    if cancel.load(Ordering::SeqCst) {
        Err("已停止核对，未开始移到废纸篓".into())
    } else {
        Ok(())
    }
}
fn fingerprint(d: &Dir, name: &str, cancel: &AtomicBool) -> Result<FileCheck> {
    check_cancel(cancel)?;
    let f = d.read(name)?.ok_or("文件已离线，请重新扫描")?;
    let m = f.metadata().map_err(|e| e.to_string())?;
    if m.nlink() != 1 {
        return Err("暂不处理硬链接；未移到废纸篓".into());
    }
    let identity = imaging::identity_from_file(&f)?;
    let (hash, bytes) = files::digest(&f, cancel)?;
    let after = f.metadata().map_err(|e| e.to_string())?;
    if m.modified().ok() != after.modified().ok() || m.len() != after.len() {
        return Err("文件内容已变化，请重新核对".into());
    }
    Ok(FileCheck {
        name: name.into(),
        identity,
        hash,
        bytes,
    })
}
fn verify(d: &Dir, f: &FileCheck, cancel: &AtomicBool) -> Result<()> {
    let now = fingerprint(d, &f.name, cancel)?;
    if now.identity != f.identity || now.hash != f.hash || now.bytes != f.bytes {
        return Err("文件身份或内容已变化，未继续移到废纸篓".into());
    }
    Ok(())
}
// A legacy key used a mount-local device number in place of the volume UUID.
// Compare the remaining inode and birth time only to recognize an obsolete scan;
// this comparison must never authorize the selected file or relink catalog rows.
fn old_mount_observation(current: &str, recorded: &str) -> bool {
    let Some((_, occurrence)) = current
        .strip_prefix("volume:")
        .and_then(|s| s.split_once(':'))
    else {
        return false;
    };
    let Some((device, legacy_occurrence)) = recorded.split_once(':') else {
        return false;
    };
    device.parse::<u64>().is_ok()
        && occurrence == legacy_occurrence
        && occurrence.contains(":Some(")
}

fn has_no_review_or_sync(c: &Catalog, id: &str) -> Result<bool> {
    c.db.query_row(
        "SELECT rating IS NULL AND revision=0
            AND NOT EXISTS(SELECT 1 FROM history WHERE id=?1)
            AND NOT EXISTS(SELECT 1 FROM pending_xmp WHERE id=?1)
            AND NOT EXISTS(SELECT 1 FROM xmp_jobs WHERE asset_id=?1)
         FROM assets WHERE id=?1",
        [id],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

fn validate_item(c: &Catalog, root: &Path, folder: i64, i: &Item) -> Result<()> {
    let (selected_folder, path, revision, key) = c.location(&i.id)?;
    let name = i
        .path
        .strip_prefix(root)
        .map_err(|_| "文件不在授权文件夹内")?
        .display();
    if selected_folder != folder || Path::new(&path) != i.path || revision != i.revision {
        return Err(format!("「{name}」的位置或评分已变化，请重新核对"));
    }
    let video = crate::video::is_video(&i.path);
    if video {
        crate::video::check_trash(&i.path).map_err(|e| format!("「{name}」：{e}"))?;
    } else {
        resources::refuse_incomplete_original_operation(&i.path, "移到废纸篓")?;
    }
    let obs = sidecar::capture(root, &i.path, &key);
    if let Some(e) = obs.error {
        return Err(format!("「{name}」：{e}"));
    }
    // Scanning overlapping roots creates one operational record per root.
    // Every record must agree about the one file group that will be moved.
    let mut stmt = c.db.prepare_cached(
        "SELECT f.id, f.path, a.identity, a.rating, a.id,
                EXISTS(SELECT 1 FROM xmp_jobs j WHERE j.asset_id=a.id AND j.status IN ('prepared','conflict')),
                ((?4 AND s.id IS NULL) OR (s.target IS ?2 AND s.baseline IS ?3 AND s.error IS NULL))
         FROM folders f CROSS JOIN assets a LEFT JOIN xmp_state s ON s.id=a.id
         WHERE a.folder_id=f.id AND a.path=?1 ORDER BY f.id",
    ).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![path, obs.target, obs.xml, video], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<i32>>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, bool>(5)?,
                r.get::<_, bool>(6)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut checked_folders = HashSet::new();
    for row in rows {
        let (record_folder, record_root, identity, rating, record_id, active_job, xmp_matches) =
            row.map_err(|e| e.to_string())?;
        let current = &i.files[0].identity;
        if !i.path.starts_with(&record_root) {
            return Err(format!("「{name}」已不在登记的目录中，请重新扫描"));
        }
        if !files::equivalent_identity(root, &i.path, current, &identity)? {
            if record_id != i.id
                && rating.is_none()
                && xmp_matches
                && old_mount_observation(current, &identity)
                && has_no_review_or_sync(c, &record_id)?
            {
                continue;
            }
            return Err(format!(
                "「{name}」在目录「{record_root}」中的文件身份与当前文件不一致，请核对原文件"
            ));
        }
        if !checked_folders.insert(record_folder) {
            return Err(format!("「{name}」在同一目录有多条当前记录，请先核对"));
        }
        if rating != Some(0) {
            return Err(format!(
                "「{name}」在目录「{record_root}」中未标为 0 分，请核对评分"
            ));
        }
        if active_job {
            return Err(format!(
                "「{name}」有未完成的评分同步，请在目录「{record_root}」核对评分同步"
            ));
        }
        if !xmp_matches {
            return Err(format!(
                "「{name}」的 XMP 已变化或缺少可靠记录，请在目录「{record_root}」核对评分同步"
            ));
        }
    }
    if !checked_folders.contains(&folder) {
        return Err(format!("「{name}」缺少当前目录记录，请重新扫描"));
    }
    if obs.xml.is_some() != (i.files.len() == 2)
        || (i.files.len() == 2 && obs.target != i.files[1].name)
    {
        return Err("关联 XMP 已变化，未拆开资源组".into());
    }
    Ok(())
}
pub fn prepare(
    c: &Catalog,
    roots: &HashMap<i64, PathBuf>,
    folder: i64,
    targets: &[Target],
    video: bool,
    cancel: &AtomicBool,
) -> Result<Plan> {
    if targets.is_empty() || targets.len() > LIMIT {
        return Err("每批请选择 1–100 个已评为 0 分的项目".into());
    }
    let root = roots
        .get(&folder)
        .ok_or("请先重新打开并授权文件夹")?
        .clone();
    let dir = Dir::open(&root)?;
    let mut ids = HashSet::new();
    let mut owned = HashSet::new();
    let mut items = Vec::new();
    let mut rows = Vec::new();
    for t in targets {
        check_cancel(cancel)?;
        if !ids.insert(&t.id) {
            return Err("重复选择同一文件".into());
        }
        let (_, path, _, _) = c.location(&t.id)?;
        let path = PathBuf::from(path);
        let relative = path
            .strip_prefix(&root)
            .map_err(|_| "文件不在授权文件夹内")?
            .to_string_lossy()
            .into_owned();
        if relative.is_empty()
            || path.components().any(|p| {
                matches!(
                    p,
                    std::path::Component::ParentDir | std::path::Component::CurDir
                )
            })
        {
            return Err("文件路径无效".into());
        }
        if video != crate::video::is_video(&path)
            || (!video
                && !path.extension().is_some_and(|e| {
                    ["jpg", "jpeg", "png", "webp", "heic", "heif"]
                        .contains(&e.to_string_lossy().to_lowercase().as_str())
                }))
        {
            return Err("所选文件与当前媒体类型不一致，请重新选择".into());
        }
        let parent = Dir::open(path.parent().ok_or("文件路径无效")?)?;
        let name = path
            .file_name()
            .and_then(|v| v.to_str())
            .ok_or("文件名无效")?;
        let mut checked = vec![fingerprint(&parent, name, cancel)?];
        let (_, _, _, key) = c.location(&t.id)?;
        let obs = sidecar::capture(&root, &path, &key);
        if let Some(e) = obs.error {
            return Err(e);
        }
        if video && obs.xml.is_some() {
            return Err(format!("「{relative}」有关联 XMP，请核对后再处理"));
        }
        if obs.xml.is_some() {
            checked.push(fingerprint(&parent, &obs.target, cancel)?);
        }
        for f in &checked {
            if !owned.insert(parent.path.join(&f.name)) {
                return Err("所选照片共享 XMP，请分批核对".into());
            }
        }
        let i = Item {
            id: t.id.clone(),
            revision: t.revision,
            path,
            parent_key: parent.key()?,
            files: checked,
        };
        validate_item(c, &root, folder, &i)?;
        rows.push(Row {
            name: relative,
            status: "pending".into(),
            resources: i
                .files
                .iter()
                .map(|f| ResourceResult {
                    name: f.name.clone(),
                    status: "pending".into(),
                    destination: None,
                })
                .collect(),
        });
        items.push(i);
    }
    Ok(Plan {
        token: Uuid::new_v4().to_string(),
        root: root.clone(),
        root_key: dir.key()?,
        items,
        report: Report {
            video,
            id: Uuid::new_v4().to_string(),
            created: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|e| e.to_string())?
                .as_secs(),
            source_folder: folder,
            source: root.to_string_lossy().into_owned(),
            status: "ready".into(),
            completed: 0,
            items: rows,
            message: None,
        },
    })
}
pub fn review(p: &Plan) -> Review {
    Review {
        token: p.token.clone(),
        report: p.report.clone(),
    }
}

// File-reference URLs follow the checked file occurrence, not a later replacement
// at the same path. Resolve and recheck the pinned file before invoking Foundation.
struct TrashFile {
    reference: Retained<NSURL>,
}
impl TrashFile {
    fn open(path: &Path, expected: &FileCheck) -> Result<Self> {
        let url = NSURL::fileURLWithPath(&NSString::from_str(path.to_str().ok_or("文件路径无效")?));
        let reference = url
            .fileReferenceURL()
            .ok_or("该卷不支持稳定文件引用，未移到废纸篓")?;
        let this = Self { reference };
        let resolved = this.path()?;
        if resolved != path || imaging::identity(&resolved)? != expected.identity {
            return Err("核对期间文件已移动或被替换".into());
        }
        Ok(this)
    }
    fn path(&self) -> Result<PathBuf> {
        self.reference
            .filePathURL()
            .and_then(|u| u.path())
            .map(|p| PathBuf::from(p.to_string()))
            .ok_or_else(|| "文件引用已失效".into())
    }
    fn trash(&self) -> Result<Option<String>> {
        let mut destination = None;
        NSFileManager::defaultManager()
            .trashItemAtURL_resultingItemURL_error(&self.reference, Some(&mut destination))
            .map_err(|e| format!("系统未完成移到废纸篓：{e}"))?;
        Ok(destination
            .and_then(|u| u.filePathURL())
            .and_then(|u| u.path())
            .map(|p| p.to_string()))
    }
}
fn journal(data: &Path) -> Result<Dir> {
    let path = data.join("trash");
    if !path.exists() {
        fs::create_dir(&path).map_err(|e| e.to_string())?;
    }
    Dir::open(&path)
}
fn record(dir: &Dir, step: &mut usize, report: &Report) -> Result<()> {
    dir.write_record(
        &format!("{step:04}.json"),
        &serde_json::to_vec(report).map_err(|e| e.to_string())?,
    )?;
    *step += 1;
    Ok(())
}
fn execute(
    c: &Catalog,
    roots: &HashMap<i64, PathBuf>,
    mut p: Plan,
    data: &Path,
    cancel: &AtomicBool,
    mut progress: impl FnMut(Report),
    mut trash: impl FnMut(&Path, &FileCheck) -> Result<Option<String>>,
) -> Result<Report> {
    check_cancel(cancel)?;
    if p.root.starts_with(data) || data.starts_with(&p.root) {
        return Err("不能在应用资料目录或其上级目录执行此操作，请选择独立照片文件夹".into());
    }
    if roots.get(&p.report.source_folder) != Some(&p.root)
        || !Dir::open(&p.root)?.matches_key(&p.root_key)?
    {
        return Err("源文件夹授权或身份已变化，未开始移到废纸篓".into());
    }
    for i in &p.items {
        validate_item(c, &p.root, p.report.source_folder, i)?;
        let d = Dir::open(i.path.parent().ok_or("文件路径无效")?)?;
        if !d.matches_key(&i.parent_key)? {
            return Err("文件父目录已被替换".into());
        }
        for f in &i.files {
            verify(&d, f, cancel)?;
        }
    }
    // No catalog rows are deleted: Finder restoration + rescan retains ratings.
    crate::backups::create(c, &data.join("backups"))?;
    let log = journal(data)?.create(&p.report.id)?;
    let mut step = 0;
    p.report.status = "running".into();
    record(&log, &mut step, &p.report)?;
    progress(p.report.clone());
    let operation = (|| -> Result<()> {
        for (n, i) in p.items.iter().enumerate() {
            check_cancel(cancel)?;
            validate_item(c, &p.root, p.report.source_folder, i)?;
            let d = Dir::open(i.path.parent().ok_or("文件路径无效")?)?;
            if !Dir::open(&p.root)?.matches_key(&p.root_key)? || !d.matches_key(&i.parent_key)? {
                return Err("文件夹身份已变化，已停止".into());
            }
            // Finish the photo/XMP group before honoring a stop request.
            let no_cancel = AtomicBool::new(false);
            for (k, f) in i.files.iter().enumerate() {
                d.unchanged()?;
                verify(&d, f, &no_cancel)?;
                p.report.items[n].status = "attention".into();
                p.report.items[n].resources[k].status = "requesting".into();
                record(&log, &mut step, &p.report)?;
                let destination = trash(&d.path.join(&f.name), f)?;
                let result = &mut p.report.items[n].resources[k];
                result.status = "trashed".into();
                result.destination = destination;
                record(&log, &mut step, &p.report)?;
            }
            p.report.items[n].status = "trashed".into();
            p.report.completed += 1;
            record(&log, &mut step, &p.report)?;
            progress(p.report.clone());
        }
        Ok(())
    })();
    match operation {
        Ok(()) => p.report.status = "completed".into(),
        Err(e) => {
            p.report.status = "stopped".into();
            p.report.message = Some(format!(
                "{e}。已保留记录；请核对原目录和废纸篓，不会自动重试。"
            ));
        }
    }
    record(&log, &mut step, &p.report)?;
    progress(p.report.clone());
    Ok(p.report)
}
pub fn run(
    c: &Catalog,
    roots: &HashMap<i64, PathBuf>,
    p: Plan,
    data: &Path,
    cancel: &AtomicBool,
    progress: impl FnMut(Report),
) -> Result<Report> {
    autoreleasepool(|_| {
        // Obtain every stable reference before any file is moved.
        let mut references = HashMap::new();
        for i in &p.items {
            for f in &i.files {
                let path = i.path.parent().ok_or("文件路径无效")?.join(&f.name);
                references.insert(path.clone(), TrashFile::open(&path, f)?);
            }
        }
        execute(c, roots, p, data, cancel, progress, |path, f| {
            let reference = references.get(path).ok_or("稳定引用缺失")?;
            if reference.path()? != path || imaging::identity(path)? != f.identity {
                return Err("文件已移动或被替换，已停止".into());
            }
            reference.trash()
        })
    })
}
pub fn history(data: &Path, video: bool) -> Result<Vec<Report>> {
    let root = journal(data)?;
    let mut reports = Vec::new();
    for entry in fs::read_dir(&root.path)
        .map_err(|e| e.to_string())?
        .take(1000)
    {
        let entry = entry.map_err(|e| e.to_string())?;
        if Uuid::parse_str(&entry.file_name().to_string_lossy()).is_err() {
            continue;
        }
        let dir = Dir::open(&entry.path())?;
        let mut steps = fs::read_dir(&dir.path)
            .map_err(|e| e.to_string())?
            .map(|e| e.map(|e| e.file_name().to_string_lossy().into_owned()))
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        steps.retain(|n| {
            n.len() == 9 && n.ends_with(".json") && n.as_bytes()[..4].iter().all(u8::is_ascii_digit)
        });
        steps.sort();
        if let Some(last) = steps.last() {
            let file = dir.read(last)?.ok_or("废纸篓记录缺失")?;
            let mut bytes = Vec::new();
            file.take(1_048_577)
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            if bytes.len() > 1_048_576 {
                return Err("废纸篓记录过大，请保留现场".into());
            }
            let mut r: Report =
                serde_json::from_slice(&bytes).map_err(|_| "废纸篓记录损坏，请保留现场")?;
            if r.status == "running" {
                r.status = "interrupted".into();
                r.message = Some("上次操作中断。标为待核对的文件可能已移到废纸篓，请核对原目录与废纸篓；不会自动重试。".into());
            }
            if r.video == video {
                reports.push(r);
            }
        }
    }
    reports.sort_by_key(|r| std::cmp::Reverse(r.created));
    reports.truncate(20);
    Ok(reports)
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
