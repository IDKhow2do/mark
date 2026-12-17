// [INPUT]: 依赖 std 文件系统、serde_json，及 types 的 Project、Item、Draft。
// [OUTPUT]: 提供 Folders（根目录设置、项目列表、新建）与 move_projects（换根目录时把组搬过去）、cloud_place（会被云盘同步的位置）、
//           rename_project、items、save_item、delete_item、valid_name、render_markdown、iso_time。
// [POS]: 在 mark-os 中实现「项目即文件夹」。纯 Rust，macOS 与 Windows 共用，不含平台代码。
//        lib.rs 把它导出给 TSX；mac / win 只负责 reveal。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
//
// 布局：
//   <root>/<项目名>/mark.md          人和 Agent 读的整批说明，每次改动后重写
//   <root>/<项目名>/items/NNN.json   一条批注一个文件
//   <root>/<项目名>/items/.next      下一个编号。删除后编号不复用，靠它记住
//   <root>/<项目名>/shots/NNN-*.png  这条批注的图（细节 crop、必要时的全貌 context、粘贴的 paste）
//   <root>/<项目名>/shots/window-<k>.png、overview-<k>.png  一扇窗口的底图与画了各条编号的概览图
// 所有写入都是「写临时文件 → 落盘 → 改名」，崩溃时只会留下旧文件或新文件，不会留下半个。

use std::fmt::Write as _;
use std::fs;
use std::io::Write as _;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::types::{After, Draft, Element, Intent, Item, ItemKind, Left, MoveTo, Moved, Project, RootMove};
use crate::{Error, Result};

const APP_ID: &str = "dev.stem.mark";
const MARKDOWN: &str = "mark.md";
const ITEMS: &str = "items";
const SHOTS: &str = "shots";
const COUNTER: &str = ".next";
/// 名字最长 120 个字符，留出路径余量（Windows 默认 260）。
const NAME_LIMIT: usize = 120;

// 同一进程内串行改写，保证编号分配与 mark.md 重写不交错。跨进程不加锁：Mark 单实例运行。
static WRITE: Mutex<()> = Mutex::new(());

fn lock() -> std::sync::MutexGuard<'static, ()> {
    WRITE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ============================================================================
//  根目录设置
// ============================================================================

/// 根目录设置与项目列表。config 是保存根目录的小文件；home 是用户主目录（默认根目录在它下面，测试可换成临时目录）。
pub struct Folders {
    config: PathBuf,
    home: PathBuf,
}

#[derive(serde::Serialize, serde::Deserialize, Default)]
struct Config {
    root: Option<String>,
}

impl Folders {
    /// 用指定的设置文件。测试用临时目录。
    pub fn at(config: PathBuf) -> Self {
        Folders { config, home: home() }
    }

    /// 指定设置文件与主目录：测试默认根目录与搬家时用临时目录，不碰真的 ~/Mark。
    pub fn at_home(config: PathBuf, home: PathBuf) -> Self {
        Folders { config, home }
    }

    /// 用平台的设置目录：macOS ~/Library/Application Support，Windows %APPDATA%，其他 XDG。
    pub fn system() -> Self {
        Folders::at(config_dir().join(APP_ID).join("config.json"))
    }

    /// 用户用 setRoot 明确设过的根目录。没设过或设置文件坏了为 None。
    fn chosen(&self) -> Option<PathBuf> {
        fs::read(&self.config)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Config>(&bytes).ok())
            .and_then(|c| c.root)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
    }

    /// 当前根目录。没设过或设置文件坏了，用默认的 ~/Mark（Windows %USERPROFILE%\Mark）。
    pub fn root(&self) -> PathBuf {
        self.chosen().unwrap_or_else(|| self.home.join(ROOT_NAME))
    }

    /// 旧版的默认根目录 ~/Documents/Mark 搬到 ~/Mark：只在没设过根目录、~/Mark 还不存在、旧目录在时做，
    /// 做过一次之后条件不再成立；用户自己选过根目录（setRoot）就永远不搬。搬法见 move_dir。
    /// 搬了返回新根目录，没搬返回 None。
    pub fn migrate(&self) -> Result<Option<RootMove>> {
        if self.chosen().is_some() {
            return Ok(None);
        }
        let (old, new) = (self.home.join("Documents").join(ROOT_NAME), self.home.join(ROOT_NAME));
        if new.exists() || !old.is_dir() {
            return Ok(None);
        }
        let _guard = lock();
        move_dir(&old, &new, &self.home.join(format!(".{ROOT_NAME}.moving")))?;
        Ok(Some(RootMove { from: old.to_string_lossy().into_owned(), to: new.to_string_lossy().into_owned() }))
    }

    /// 改根目录。必须是绝对路径；目录不存在就建。
    pub fn set_root(&self, path: &str) -> Result<()> {
        let root = PathBuf::from(path);
        if !root.is_absolute() {
            return Err(Error::new(format!("根目录要用绝对路径：{path}")));
        }
        fs::create_dir_all(&root).map_err(|e| Error::io("无法创建根目录", &root, e))?;
        let text = serde_json::to_string_pretty(&Config { root: Some(path.to_owned()) }).map_err(Error::json)?;
        write_atomic(&self.config, text.as_bytes())
    }

    /// 根目录下的项目，按 updatedAt 新到旧。根目录不存在时为空。
    pub fn projects(&self) -> Result<Vec<Project>> {
        let root = self.root();
        let Ok(entries) = fs::read_dir(&root) else { return Ok(Vec::new()) };
        let mut found = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            let hidden = entry.file_name().to_string_lossy().starts_with('.');
            if !hidden && path.is_dir() {
                found.push((modified(&path), summary(&path)?));
            }
        }
        found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.name.cmp(&b.1.name)));
        Ok(found.into_iter().map(|(_, p)| p).collect())
    }

    /// 在根目录下新建项目。重名报错，不覆盖。
    pub fn create_project(&self, name: &str) -> Result<Project> {
        let name = valid_name(name)?;
        let root = self.root();
        fs::create_dir_all(&root).map_err(|e| Error::io("无法创建根目录", &root, e))?;
        let path = root.join(&name);
        let _guard = lock();
        // create_dir 本身是原子的「不存在才建」，两次同名只有一次成功。
        fs::create_dir(&path).map_err(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => Error::new(format!("已有同名项目：{name}")),
            _ => Error::io("无法创建项目", &path, e),
        })?;
        fs::create_dir_all(path.join(ITEMS)).map_err(|e| Error::io("无法创建 items", &path, e))?;
        fs::create_dir_all(path.join(SHOTS)).map_err(|e| Error::io("无法创建 shots", &path, e))?;
        refresh(&path)?;
        summary(&path)
    }
}

/// 把文件夹 old 搬到 new（new 不存在）：同一个卷上一次改名；跨卷先复制到 temp、逐个核对大小、改成正式名，
/// 最后删掉旧的。中途失败就删掉半份副本，旧的原样留着。
fn move_dir(old: &Path, new: &Path, temp: &Path) -> Result<()> {
    match fs::rename(old, new) {
        Ok(()) => return Ok(()),
        Err(e) if !cross_device(&e) => return Err(Error::io("没能把批注文件夹搬到新位置", old, e)),
        Err(_) => {}
    }
    let _ = fs::remove_dir_all(temp);
    let copied = copy_tree(old, temp).and_then(|()| same_tree(old, temp));
    if let Err(e) = copied {
        let _ = fs::remove_dir_all(temp);
        return Err(e);
    }
    fs::rename(temp, new).map_err(|e| Error::io("没能把批注文件夹搬到新位置", new, e))?;
    fs::remove_dir_all(old).map_err(|e| Error::io("新位置已就绪，但没能删掉旧的批注文件夹", old, e))
}

