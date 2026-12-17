// [INPUT]: 依赖 serde 的序列化；开启 nsh 特性时依赖 nsh-core 的 JsObject / PropEnum 派生。
// [OUTPUT]: 提供 Point、Rect、Element、App、Window、Display、Target、Shot、Size、Snap（截图截下的一整块屏）、CaptureOptions、Keep、Kept、Overview、OverviewMark、OverviewRef、MoveTo、TextRead、TextSource、Line、Permissions、
//           PushKey、Heard、PermissionKind、Project、Item、ItemKind、Draft、RootMove、Moved / Left（换根目录时搬组的结果），与 os.ts 的同名类型一一对应；is_host_name 与 App::named（通用宿主改用认得的名字）。
// [POS]: 在 mark-os 中定义跨平台数据形状。fs、mac、win 与 lib 都只用这里的类型。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
//
// 字段名在 JS 里是驼峰（JsObject 自动换），在 JSON 文件里也用驼峰（serde rename_all），两边一致。
// 可选字段为 None 时不出现在对象里（skip_none / skip_serializing_if），对应 TS 的 `x?: T`。

use serde::{Deserialize, Serialize};

#[cfg(feature = "nsh")]
use nsh_core::prelude::{JsObject, PropEnum};

/// 全局逻辑点。原点为主屏左上角，y 向下。
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// 矩形：左上角加宽高，单位同 Point。
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn contains(&self, p: Point) -> bool {
        p.x >= self.x && p.y >= self.y && p.x < self.x + self.w && p.y < self.y + self.h
    }

    pub fn area(&self) -> f64 {
        self.w.max(0.0) * self.h.max(0.0)
    }

    pub fn center(&self) -> Point {
        Point { x: self.x + self.w / 2.0, y: self.y + self.h / 2.0 }
    }

    /// 两个矩形的交集；不相交返回 None。
    pub fn intersect(&self, other: &Rect) -> Option<Rect> {
        let x = self.x.max(other.x);
        let y = self.y.max(other.y);
        let r = (self.x + self.w).min(other.x + other.w);
        let b = (self.y + self.h).min(other.y + other.h);
        (r > x && b > y).then_some(Rect { x, y, w: r - x, h: b - y })
    }

    /// 选区与框选是否足够重合：选区 65% 落在框内，且占框的 40%。
    /// 防止把同窗口里的旧选区当成新框里的字。沿用旧 Swift 版的阈值。
    pub fn matches_selection(&self, selection: &Rect) -> bool {
        match self.intersect(selection) {
            Some(common) => common.area() >= selection.area() * 0.65 && common.area() >= self.area() * 0.4,
            None => false,
        }
    }
}

/// 屏幕上的一个界面元素。role 用系统原名（AXRole / UIA ControlType）。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
#[serde(rename_all = "camelCase")]
pub struct Element {
    pub role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub identifier: Option<String>,
    /// 网页元素的 DOM id 与 class（Safari / Chromium 的 AXDOMIdentifier、AXDOMClassList）：Agent 拿它 grep 代码。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub dom_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub dom_classes: Option<Vec<String>>,
    pub frame: Rect,
    /// 只在 Mark 自己的界面上：组件名，由界面层填。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub component: Option<String>,
    /// 只在 Mark 自己的界面上、开发版：源码位置「文件:行」，相对 Mark 源码目录。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub source: Option<String>,
}

/// 指向的应用。bundle：macOS Bundle ID / Windows 可执行文件名。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct App {
    pub name: String,
    pub pid: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub bundle: Option<String>,
    /// 进程自己的名字，与 name 不同时才有：name 是用户认得的名字（通用宿主如 nsh-macos-host、electron、python
    /// 改用包的显示名或窗口标题），这里留着原样，便于定位进程。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub process: Option<String>,
}

/// 通用宿主的进程名：一个进程名下跑着各种应用，名字说明不了是哪个。
const HOSTS: [&str; 10] = ["nsh-macos-host", "nsh", "electron", "java", "python", "node", "deno", "bun", "ruby", "wine"];

/// 名字是不是通用宿主（不分大小写；python3.12 之类带版本号的也算）。
pub fn is_host_name(name: &str) -> bool {
    let n = name.trim().to_lowercase();
    HOSTS.iter().any(|h| n == *h || (n.starts_with(h) && n[h.len()..].chars().all(|c| c.is_ascii_digit() || c == '.' || c == '-')))
}

impl App {
    /// 用户认得的名字：进程名是通用宿主时，依次改用包的显示名、窗口标题；都不像样就保留进程名。
    /// 换了名字时把原来的进程名记进 process。
    pub fn named(mut self, bundle_name: Option<&str>, title: Option<&str>) -> App {
        if !is_host_name(&self.name) {
            return self;
        }
        let better = [bundle_name, title].into_iter().flatten().map(str::trim).find(|s| !s.is_empty() && !is_host_name(s));
        if let Some(better) = better {
            self.process = Some(std::mem::replace(&mut self.name, better.to_owned()));
        }
        self
    }
}

/// 指向的窗口。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Window {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub title: Option<String>,
    pub frame: Rect,
}

/// 点所在的显示器。scale 为像素 / 点。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Display {
    pub id: String,
    pub frame: Rect,
    pub scale: f64,
}

/// 指向时的现场。chain[0] 最深，逐级往上直到窗口。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Target {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub app: Option<App>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub window: Option<Window>,
    pub display: Display,
    pub chain: Vec<Element>,
}

/// 批注文件夹搬了家：从 from 搬到 to（都是绝对路径）。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct RootMove {
    pub from: String,
    pub to: String,
}

/// 换根目录时把原来的组搬过去的结果：搬成的组名，与留在原处的组（名字与原因）。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Moved {
    pub moved: Vec<String>,
    pub left: Vec<Left>,
}

/// 没搬的一组：名字与一句原因。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Left {
    pub name: String,
    pub why: String,
}

/// 截图的落盘结果。pixels 为实际像素。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Shot {
    pub path: String,
    pub pixels: Size,
}

/// 截图时截下的一整块屏：它覆盖的全局范围（pt）、每 pt 几个像素、原分辨率的图与缩小的打码底图（都是绝对路径的 PNG），打码底图每 pt 几个像素。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
#[serde(rename_all = "camelCase")]
pub struct Snap {
    pub frame: Rect,
    pub scale: f64,
    pub image: String,
    pub blur: String,
    pub blur_scale: f64,
}

/// capture 的选项。includeSelf：截图里保留 Mark 自己的窗口（标注 Mark 本身时用），默认 false。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
#[serde(rename_all = "camelCase")]
pub struct CaptureOptions {
    #[serde(default)]
    pub include_self: Option<bool>,
}

/// keepFrozen 的入参：从选中那一刻冻结的整屏里切出要留的图。全部为全局逻辑点，dest 为绝对路径的 .png。
/// context：目标窗口（没有窗口为整屏）；marks：这一条在图上画什么（与概览图上的一样：框、点下处的圈、挪动的箭头，编号牌如 "3"、"3a"）。
/// bases：这扇窗口已有的底图（概览图 overview-<k>.png 由它加上各条的框画成），拿这次的画面挨个比，对上就沿用。
/// base_dest：都对不上（窗口换了页面）时把这次的画面写成新底图（1× 逻辑点大小，长边 ≤ 1568），另起一张概览。
/// context_dest：这一条自己的全貌图（带框），只在没给底图，或对上的那张 crowded（框嵌套、重叠得厉害）时写。
/// crop_dest：局部细节图，原分辨率、长边 ≤ 1024；不给就不写（选中的范围大时不需要）。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
#[serde(rename_all = "camelCase")]
pub struct Keep {
    pub crop: Rect,
    pub context: Rect,
    pub marks: Vec<OverviewMark>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub crop_dest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub context_dest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub base_dest: Option<String>,
    #[serde(default)]
    pub bases: Vec<Base>,
}

/// 一张已有的窗口底图：路径，与这一条的框落在它的概览上会不会和别的框挤在一起。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Base {
    pub path: String,
    #[serde(default)]
    pub crowded: bool,
}

/// keepFrozen 的结果：写下的图，与这次画面和窗口底图的关系（new：对不上已有的，刚写下新底图；same：和 bases[base] 一样；
/// none：没给底图）。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Kept {
    pub shots: Vec<Shot>,
    pub scene: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub base: Option<u32>,
}

/// 概览图上的一条：范围（全局 pt）、编号牌上的字、是不是点下处（画圈）、「挪到这里」的终点。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct OverviewMark {
    pub rect: Rect,
    pub label: String,
    #[serde(default)]
    pub point: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub to: Option<Point>,
}