/// 换根目录时把原来根目录下的组（不以点开头的文件夹）逐个搬到新根目录，搬法见 move_dir。
/// 新位置已有同名的组、或搬的途中出错，那一组留在原处并写明原因，别的照搬。
/// 两个根目录互相包含时不搬（新根目录自己会被当成一组搬进自己里面）。
pub fn move_projects(from: &str, to: &str) -> Result<Moved> {
    let (from, to) = (PathBuf::from(from), PathBuf::from(to));
    if !from.is_absolute() || !to.is_absolute() {
        return Err(Error::new("根目录要用绝对路径"));
    }
    if from == to {
        return Ok(Moved::default());
    }
    if to.starts_with(&from) || from.starts_with(&to) {
        return Err(Error::new("新位置与原来的批注文件夹互相包含，搬不了；换个位置，或只换位置不搬"));
    }
    fs::create_dir_all(&to).map_err(|e| Error::io("无法创建根目录", &to, e))?;
    let Ok(entries) = fs::read_dir(&from) else { return Ok(Moved::default()) };
    let mut names: Vec<String> = entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|name| !name.starts_with('.'))
        .collect();
    names.sort();
    let _guard = lock();
    let mut out = Moved::default();
    for name in names {
        let new = to.join(&name);
        if new.exists() {
            out.left.push(Left { name, why: "新位置已有同名的组".into() });
            continue;
        }
        match move_dir(&from.join(&name), &new, &to.join(format!(".{name}.moving"))) {
            Ok(()) => out.moved.push(name),
            Err(e) => out.left.push(Left { name, why: e.to_string() }),
        }
    }
    Ok(out)
}

/// path 落在会被云盘同步的地方时，说是哪儿（给人看的半句），否则 None。批注文件夹放在那里，截图一多就在后台上传，
/// 两台机器同时写还会冲突。认得：iCloud 云盘（~/Library/Mobile Documents）、各家云盘（~/Library/CloudStorage/<家>-<账号>，
/// 只说家名不说账号），以及开了 iCloud「桌面与文稿」同步时的 ~/Desktop、~/Documents（synced 问系统那个文件夹是否在同步）。
/// home 与 synced 由平台层给，测试可换成临时目录与假的回答。
pub fn cloud_place(path: &Path, home: &Path, synced: &dyn Fn(&Path) -> bool) -> Option<String> {
    let library = home.join("Library");
    if path.starts_with(library.join("Mobile Documents")) {
        return Some("iCloud 云盘".into());
    }
    if let Ok(rest) = path.strip_prefix(library.join("CloudStorage")) {
        let vendor = rest.components().next().map(|c| c.as_os_str().to_string_lossy().split('-').next().unwrap_or_default().to_owned());
        return Some(match vendor {
            Some(v) if !v.is_empty() => format!("{v} 云盘"),
            _ => "云盘".into(),
        });
    }
    for (dir, name) in [("Desktop", "桌面"), ("Documents", "文稿")] {
        let d = home.join(dir);
        if path.starts_with(&d) && synced(&d) {
            return Some(format!("iCloud 同步的「{name}」"));
        }
    }
    None
}

/// 改项目名：在同一父目录里改文件夹名，然后重写 mark.md 的标题。
pub fn rename_project(path: &str, name: &str) -> Result<Project> {
    let name = valid_name(name)?;
    let from = project_dir(path)?;
    let parent = from.parent().ok_or_else(|| Error::new(format!("项目没有上级目录：{path}")))?;
    let to = parent.join(&name);
    let _guard = lock();
    if to != from && to.exists() && !same_file(&to, &from) {
        return Err(Error::new(format!("已有同名项目：{name}")));
    }
    fs::rename(&from, &to).map_err(|e| Error::io("无法改名", &from, e))?;
    refresh(&to)?;
    summary(&to)
}

/// 项目里的全部批注，按编号从小到大。读不了的文件跳过（mark.md 会列出来）。
pub fn items(project: &str) -> Result<Vec<Item>> {
    let dir = project_dir(project)?;
    Ok(scan(&dir).0)
}

/// 新增或改写一条批注。无 n 时分配新编号；有 n 时这一条必须已存在。
pub fn save_item(project: &str, draft: Draft) -> Result<Item> {
    let dir = project_dir(project)?;
    for shot in draft.shots.iter().chain(draft.after.iter().flat_map(|a| a.shot.iter().chain(a.before.iter()))) {
        relative_inside(shot)?;
    }
    if draft.target.is_none() && draft.kind != ItemKind::Image {
        return Err(Error::new("只有粘贴的图片可以不指向屏幕上的东西"));
    }
    let _guard = lock();
    let items_dir = dir.join(ITEMS);
    fs::create_dir_all(&items_dir).map_err(|e| Error::io("无法创建 items", &items_dir, e))?;
    let n = match draft.n {
        Some(n) => {
            if !item_path(&dir, n).exists() {
                return Err(Error::new(format!("没有第 {n} 条批注")));
            }
            n
        }
        None => {
            let n = next_number(&dir);
            // 先记下一个编号，再写批注：中途崩溃最多跳过一个号，绝不重复。
            write_atomic(&items_dir.join(COUNTER), format!("{}\n", n + 1).as_bytes())?;
            n
        }
    };
    let item = draft.into_item(n);
    let mut json = serde_json::to_string_pretty(&item).map_err(Error::json)?;
    json.push('\n');
    write_atomic(&item_path(&dir, n), json.as_bytes())?;
    refresh(&dir)?;
    Ok(item)
}

/// 删除一条批注及它的图。编号不回收。
pub fn delete_item(project: &str, n: u32) -> Result<()> {
    let dir = project_dir(project)?;
    let _guard = lock();
    let path = item_path(&dir, n);
    let old = fs::read(&path).ok().and_then(|bytes| serde_json::from_slice::<Item>(&bytes).ok());
    let overview = old.as_ref().and_then(|item| item.overview).map(|o| o.k);
    let shots: Vec<String> = old.map(|item| item.shots).unwrap_or_default();
    if !path.exists() {
        return Err(Error::new(format!("没有第 {n} 条批注")));
    }
    // 记住编号再删：即使删掉的是最大号，下次也不会再发它。
    let next = next_number(&dir).max(n + 1);
    write_atomic(&dir.join(ITEMS).join(COUNTER), format!("{next}\n").as_bytes())?;
    fs::remove_file(&path).map_err(|e| Error::io("无法删除批注", &path, e))?;
    // 只删 shots/ 里属于这一条的图：列在 shots 里的，和 NNN-*.png。
    let shots_dir = dir.join(SHOTS);
    for shot in shots {
        if let Ok(rel) = relative_inside(&shot) {
            let file = dir.join(rel);
            if file.starts_with(&shots_dir) {
                let _ = fs::remove_file(file);
            }
        }
    }
    let prefix = format!("{}-", number(n));
    if let Ok(entries) = fs::read_dir(&shots_dir) {
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().starts_with(&prefix) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    // 这扇窗口没有别的批注了：它的底图与概览图一起删（还有的由界面层重画概览）
    if let Some(k) = overview
        && !scan(&dir).0.iter().any(|i| i.overview.is_some_and(|o| o.k == k))
    {
        for name in [format!("overview-{k}.png"), format!("window-{k}.png")] {
            let _ = fs::remove_file(shots_dir.join(name));
        }
    }
    refresh(&dir)
}

// ============================================================================
//  名字与路径
// ============================================================================

const RESERVED: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4",
    "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// 校验项目名在 macOS 与 Windows 上都安全。去掉首尾空白后返回；不安全就报错并说明原因。
/// 不偷偷改名：用户看到的名字就是文件夹的名字。
pub fn valid_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(Error::new("项目名不能为空"));
    }
    if name.chars().count() > NAME_LIMIT {
        return Err(Error::new(format!("项目名最多 {NAME_LIMIT} 个字")));
    }
    if let Some(c) = name.chars().find(|c| matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()) {
        let shown = if c.is_control() { "控制字符".to_owned() } else { format!("「{c}」") };
        return Err(Error::new(format!("项目名不能含 {shown}")));
    }
    if name.starts_with('.') {
        return Err(Error::new("项目名不能以「.」开头"));
    }
    if name.ends_with('.') {
        return Err(Error::new("项目名不能以「.」结尾（Windows 会丢掉它）"));
    }
    // Windows 保留名，带扩展名也算（CON.txt）。
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    if RESERVED.iter().any(|r| r.eq_ignore_ascii_case(stem)) {
        return Err(Error::new(format!("「{name}」是 Windows 的保留名")));
    }
    Ok(name.to_owned())
}