/// renderOverview 的入参：底图（PNG）、它覆盖的全局范围、要画的各条、写到哪。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Overview {
    pub base: String,
    pub covered: Rect,
    pub marks: Vec<OverviewMark>,
    pub dest: String,
}

/// 像素尺寸。
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Size {
    pub w: f64,
    pub h: f64,
}

/// 文字的来源：原生选区或 OCR。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(PropEnum))]
#[serde(rename_all = "camelCase")]
pub enum TextSource {
    #[default]
    Selection,
    Ocr,
}

/// 一行文字及其全局位置。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Line {
    pub text: String,
    pub frame: Rect,
    /// 逐字的横向分界（全局 pt）：第 i 个字（UTF-16 单位）从 cuts[i] 到 cuts[i+1]，共 len+1 个。
    /// 只有 text_layout 给，供「框文字」像选字一样从某个字选到某个字；拿不准的字按行宽均分。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cuts: Option<Vec<f64>>,
}

/// 读到的文字。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct TextRead {
    pub text: String,
    pub source: TextSource,
    pub lines: Vec<Line>,
}

/// 四项系统授权：辅助功能、屏幕录制，按住说话另要麦克风与语音识别。Windows 上都无需授权，恒为 true。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Permissions {
    pub accessibility: bool,
    pub screen: bool,
    pub microphone: bool,
    pub speech: bool,
}

/// 按住说话用哪个键：⌃（Windows Ctrl，默认）或 fn（只有 macOS 读得到）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(PropEnum))]
#[serde(rename_all = "camelCase")]
pub enum TalkKey {
    #[default]
    Control,
    Fn,
}

/// 按住说话键（默认 macOS 为 ⌃、Windows 为 Ctrl；macOS 可换成 fn）的现状：按着没有、是不是单独按着（按下后没再按别的键）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct PushKey {
    pub held: bool,
    pub alone: bool,
}

/// 按住说话听到的：字（边说边更新）、最近的响度 0–1（波形用）、识别结束没有、出错的一句话、用的语言。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Heard {
    pub text: String,
    pub level: f64,
    pub done: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub error: Option<String>,
    pub lang: String,
}

/// 要打开的系统设置面板。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(PropEnum))]
#[serde(rename_all = "camelCase")]
pub enum PermissionKind {
    Accessibility,
    Screen,
    Microphone,
    Speech,
}

/// 一个项目文件夹的摘要。updatedAt 为 ISO 时间（UTC）。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub name: String,
    pub path: String,
    pub items: u32,
    pub updated_at: String,
}

/// 批注的种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(PropEnum))]
#[serde(rename_all = "camelCase")]
pub enum ItemKind {
    #[default]
    Element,
    Area,
    Point,
    Text,
    /// 直接粘贴进项目的一张图，不指向屏幕上的任何东西（没有 target）。
    Image,
}

/// 批注的意图：改软件本身，还是处理软件里的内容。与 contracts/annotation.ts 同义。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(PropEnum))]
pub enum Intent {
    #[serde(rename = "change-software")]
    #[cfg_attr(feature = "nsh", prop(rename = "change-software"))]
    ChangeSoftware,
    #[serde(rename = "act-on-content")]
    #[cfg_attr(feature = "nsh", prop(rename = "act-on-content"))]
    ActOnContent,
}

/// 一条批注，即 items/NNN.json 的内容。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Item {
    /// 项目内编号，从 1 起，删除后不复用。
    pub n: u32,
    /// 指向 Mark 自己的界面时为 change-software；其余暂不标。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub intent: Option<Intent>,
    pub kind: ItemKind,
    /// 用户写的话。
    pub say: String,
    /// 指向时的现场。只有 kind 为 image 时可以没有。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub target: Option<Target>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub area: Option<Rect>,
    /// 选中的是整扇窗口（或几乎整扇）时，点下的那一点：整扇窗口说明不了位置，这一点说明人指的是哪儿。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub point: Option<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub text: Option<String>,
    /// text 是截图识别出来的（不是界面上的原文）：可能认错字，mark.md 里另写一行，叫 Agent 以图为准。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub ocr: Option<bool>,
    /// 给人与 Agent 读的位置：应用、窗口与范围在窗口里的方位（pt 与百分比）。界面层在选中时写好。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub place: Option<String>,
    /// 完整落在框里的界面元素（至多 20 个），只有区域有。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub inside: Option<Vec<Element>>,
    /// 画在哪张概览图上：shots/overview-<k>.png，与它的窗口底图覆盖的全局范围。同一扇窗口同一画面的几条共用一张。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub overview: Option<OverviewRef>,
    /// ⇧ 单击合成一条的几个元素（两个以上，按选中先后，即 a、b、c…）；每个的 chain[0] 是那个元素。target 是第一个。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub targets: Option<Vec<Target>>,
    /// ⌘ 拖动：把 target 的元素挪到哪里。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub move_to: Option<MoveTo>,
    /// 相对项目文件夹的路径。
    pub shots: Vec<String>,
    /// 改完后拍的改后图（与改前对照）；没拍过时没有。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub after: Option<After>,
    /// ISO 时间。
    pub at: String,
}

/// 一条的改后图：shot 为 shots/NNN-after.png，before 为对照的改前图（细节图、全貌图或概览图）；
/// 没拍成时没有 shot，missing 说为什么（没找到窗口……）。at 为拍的时间。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct After {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub shot: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub before: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub missing: Option<String>,
    pub at: String,
}

/// reshoot 的入参：按应用包名与窗口标题找回标注时那扇窗口；was 为它当时的全局范围，area 为改前图覆盖的全局范围（当时），
/// before 为改前图（绝对路径，改后图按它的像素密度出），dest 为改后图写到哪（绝对路径 .png）。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Reshoot {
    pub bundle: String,
    pub title: String,
    pub was: Rect,
    pub area: Rect,
    pub before: String,
    pub dest: String,
}

/// 「把它挪到这里」：from 为拖起的元素范围，to 为松手处（全局 pt），onto 为松手处最深的元素（说得出挪到谁上面）。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
#[serde(rename_all = "camelCase")]
pub struct MoveTo {
    pub from: Rect,
    pub to: Point,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "nsh", prop(skip_none))]
    pub onto: Option<Element>,
}

/// 一条批注所在的概览图：编号 k 与底图覆盖的全局范围（画框时按它换算）。
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct OverviewRef {
    pub k: u32,
    pub area: Rect,
}

/// saveItem 的入参：无 n 为新增，有 n 为改写这一条。
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "nsh", derive(JsObject))]
pub struct Draft {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub n: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intent: Option<Intent>,
    pub kind: ItemKind,
    pub say: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<Target>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub area: Option<Rect>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub point: Option<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ocr: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inside: Option<Vec<Element>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overview: Option<OverviewRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub targets: Option<Vec<Target>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub move_to: Option<MoveTo>,
    pub shots: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<After>,
    pub at: String,
}

impl Draft {
    pub fn into_item(self, n: u32) -> Item {
        Item {
            n,
            intent: self.intent,
            kind: self.kind,
            say: self.say,
            target: self.target,
            area: self.area,
            point: self.point,
            text: self.text,
            ocr: self.ocr,
            place: self.place,
            inside: self.inside,
            overview: self.overview,
            targets: self.targets,
            move_to: self.move_to,
            shots: self.shots,
            after: self.after,
            at: self.at,
        }
    }
}

#[cfg(test)]
mod app_name_tests {
    use super::*;

    fn app(name: &str) -> App {
        App { name: name.into(), pid: 7, bundle: None, process: None }
    }

    #[test]
    fn generic_hosts_take_the_bundle_name_or_window_title_and_keep_the_process_name() {
        assert!(is_host_name("nsh-macos-host") && is_host_name("Electron") && is_host_name("python3.12") && is_host_name("java"));
        assert!(!is_host_name("Looper") && !is_host_name("Safari") && !is_host_name("Javanese Notes"));
        // 包名说明不了（还是宿主名）时用窗口标题
        let looper = app("nsh-macos-host").named(Some("nsh-macos-host"), Some("Looper"));
        assert_eq!((looper.name.as_str(), looper.process.as_deref()), ("Looper", Some("nsh-macos-host")));
        // 包有显示名就用它
        let code = app("Electron").named(Some("Visual Studio Code"), Some("main.rs — stem"));
        assert_eq!((code.name.as_str(), code.process.as_deref()), ("Visual Studio Code", Some("Electron")));
        // 普通应用不动；没有更好的名字也不动
        assert_eq!(app("Safari").named(None, Some("Apple")), app("Safari"));
        assert_eq!(app("java").named(None, Some("  ")), app("java"));
    }
}