/// 删掉项目 shots/ 里一张已经没有批注引用的图（界面去掉粘贴的图、撤销的时限过了之后）。
/// 只认 shots/ 下的 PNG；还有批注引用它就不删。文件已经不在算删成。
pub fn delete_shot(project: &str, shot: &str) -> Result<()> {
    let dir = project_dir(project)?;
    let rel = relative_inside(shot)?;
    let ok = rel.parent() == Some(Path::new("shots")) && rel.extension().is_some_and(|e| e.eq_ignore_ascii_case("png"));
    if !ok {
        return Err(Error::new(format!("只能删 shots/ 里的 PNG：{shot}")));
    }
    let _guard = lock();
    let (items, _) = scan(&dir);
    if let Some(item) = items.iter().find(|i| i.shots.iter().any(|s| Path::new(s) == rel)) {
        return Err(Error::new(format!("第 {} 条还在用这张图：{shot}", item.n)));
    }
    let path = dir.join(&rel);
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(Error::io("无法删除图片", &path, e)),
    }
}

/// 粘贴图的编号：NNN-paste.png 是 #1，NNN-paste-k.png 是 #k。别的图为 None。
pub fn pasted_number(shot: &str) -> Option<u32> {
    let name = Path::new(shot).file_stem()?.to_str()?;
    let (_, rest) = name.split_once("-paste")?;
    if rest.is_empty() { Some(1) } else { rest.strip_prefix('-')?.parse().ok() }
}

/// 说明里的 [图片 #k] 写成指向那张粘贴图的链接；这条没有那张图时原样留着。
fn link_images(item: &Item, line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some(at) = rest.find("[图片 #") {
        out.push_str(&rest[..at]);
        let tail = &rest[at..];
        let close = tail.find(']');
        let k = close.and_then(|c| tail["[图片 #".len()..c].parse::<u32>().ok());
        let shot = k.and_then(|k| item.shots.iter().find(|s| pasted_number(s) == Some(k)));
        match (close, shot) {
            (Some(c), Some(shot)) => {
                let _ = write!(out, "{}(<{}>)", &tail[..=c], shot.replace('\\', "/"));
                rest = &tail[c + 1..];
            }
            _ => {
                out.push('[');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// 项目路径必须是已存在的目录。
fn project_dir(path: &str) -> Result<PathBuf> {
    let dir = PathBuf::from(path);
    if !dir.is_absolute() {
        return Err(Error::new(format!("项目路径要用绝对路径：{path}")));
    }
    if !dir.is_dir() {
        return Err(Error::new(format!("找不到项目：{path}")));
    }
    Ok(dir)
}

/// 图片路径必须相对项目文件夹，且不跳出它。返回规范后的相对路径。
fn relative_inside(rel: &str) -> Result<PathBuf> {
    let path = Path::new(rel);
    let ok = !rel.is_empty() && path.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    if !ok {
        return Err(Error::new(format!("图片路径要相对项目文件夹，且不能含 ..：{rel}")));
    }
    Ok(path.to_path_buf())
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

fn number(n: u32) -> String {
    format!("{n:03}")
}

fn item_path(dir: &Path, n: u32) -> PathBuf {
    dir.join(ITEMS).join(format!("{}.json", number(n)))
}

/// 下一个编号：计数文件与现存最大号 + 1 取大者。读不了的 NNN.json 也占号，绝不覆盖它。
fn next_number(dir: &Path) -> u32 {
    let counted = fs::read_to_string(dir.join(ITEMS).join(COUNTER)).ok().and_then(|s| s.trim().parse::<u32>().ok()).unwrap_or(1);
    let existing = fs::read_dir(dir.join(ITEMS))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_string_lossy().strip_suffix(".json").and_then(|s| s.parse::<u32>().ok()))
        .map(|n| n + 1)
        .max()
        .unwrap_or(1);
    counted.max(existing).max(1)
}

// ============================================================================
//  读与写
// ============================================================================

/// 读 items/ 下的批注。返回（能读的，读不了的文件名）。
fn scan(dir: &Path) -> (Vec<Item>, Vec<String>) {
    let mut items = Vec::new();
    let mut broken = Vec::new();
    let Ok(entries) = fs::read_dir(dir.join(ITEMS)) else { return (items, broken) };
    for entry in entries.flatten() {
        let file = entry.file_name().to_string_lossy().into_owned();
        let Some(stem) = file.strip_suffix(".json") else { continue };
        let Ok(n) = stem.parse::<u32>() else { continue };
        match fs::read(entry.path()).ok().and_then(|b| serde_json::from_slice::<Item>(&b).ok()) {
            // 以文件名的编号为准，防止手改 JSON 造成两条同号。
            Some(mut item) => {
                item.n = n;
                items.push(item);
            }
            None => broken.push(file),
        }
    }
    items.sort_by_key(|i| i.n);
    broken.sort();
    (items, broken)
}

fn summary(dir: &Path) -> Result<Project> {
    let name = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let count = scan(dir).0.len() as u32;
    Ok(Project { name, path: dir.to_string_lossy().into_owned(), items: count, updated_at: iso_time(modified(dir)) })
}

/// 项目的更新时间：mark.md 每次改动都重写，取它；没有就取目录本身。
fn modified(dir: &Path) -> SystemTime {
    let of = |p: &Path| fs::metadata(p).and_then(|m| m.modified()).ok();
    of(&dir.join(MARKDOWN)).or_else(|| of(dir)).unwrap_or(UNIX_EPOCH)
}

/// 重写 mark.md。
fn refresh(dir: &Path) -> Result<()> {
    let name = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let (items, broken) = scan(dir);
    let source = crate::source_dir();
    write_atomic(&dir.join(MARKDOWN), render_markdown(&name, &items, &broken, source.as_deref()).as_bytes())
}

/// 原子写：同目录临时文件 → 刷盘 → 改名覆盖。Windows 上 std 的 rename 用 MoveFileExW 替换已有文件。
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let dir = path.parent().ok_or_else(|| Error::new(format!("路径没有上级目录：{}", path.display())))?;
    fs::create_dir_all(dir).map_err(|e| Error::io("无法创建目录", dir, e))?;
    let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let temp = dir.join(format!(".{file_name}.{}.{nanos}.tmp", std::process::id()));
    let result = (|| {
        let mut file = fs::File::create(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    result.map_err(|e| {
        let _ = fs::remove_file(&temp);
        Error::io("无法写入", path, e)
    })
}

// ============================================================================
//  mark.md：不看 JSON 也能读懂
// ============================================================================

fn kind_name(kind: ItemKind) -> &'static str {
    match kind {
        ItemKind::Element => "元素",
        ItemKind::Area => "区域",
        ItemKind::Point => "点",
        ItemKind::Text => "文字",
        ItemKind::Image => "图片",
    }
}

fn clip(text: &str, limit: usize) -> String {
    let one_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if one_line.chars().count() <= limit { one_line } else { format!("{}…", one_line.chars().take(limit).collect::<String>()) }
}

/// 一个元素的短描述：角色「名字」= "值" #标识，网页元素再带 DOM 的 #id 与 .class。
fn element_text(e: &Element) -> String {
    let mut s = e.role.clone();
    if let Some(label) = &e.label {
        let _ = write!(s, "「{}」", clip(label, 60));
    }
    if let Some(value) = &e.value {
        let _ = write!(s, " = \"{}\"", clip(value, 60));
    }
    if let Some(id) = &e.identifier {
        let _ = write!(s, " #{}", clip(id, 60));
    }
    if let Some(id) = &e.dom_id {
        let _ = write!(s, " DOM#{}", clip(id, 60));
    }
    if let Some(classes) = e.dom_classes.as_ref().filter(|c| !c.is_empty()) {
        let _ = write!(s, " .{}", classes.iter().map(|c| clip(c, 40)).collect::<Vec<_>>().join("."));
    }
    s
}

/// 一张图在条目里的说法：细节、自己的全貌（框挤在一起）、粘贴的图、改后。
fn shot_name(shot: &str) -> &'static str {
    let file = shot.rsplit(['/', '\\']).next().unwrap_or(shot);
    let stem = file.strip_suffix(".png").unwrap_or(file);
    if stem.ends_with("-context") {
        "全貌"
    } else if stem.ends_with("-after") {
        "改后"
    } else if stem.starts_with("overview-") {
        "概览"
    } else if stem.ends_with("-crop") {
        "细节"
    } else if stem.ends_with("-paste") {
        "粘贴的图"
    } else {
        "图片"
    }
}

/// 指向 Mark 自己界面的批注：意图为改软件，且最深元素带组件名。返回那个元素。
fn self_element(item: &Item) -> Option<&Element> {
    let deepest = item.target.as_ref()?.chain.first()?;
    (item.intent == Some(Intent::ChangeSoftware) && deepest.component.is_some()).then_some(deepest)
}

/// 组件与源码位置：Grip · `Handle.tsx:52`
fn component_text(e: &Element) -> String {
    let name = e.component.as_deref().unwrap_or_default();
    match &e.source {
        Some(source) => format!("{name} · `{source}`"),
        None => name.to_owned(),
    }
}

/// 截图识别出来的字（不是界面上的原文）在 mark.md 里的叫法：和原文分开，Agent 才知道它可能认错。
const OCR_LABEL: &str = "识别的字";
/// 可搜文字的上限（字）：够 grep 定位，又不把整屏的字倒进来。
const SEARCHABLE: usize = 300;

/// 生成 mark.md 全文。source 是开发版的 Mark 源码目录，改 Mark 本身的批注靠它定位。
/// 每条按「原话、可搜文字、标识、位置、图」排，只写定位要用的；进程号、显示器、全局坐标与时间留在 items/NNN.json。
pub fn render_markdown(name: &str, items: &[Item], broken: &[String], source: Option<&str>) -> String {
    let mut md = String::new();
    let _ = writeln!(md, "# {name}\n");
    let _ = writeln!(md, "Mark 批注，共 {} 条。编号与 items/NNN.json 一致，删掉的编号不再使用。", items.len());
    let _ = writeln!(md, "先看概览图：同一扇窗口同一画面的几条画在一张上，朱红框旁的编号就是条目编号（3a、3b 是第 3 条合成的几个元素，箭头是「挪到这里」）；条目注明细节图时再打开。");
    let _ = writeln!(md, "图片路径相对本文件。");
    if items.iter().any(|i| i.ocr == Some(true) && i.text.as_deref().is_some_and(|t| !t.trim().is_empty())) {
        let _ = writeln!(md, "「{OCR_LABEL}」是从截图里认出来的字，可能认错：搜不到就拆成短词再搜，与图对不上时以图为准。");
    }
    let mut apps: Vec<String> = Vec::new();
    for app in items.iter().filter_map(|i| i.target.as_ref()?.app.as_ref()) {
        let s = match &app.bundle {
            Some(b) => format!("{}（{b}）", app.name),
            None => app.name.clone(),
        };
        if !apps.contains(&s) {
            apps.push(s);
        }
    }
    if !apps.is_empty() {
        let _ = writeln!(md, "\n- 应用：{}", apps.join("；"));
    }
    let mut overviews: Vec<(u32, Vec<&Item>)> = Vec::new();
    for item in items {
        let Some(o) = item.overview else { continue };
        match overviews.iter_mut().find(|(k, _)| *k == o.k) {
            Some((_, list)) => list.push(item),
            None => overviews.push((o.k, vec![item])),
        }
    }
    overviews.sort_by_key(|(k, _)| *k);
    for (k, list) in &overviews {
        let first = list[0].target.as_ref();
        let app = first.and_then(|t| t.app.as_ref()).map(|a| a.name.clone()).unwrap_or_default();
        let title = first.and_then(|t| t.window.as_ref()?.title.as_deref()).map(|t| format!("「{}」", clip(t, 60))).unwrap_or_default();
        let ns: Vec<String> = list.iter().map(|i| i.n.to_string()).collect();
        let _ = writeln!(md, "- 概览 {k}：![概览 {k}](<shots/overview-{k}.png>) {app}{title}，第 {} 条", ns.join("、"));
    }
    for file in broken {
        let _ = writeln!(md, "\n> 注意：items/{file} 读不了，未列入。");
    }
    let own: Vec<(&Item, &Element)> = items.iter().filter_map(|i| self_element(i).map(|e| (i, e))).collect();
    if !own.is_empty() {
        let _ = writeln!(md, "\n## 改 Mark 本身（{} 条）\n", own.len());
        let place = source.map(|s| format!("Mark 源码在 `{s}`，位置相对这个目录。")).unwrap_or_default();
        let _ = writeln!(md, "这几条指向 Mark 自己的界面，是修改 Mark 的请求。{place}\n");
        for (item, e) in &own {
            let say = if item.say.trim().is_empty() { "（没有写说明）".to_owned() } else { clip(&item.say, 80) };
            let _ = writeln!(md, "- 第 {} 条 · {}：{say}", item.n, component_text(e));
        }
    }
    for item in items {
        let mut heading = format!("{} · {}", item.n, kind_name(item.kind));
        if let Some(app) = item.target.as_ref().and_then(|t| t.app.as_ref()) {
            let _ = write!(heading, " · {}", app.name);
        }
        let _ = writeln!(md, "\n## {heading}\n");
        if item.say.trim().is_empty() {
            let _ = writeln!(md, "> （没有写说明）\n");
        } else {
            for line in item.say.trim().lines() {
                let _ = writeln!(md, "> {}", link_images(item, line));
            }
            md.push('\n');
        }
        if let Some(text) = item.text.as_deref().filter(|s| !s.trim().is_empty()) {
            let label = if item.ocr == Some(true) { OCR_LABEL } else { "可搜文字" };
            let _ = writeln!(md, "- {label}：{}", clip(text, SEARCHABLE));
        }
        if let Some(marks) = identity(item) {
            let _ = writeln!(md, "- 标识：{marks}");
        }
        // ⇧ 单击合成的一条：逐个列出，字母与概览图上的编号牌（如 3a）对应
        for (i, part) in item.targets.iter().flatten().enumerate() {
            if let Some(e) = part.chain.first() {
                let _ = writeln!(md, "  - {}{}：{}", item.n, part_letter(i), element_text(e));
            }
        }
        if let Some(m) = &item.move_to {
            let _ = writeln!(md, "- 挪动：{}", move_text(item, m));
        }
        if let Some(place) = item.place.as_deref().filter(|s| !s.trim().is_empty()) {
            let _ = writeln!(md, "- 位置：{}", place.trim());
        }
        let mut pics: Vec<String> = Vec::new();
        if let Some(o) = item.overview {
            pics.push(format!("概览 {} 第 {} 号", o.k, item.n));
        }
        for shot in &item.shots {
            pics.push(format!("{} ![{}](<{}>)", shot_name(shot), item.n, shot.replace('\\', "/")));
        }
        if !pics.is_empty() {
            let _ = writeln!(md, "- 图：{}", pics.join("；"));
        }
        if let Some(after) = &item.after {
            let _ = writeln!(md, "- {}", after_text(item.n, after));
        }
    }
    md
}

/// 改后图一行：拍到了写图与对照的改前图，没拍成写原因。
fn after_text(n: u32, after: &After) -> String {
    match &after.shot {
        Some(shot) => {
            let before = after
                .before
                .as_deref()
                .map(|b| format!("，对照改前的{} ![{n}](<{}>)", shot_name(b), b.replace('\\', "/")))
                .unwrap_or_default();
            format!("改后：![改后 {n}](<{}>){before}", shot.replace('\\', "/"))
        }
        None => format!("改后：没拍成，{}", after.missing.as_deref().unwrap_or("原因不明")),
    }
}

/// 合成一条的第 i 个元素的字母：a、b、c…（超过 26 个接着用 aa、ab…，实际用不到）。
pub fn part_letter(i: usize) -> String {
    let letters = |k: usize| char::from(b'a' + (k % 26) as u8);
    if i < 26 { letters(i).to_string() } else { format!("{}{}", letters(i / 26 - 1), letters(i)) }
}

/// 「把 X 挪到 Y」：X 是拖起的元素，Y 是松手处最深的元素，再写松手处在窗口里的 pt。
fn move_text(item: &Item, m: &MoveTo) -> String {
    let what = item.target.as_ref().and_then(|t| t.chain.first()).map(element_text).unwrap_or_else(|| "这一块".into());
    let onto = m.onto.as_ref().map(element_text).unwrap_or_else(|| "这里".into());
    let origin = item.target.as_ref().and_then(|t| t.window.as_ref()).map(|w| (w.frame.x, w.frame.y)).unwrap_or((0.0, 0.0));
    let (x, y) = ((m.to.x - origin.0).round(), (m.to.y - origin.1).round());
    format!("把 {what} 挪到 {onto}（松手处在窗口里 {x}, {y} pt），箭头见概览图")
}

/// 标识：最深元素（角色、名字、值、标识与 DOM），改 Mark 本身的写组件与源码位置，区域列框里的元素。
fn identity(item: &Item) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    if let Some(e) = self_element(item) {
        parts.push(format!("组件 {}", component_text(e)));
    } else if item.kind != ItemKind::Area
        && item.targets.is_none()
        && let Some(deepest) = item.target.as_ref().and_then(|t| t.chain.first())
    {
        parts.push(element_text(deepest));
    }
    if let Some(inside) = item.inside.as_ref().filter(|v| !v.is_empty()) {
        let listed: Vec<String> = inside.iter().take(8).map(element_text).collect();
        let more = if inside.len() > 8 { format!(" 等 {} 个", inside.len()) } else { String::new() };
        parts.push(format!("框内 {}{more}", listed.join("；")));
    }
    (!parts.is_empty()).then(|| parts.join(" · "))
}

// ============================================================================
//  平台目录与时间（只读环境变量，不碰系统 API）
// ============================================================================

fn home() -> PathBuf {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var).map(PathBuf::from).unwrap_or_else(std::env::temp_dir)
}

fn config_dir() -> PathBuf {
    if cfg!(target_os = "macos") {
        home().join("Library").join("Application Support")
    } else if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(|| home().join("AppData").join("Roaming"))
    } else {
        std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| home().join(".config"))
    }
}

/// 默认根目录的名字：~/Mark（Windows %USERPROFILE%\Mark）。不放进「文稿」：那里常被 iCloud、OneDrive 同步或重定向。
const ROOT_NAME: &str = "Mark";

/// 改名失败是因为跨卷（只能复制）。
fn cross_device(e: &std::io::Error) -> bool {
    // macOS / Linux 的 EXDEV 是 18；Windows 的 ERROR_NOT_SAME_DEVICE 是 17
    e.kind() == std::io::ErrorKind::CrossesDevices || e.raw_os_error() == Some(if cfg!(windows) { 17 } else { 18 })
}

/// 整棵目录复制过去（文件与子目录，不跟符号链接）。
fn copy_tree(from: &Path, to: &Path) -> Result<()> {
    fs::create_dir_all(to).map_err(|e| Error::io("没能复制批注文件夹", to, e))?;
    for entry in fs::read_dir(from).map_err(|e| Error::io("没能读批注文件夹", from, e))?.flatten() {
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        let kind = entry.file_type().map_err(|e| Error::io("没能读批注文件夹", &src, e))?;
        if kind.is_dir() {
            copy_tree(&src, &dst)?;
        } else if kind.is_file() {
            fs::copy(&src, &dst).map_err(|e| Error::io("没能复制批注文件", &src, e))?;
        }
    }
    Ok(())
}

/// 核对副本：每个文件都在、大小一样。
fn same_tree(a: &Path, b: &Path) -> Result<()> {
    for entry in fs::read_dir(a).map_err(|e| Error::io("没能读批注文件夹", a, e))?.flatten() {
        let (src, dst) = (entry.path(), b.join(entry.file_name()));
        let kind = entry.file_type().map_err(|e| Error::io("没能读批注文件夹", &src, e))?;
        if kind.is_dir() {
            same_tree(&src, &dst)?;
        } else if kind.is_file() {
            let size = |p: &Path| fs::metadata(p).map(|m| m.len()).ok();
            if size(&src) != size(&dst) {
                return Err(Error::new(format!("复制后核对不上：{}", dst.display())));
            }
        }
    }
    Ok(())
}

/// UTC 的 ISO 8601 时间，精确到秒：2026-12-14T03:00:44Z。
pub fn iso_time(time: SystemTime) -> String {
    let secs = time.duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let (days, rest) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Howard Hinnant 的 civil_from_days。
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", rest / 3_600, rest % 3_600 / 60, rest % 60)
}

// ============================================================================
//  测试
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{App, Display, OverviewRef, Point, Rect, Target, Window};
    use std::time::Duration;

    /// 每个测试一个临时目录，结束时删掉。
    struct Temp(PathBuf);
    impl Temp {
        fn new(tag: &str) -> Self {
            let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let dir = std::env::temp_dir().join(format!("mark-os-{tag}-{}-{nanos}", std::process::id()));
            fs::create_dir_all(&dir).unwrap();
            Temp(dir)
        }
        fn folders(&self) -> Folders {
            let f = Folders::at(self.0.join("config").join("config.json"));
            f.set_root(self.0.join("root").to_str().unwrap()).unwrap();
            f
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn draft(say: &str) -> Draft {
        Draft {
            n: None,
            intent: None,
            point: None,
            kind: ItemKind::Element,
            say: say.into(),
            target: Some(Target {
                app: Some(App { name: "Safari".into(), pid: 512, bundle: Some("com.apple.Safari".into()), process: None }),
                window: Some(Window { title: Some("Apple".into()), frame: Rect { x: 0.0, y: 25.0, w: 1200.0, h: 800.0 } }),
                display: Display { id: "1".into(), frame: Rect { x: 0.0, y: 0.0, w: 1512.0, h: 982.0 }, scale: 2.0 },
                chain: vec![
                    Element {
                        role: "AXButton".into(),
                        label: Some("购买".into()),
                        identifier: Some("buy".into()),
                        frame: Rect { x: 100.0, y: 200.0, w: 64.0, h: 24.0 },
                        ..Default::default()
                    },
                    Element { role: "AXGroup".into(), frame: Rect { x: 90.0, y: 190.0, w: 300.0, h: 100.0 }, ..Default::default() },
                    Element {
                        role: "AXWindow".into(),
                        label: Some("Apple".into()),
                        frame: Rect { x: 0.0, y: 25.0, w: 1200.0, h: 800.0 },
                        ..Default::default()
                    },
                ],
            }),
            area: None,
            text: None,
            ocr: None,
            place: None,
            inside: None,
            overview: None,
            targets: None,
            move_to: None,
            shots: vec!["shots/001-crop.png".into()],
            after: None,
            at: "2026-12-14T03:00:44Z".into(),
        }
    }

    #[test]
    fn default_root_is_home_mark() {
        let t = Temp::new("default");
        let f = Folders::at_home(t.0.join("missing.json"), t.0.join("home"));
        assert_eq!(f.root(), t.0.join("home").join("Mark"));
        // 坏掉的设置文件也回到默认。
        fs::write(t.0.join("bad.json"), b"{oops").unwrap();
        assert_eq!(Folders::at_home(t.0.join("bad.json"), t.0.join("home")).root(), t.0.join("home").join("Mark"));
    }

    #[test]
    fn old_documents_root_moves_to_home_mark_once_and_explicit_root_is_respected() {
        let t = Temp::new("migrate");
        let home = t.0.join("home");
        let old = home.join("Documents").join("Mark");
        fs::create_dir_all(old.join("批注 12-14").join("shots")).unwrap();
        fs::write(old.join("批注 12-14").join("shots").join("001-crop.png"), b"png").unwrap();
        fs::write(old.join("批注 12-14").join("mark.md"), "# 批注").unwrap();
        let f = Folders::at_home(t.0.join("config.json"), home.clone());
        let moved = f.migrate().unwrap().unwrap();
        assert_eq!((PathBuf::from(moved.from), PathBuf::from(moved.to)), (old.clone(), home.join("Mark")));
        assert!(!old.exists());
        assert_eq!(fs::read(home.join("Mark").join("批注 12-14").join("shots").join("001-crop.png")).unwrap(), b"png");
        assert_eq!(f.root(), home.join("Mark"));
        // 只搬一次：再来一次什么都不做
        assert_eq!(f.migrate().unwrap(), None);
        // ~/Mark 已在时不动旧目录
        fs::create_dir_all(&old).unwrap();
        assert_eq!(f.migrate().unwrap(), None);
        assert!(old.is_dir());
        // 用户设过根目录：照它，不搬
        let g = Folders::at_home(t.0.join("chosen.json"), t.0.join("home2"));
        fs::create_dir_all(t.0.join("home2").join("Documents").join("Mark")).unwrap();
        g.set_root(t.0.join("elsewhere").to_str().unwrap()).unwrap();
        assert_eq!(g.migrate().unwrap(), None);
        assert!(t.0.join("home2").join("Documents").join("Mark").is_dir());
        assert_eq!(g.root(), t.0.join("elsewhere"));
    }

    #[test]
    fn cross_volume_copy_is_verified_before_the_old_folder_goes() {
        let t = Temp::new("copy");
        let (a, b) = (t.0.join("a"), t.0.join("b"));
        fs::create_dir_all(a.join("p").join("items")).unwrap();
        fs::write(a.join("p").join("items").join("001.json"), "{}").unwrap();
        copy_tree(&a, &b).unwrap();
        same_tree(&a, &b).unwrap();
        fs::write(b.join("p").join("items").join("001.json"), "{\"n\":1}").unwrap();
        assert!(same_tree(&a, &b).is_err());
    }

    #[test]
    fn changing_root_moves_groups_and_leaves_same_names_with_a_reason() {
        let t = Temp::new("moveroot");
        let f = t.folders();
        let a = f.create_project("官网").unwrap();
        save_item(&a.path, draft("一")).unwrap();
        f.create_project("设置页").unwrap();
        fs::create_dir_all(t.0.join("root").join(".藏起来")).unwrap();
        let to = t.0.join("新家");
        fs::create_dir_all(to.join("设置页")).unwrap();
        let out = move_projects(t.0.join("root").to_str().unwrap(), to.to_str().unwrap()).unwrap();
        assert_eq!(out.moved, vec!["官网".to_owned()]);
        assert_eq!(out.left.len(), 1);
        assert_eq!(out.left[0].name, "设置页");
        assert!(out.left[0].why.contains("同名"));
        // 搬过去的组完整，原处没了；同名的留在原处；点开头的不动
        assert_eq!(items(to.join("官网").to_str().unwrap()).unwrap()[0].say, "一");
        assert!(!t.0.join("root").join("官网").exists());
        assert!(t.0.join("root").join("设置页").is_dir());
        assert!(t.0.join("root").join(".藏起来").is_dir());
        // 换到原根目录里面（或反过来）不搬
        assert!(move_projects(t.0.join("root").to_str().unwrap(), t.0.join("root").join("子").to_str().unwrap()).is_err());
        assert!(move_projects(to.to_str().unwrap(), t.0.to_str().unwrap()).is_err());
        assert!(move_projects("relative", to.to_str().unwrap()).is_err());
    }

    #[test]
    fn cloud_places_are_named_without_the_account() {
        let home = Path::new("/Users/u");
        let never = |_: &Path| false;
        let docs_synced = |d: &Path| d.ends_with("Documents");
        let place = |p: &str, s: &dyn Fn(&Path) -> bool| cloud_place(Path::new(p), home, s);
        assert_eq!(place("/Users/u/Library/Mobile Documents/com~apple~CloudDocs/Mark", &never).as_deref(), Some("iCloud 云盘"));
        assert_eq!(place("/Users/u/Library/CloudStorage/OneDrive-Personal/Mark", &never).as_deref(), Some("OneDrive 云盘"));
        assert_eq!(place("/Users/u/Library/CloudStorage/GoogleDrive-a@b.com/Mark", &never).as_deref(), Some("GoogleDrive 云盘"));
        assert_eq!(place("/Users/u/Documents/Mark", &docs_synced).as_deref(), Some("iCloud 同步的「文稿」"));
        assert_eq!(place("/Users/u/Documents/Mark", &never), None);
        assert_eq!(place("/Users/u/Desktop/Mark", &docs_synced), None);
        assert_eq!(place("/Users/u/Mark", &docs_synced), None);
        assert_eq!(place("/Users/u/DocumentsOld/Mark", &docs_synced), None);
    }

    #[test]
    fn set_root_persists_and_rejects_relative() {
        let t = Temp::new("root");
        let f = t.folders();
        assert_eq!(f.root(), t.0.join("root"));
        assert!(t.0.join("root").is_dir());
        // 换一个 Folders 读同一份设置，仍是同一根目录。
        assert_eq!(Folders::at(t.0.join("config").join("config.json")).root(), t.0.join("root"));
        assert!(f.set_root("relative/path").is_err());
    }

    #[test]
    fn layout_after_create() {
        let t = Temp::new("layout");
        let f = t.folders();
        let p = f.create_project("首页改版").unwrap();
        assert_eq!(p.name, "首页改版");
        assert_eq!(p.items, 0);
        let dir = PathBuf::from(&p.path);
        assert!(dir.join("items").is_dir());
        assert!(dir.join("shots").is_dir());
        assert!(fs::read_to_string(dir.join("mark.md")).unwrap().starts_with("# 首页改版\n"));
        assert!(f.create_project("首页改版").unwrap_err().to_string().contains("同名"));
        assert_eq!(f.projects().unwrap().len(), 1);
    }

    #[test]
    fn numbering_is_never_reused() {
        let t = Temp::new("numbers");
        let f = t.folders();
        let p = f.create_project("p").unwrap().path;
        assert_eq!(save_item(&p, draft("一")).unwrap().n, 1);
        assert_eq!(save_item(&p, draft("二")).unwrap().n, 2);
        assert_eq!(save_item(&p, draft("三")).unwrap().n, 3);
        // 删掉最大号，下一条也不能再用 3。
        delete_item(&p, 3).unwrap();
        assert_eq!(save_item(&p, draft("四")).unwrap().n, 4);
        delete_item(&p, 1).unwrap();
        let ns: Vec<u32> = items(&p).unwrap().iter().map(|i| i.n).collect();
        assert_eq!(ns, vec![2, 4]);
        // 计数文件丢了，也按现存最大号往后排。
        fs::remove_file(Path::new(&p).join("items").join(".next")).unwrap();
        assert_eq!(save_item(&p, draft("五")).unwrap().n, 5);
    }

    #[test]
    fn update_keeps_number_and_rejects_unknown() {
        let t = Temp::new("update");
        let p = t.folders().create_project("p").unwrap().path;
        let first = save_item(&p, draft("旧话")).unwrap();
        let mut again = draft("新话");
        again.n = Some(first.n);
        assert_eq!(save_item(&p, again).unwrap().n, 1);
        let all = items(&p).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].say, "新话");
        let mut ghost = draft("x");
        ghost.n = Some(9);
        assert!(save_item(&p, ghost).is_err());
    }

    #[test]
    fn delete_removes_its_shots_only() {
        let t = Temp::new("delete");
        let p = t.folders().create_project("p").unwrap().path;
        let dir = PathBuf::from(&p);
        save_item(&p, draft("一")).unwrap();
        let mut second = draft("二");
        second.shots = vec!["shots/002-crop.png".into()];
        save_item(&p, second).unwrap();
        for name in ["001-crop.png", "001-overview.png", "002-crop.png"] {
            fs::write(dir.join("shots").join(name), b"png").unwrap();
        }
        delete_item(&p, 1).unwrap();
        assert!(!dir.join("shots/001-crop.png").exists());
        assert!(!dir.join("shots/001-overview.png").exists());
        assert!(dir.join("shots/002-crop.png").exists());
        assert!(!dir.join("items/001.json").exists());
        assert!(delete_item(&p, 1).is_err());
    }

    #[test]
    fn deleting_the_last_item_of_a_window_drops_its_overview() {
        let t = Temp::new("overview");
        let p = t.folders().create_project("p").unwrap().path;
        let dir = PathBuf::from(&p);
        let on = Some(OverviewRef { k: 1, area: Rect { x: 0.0, y: 25.0, w: 1200.0, h: 800.0 } });
        for say in ["一", "二"] {
            save_item(&p, Draft { overview: on, ..draft(say) }).unwrap();
        }
        for name in ["overview-1.png", "window-1.png"] {
            fs::write(dir.join("shots").join(name), b"png").unwrap();
        }
        // 还有第 2 条在这扇窗口上：底图与概览留着（概览由界面层重画）
        delete_item(&p, 1).unwrap();
        assert!(dir.join("shots/overview-1.png").exists() && dir.join("shots/window-1.png").exists());
        delete_item(&p, 2).unwrap();
        assert!(!dir.join("shots/overview-1.png").exists() && !dir.join("shots/window-1.png").exists());
    }

    #[test]
    fn shots_must_stay_inside_project() {
        let t = Temp::new("shots");
        let p = t.folders().create_project("p").unwrap().path;
        for bad in ["../escape.png", "/etc/passwd", ""] {
            let mut d = draft("x");
            d.shots = vec![bad.into()];
            assert!(save_item(&p, d).is_err(), "{bad}");
        }
    }

    #[test]
    fn rename_moves_folder_and_rewrites_title() {
        let t = Temp::new("rename");
        let f = t.folders();
        let p = f.create_project("旧名").unwrap().path;
        save_item(&p, draft("一")).unwrap();
        f.create_project("占用").unwrap();
        assert!(rename_project(&p, "占用").is_err());
        assert!(rename_project(&p, "a/b").is_err());
        let renamed = rename_project(&p, "新名").unwrap();
        assert_eq!(renamed.name, "新名");
        assert_eq!(renamed.items, 1);
        assert!(!Path::new(&p).exists());
        let md = fs::read_to_string(Path::new(&renamed.path).join("mark.md")).unwrap();
        assert!(md.starts_with("# 新名\n"));
        // 只改大小写也行（大小写不敏感的文件系统上是同一个目录）。
        let cased = rename_project(&renamed.path, "新名 V2").unwrap();
        assert_eq!(cased.name, "新名 V2");
    }

    #[test]
    fn unsafe_names_are_rejected() {
        for bad in [
            "",
            "   ",
            "a/b",
            "a\\b",
            "a:b",
            "a*b",
            "a?b",
            "a\"b",
            "a<b",
            "a>b",
            "a|b",
            "CON",
            "con",
            "Nul.txt",
            "COM1",
            "lpt9",
            ".hidden",
            "trailing.",
            "tab\there",
        ] {
            assert!(valid_name(bad).is_err(), "{bad:?} 应被拒绝");
        }
        for good in ["首页改版", "Release 1.2", "console", "COM10", "a-b_c (2)"] {
            assert!(valid_name(good).is_ok(), "{good:?} 应被接受");
        }
        assert_eq!(valid_name("  留白  ").unwrap(), "留白");
        assert!(valid_name(&"长".repeat(121)).is_err());
    }

    #[test]
    fn projects_sorted_newest_first() {
        let t = Temp::new("sorted");
        let f = t.folders();
        let a = f.create_project("a").unwrap().path;
        std::thread::sleep(Duration::from_millis(1100));
        f.create_project("b").unwrap();
        assert_eq!(f.projects().unwrap().iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["b", "a"]);
        std::thread::sleep(Duration::from_millis(1100));
        save_item(&a, draft("新的一条")).unwrap();
        let listed = f.projects().unwrap();
        assert_eq!(listed[0].name, "a");
        assert_eq!(listed[0].items, 1);
        assert!(listed[0].updated_at >= listed[1].updated_at);
    }

    #[test]
    fn atomic_write_leaves_no_temp_files() {
        let t = Temp::new("atomic");
        let p = t.folders().create_project("p").unwrap().path;
        for i in 0..5 {
            save_item(&p, draft(&format!("第 {i} 条"))).unwrap();
        }
        let leftovers: Vec<_> = fs::read_dir(Path::new(&p).join("items"))
            .unwrap()
            .chain(fs::read_dir(&p).unwrap())
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
        // 写不成（目标已是一个文件夹，各平台都改不了名）会报错，也不留下半个文件。
        let blocked = t.0.join("blocked");
        fs::create_dir_all(blocked.join("inside")).unwrap();
        assert!(write_atomic(&blocked, b"{}").is_err());
        let temps = fs::read_dir(&t.0).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).count();
        assert_eq!(temps, 0);
    }

    #[test]
    fn broken_item_is_skipped_and_reported() {
        let t = Temp::new("broken");
        let p = t.folders().create_project("p").unwrap().path;
        save_item(&p, draft("好的")).unwrap();
        fs::write(Path::new(&p).join("items/007.json"), b"{half").unwrap();
        assert_eq!(items(&p).unwrap().len(), 1);
        // 坏文件也占着号：下一条从 8 起，不覆盖它。
        assert_eq!(save_item(&p, draft("再一条")).unwrap().n, 8);
        let md = fs::read_to_string(Path::new(&p).join("mark.md")).unwrap();
        assert!(md.contains("items/007.json 读不了"));
        assert_eq!(fs::read(Path::new(&p).join("items/007.json")).unwrap(), b"{half");
    }

    #[test]
    fn markdown_reads_without_json() {
        let mut item = draft("按钮文案改成「立即购买」\n颜色用品牌红").into_item(1);
        item.text = Some(format!("Buy ``` now {}", "字".repeat(400)));
        item.place = Some("Safari 的「Apple」窗口左上部：窗口内 (100, 175) 64×24 pt".into());
        let area_on = OverviewRef { k: 1, area: Rect { x: 0.0, y: 25.0, w: 1200.0, h: 800.0 } };
        item.overview = Some(area_on);
        if let Some(e) = item.target.as_mut().and_then(|t| t.chain.first_mut()) {
            e.dom_id = Some("buy-now".into());
            e.dom_classes = Some(vec!["btn".into(), "primary".into()]);
        }
        let mut area = draft("这块太挤").into_item(2);
        area.kind = ItemKind::Area;
        area.area = Some(Rect { x: 10.0, y: 20.5, w: 300.0, h: 120.0 });
        area.overview = Some(area_on);
        area.shots = vec!["shots/002-context.png".into(), "shots/002 crop.png".into()];
        area.place = Some("Safari 的「Apple」窗口左上部：窗口内 (10, -4.5) 300×120 pt，宽 1%–26%，高 0%–15%".into());
        area.inside = Some(vec![Element {
            role: "AXButton".into(),
            label: Some("购买".into()),
            frame: Rect { x: 100.0, y: 200.0, w: 64.0, h: 24.0 },
            ..Default::default()
        }]);
        area.text = Some("立即购夹".into()); // 截图识别认错了一个字
        area.ocr = Some(true);
        assert!(!render_markdown("首页", std::slice::from_ref(&item), &[], None).contains("从截图里认出来"), "都是原文时不说");
        let md = render_markdown("首页", &[item, area], &[], None);
        for expected in [
            "# 首页\n",
            "共 2 条",
            "- 应用：Safari（com.apple.Safari）\n",
            "- 概览 1：![概览 1](<shots/overview-1.png>) Safari「Apple」，第 1、2 条",
            "先看概览图",
            "图片路径相对本文件。",
            "## 1 · 元素 · Safari",
            "> 按钮文案改成「立即购买」\n> 颜色用品牌红\n\n- 可搜文字：Buy ``` now 字",
            "- 标识：AXButton「购买」 #buy DOM#buy-now .btn.primary\n- 位置：Safari 的「Apple」窗口左上部",
            "- 图：概览 1 第 1 号；细节 ![1](<shots/001-crop.png>)",
            "## 2 · 区域 · Safari",
            "「识别的字」是从截图里认出来的字，可能认错：搜不到就拆成短词再搜，与图对不上时以图为准。",
            "## 2 · 区域 · Safari\n\n> 这块太挤\n\n- 识别的字：立即购夹\n- 标识：框内 AXButton「购买」",
            "- 图：概览 1 第 2 号；全貌 ![2](<shots/002-context.png>)；图片 ![2](<shots/002 crop.png>)",
        ] {
            assert!(md.contains(expected), "缺少 {expected:?}\n---\n{md}");
        }
        // 可搜文字截到 300 字；进程号、显示器、全局坐标与时间不进 mark.md（留在 JSON）
        let searchable = md.lines().find(|l| l.starts_with("- 可搜文字：")).unwrap();
        assert!(searchable.chars().count() <= "- 可搜文字：".chars().count() + 301, "{searchable}");
        for absent in ["pid", "显示器", "时间：", "(0, 25) 1200×800", "- 层级"] {
            assert!(!md.contains(absent), "不该有 {absent:?}\n---\n{md}");
        }
    }

    #[test]
    fn markdown_lists_group_parts_and_moves() {
        let button = |label: &str, x: f64| Element {
            role: "AXButton".into(),
            label: Some(label.into()),
            frame: Rect { x, y: 300.0, w: 80.0, h: 30.0 },
            ..Default::default()
        };
        let mut group = draft("这三个按钮对齐").into_item(3);
        let base = group.target.clone().unwrap();
        group.targets = Some(
            ["左", "中", "右"]
                .iter()
                .enumerate()
                .map(|(i, l)| Target { chain: vec![button(l, 100.0 + 100.0 * i as f64)], ..base.clone() })
                .collect(),
        );
        group.target = group.targets.as_ref().unwrap().first().cloned();
        let mut moved = draft("").into_item(4);
        moved.target.as_mut().unwrap().chain = vec![button("购买", 100.0)];
        let win = moved.target.as_ref().unwrap().window.as_ref().unwrap().frame;
        moved.move_to = Some(MoveTo {
            from: Rect { x: 100.0, y: 300.0, w: 80.0, h: 30.0 },
            to: Point { x: win.x + 40.0, y: win.y + 60.0 },
            onto: Some(Element { role: "AXGroup".into(), label: Some("页头".into()), ..Default::default() }),
        });
        let md = render_markdown("p", &[group, moved], &[], None);
        for expected in [
            "  - 3a：AXButton「左」\n  - 3b：AXButton「中」\n  - 3c：AXButton「右」",
            "- 挪动：把 AXButton「购买」 挪到 AXGroup「页头」（松手处在窗口里 40, 60 pt），箭头见概览图",
        ] {
            assert!(md.contains(expected), "缺少 {expected:?}\n---\n{md}");
        }
        // 合成的一条不再单列第一个元素的标识（下面逐个列了）
        assert!(!md.contains("- 标识：AXButton「左」"), "{md}");
        assert_eq!((part_letter(0), part_letter(2), part_letter(26)), ("a".into(), "c".into(), "aa".into()));
    }

    #[test]
    fn markdown_pairs_after_shots_with_before_and_says_why_one_is_missing() {
        let mut shot = draft("按钮改成蓝色").into_item(1);
        shot.after = Some(After {
            shot: Some("shots/001-after.png".into()),
            before: Some("shots/001-crop.png".into()),
            missing: None,
            at: "2026-12-14T04:00:00Z".into(),
        });
        let mut gone = draft("标题加粗").into_item(2);
        gone.after = Some(After { missing: Some("没找到窗口「Apple」".into()), at: "2026-12-14T04:00:00Z".into(), ..Default::default() });
        let md = render_markdown("p", &[shot, gone], &[], None);
        for expected in [
            "- 改后：![改后 1](<shots/001-after.png>)，对照改前的细节 ![1](<shots/001-crop.png>)",
            "- 改后：没拍成，没找到窗口「Apple」",
        ] {
            assert!(md.contains(expected), "缺少 {expected:?}\n---\n{md}");
        }
        // 改后图只能在项目里
        let t = Temp::new("after");
        let project = t.folders().create_project("p").unwrap();
        let mut outside = draft("x");
        outside.after = Some(After { shot: Some("../x.png".into()), at: "t".into(), ..Default::default() });
        assert!(save_item(&project.path, outside).is_err());
    }

    #[test]
    fn markdown_lists_changes_to_mark_itself() {
        let mut own = draft("抓手离按钮太近").into_item(3);
        own.intent = Some(Intent::ChangeSoftware);
        own.target.as_mut().unwrap().chain = vec![Element {
            role: "Mark".into(),
            label: Some("抓手".into()),
            component: Some("Grip".into()),
            source: Some("Handle.tsx:52".into()),
            frame: Rect { x: 700.0, y: 40.0, w: 10.0, h: 14.0 },
            ..Default::default()
        }];
        let other = draft("别的应用").into_item(4);
        let md = render_markdown("p", &[own, other], &[], Some("/src/stem/mark-nsh"));
        for expected in [
            "## 改 Mark 本身（1 条）",
            "Mark 源码在 `/src/stem/mark-nsh`",
            "- 第 3 条 · Grip · `Handle.tsx:52`：抓手离按钮太近",
            "- 标识：组件 Grip · `Handle.tsx:52`",
        ] {
            assert!(
                md.contains(expected),
                "缺少 {expected:?}
---
{md}"
            );
        }
        assert_eq!(md.matches("第 4 条").count(), 0, "外部批注不进这一节");
        // 发行版找不到源码时不写目录，组件照列
        assert!(!render_markdown("p", &[], &[], None).contains("改 Mark 本身"));
    }

    #[test]
    fn pasted_image_needs_no_target_but_others_do() {
        let t = Temp::new("image");
        let p = t.folders().create_project("p").unwrap().path;
        let mut image = draft("");
        image.kind = ItemKind::Image;
        image.target = None;
        image.shots = vec!["shots/001-paste.png".into()];
        let saved = save_item(&p, image).unwrap();
        assert_eq!(saved.n, 1);
        assert!(saved.target.is_none());
        let md = fs::read_to_string(Path::new(&p).join("mark.md")).unwrap();
        assert!(md.contains("## 1 · 图片\n"), "{md}");
        assert!(md.contains("- 图：粘贴的图 ![1](<shots/001-paste.png>)"), "{md}");
        let mut lost = draft("没有目标的元素");
        lost.target = None;
        assert!(save_item(&p, lost).is_err());
        // 旧文件里的 target 照常读回
        assert!(items(&p).unwrap()[0].target.is_none());
    }

    #[test]
    fn pasted_images_are_numbered_and_linked_from_the_note() {
        assert_eq!(pasted_number("shots/001-paste.png"), Some(1));
        assert_eq!(pasted_number("shots/012-paste-3.png"), Some(3));
        assert_eq!(pasted_number("shots/001-crop.png"), None);
        let t = Temp::new("links");
        let p = t.folders().create_project("p").unwrap().path;
        let mut d = draft("按钮换成 [图片 #2] 的样子，别像 [图片 #9]");
        d.shots = vec!["shots/001-paste.png".into(), "shots/001-paste-2.png".into()];
        save_item(&p, d).unwrap();
        let md = fs::read_to_string(Path::new(&p).join("mark.md")).unwrap();
        // 有那张图的写成链接，没有的原样留着
        assert!(md.contains("> 按钮换成 [图片 #2](<shots/001-paste-2.png>) 的样子，别像 [图片 #9]\n"), "{md}");
    }

    #[test]
    fn delete_shot_only_removes_unreferenced_pngs_in_shots() {
        let t = Temp::new("unshot");
        let p = t.folders().create_project("p").unwrap().path;
        let shots = Path::new(&p).join("shots");
        fs::create_dir_all(&shots).unwrap();
        fs::write(shots.join("001-paste.png"), b"png").unwrap();
        fs::write(shots.join("001-paste-2.png"), b"png").unwrap();
        let mut d = draft("一");
        d.shots = vec!["shots/001-paste.png".into()];
        save_item(&p, d).unwrap();
        // 还有批注引用、跳出 shots/、不是 PNG：都不删
        assert!(delete_shot(&p, "shots/001-paste.png").is_err());
        assert!(delete_shot(&p, "shots/../items/001.json").is_err());
        assert!(delete_shot(&p, "items/001.json").is_err());
        assert!(shots.join("001-paste.png").exists());
        // 没人引用的删掉；已经不在也算删成
        delete_shot(&p, "shots/001-paste-2.png").unwrap();
        assert!(!shots.join("001-paste-2.png").exists());
        delete_shot(&p, "shots/001-paste-2.png").unwrap();
    }

    #[test]
    fn iso_time_formats_utc() {
        assert_eq!(iso_time(UNIX_EPOCH), "1970-01-01T00:00:00Z");
        assert_eq!(iso_time(UNIX_EPOCH + Duration::from_secs(1_797_217_244)), "2026-12-14T03:00:44Z");
        assert_eq!(iso_time(UNIX_EPOCH + Duration::from_secs(951_782_400)), "2000-02-29T00:00:00Z");
    }
}
