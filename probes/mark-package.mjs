// [INPUT]: 依赖 mark-nsh/nsh.json（版本、图标、更新源）与 nsh package 的产物 mark-nsh/.nsh/out/；只用 Node 自带模块，macOS 上另调系统的 plutil 与 sips。
// [OUTPUT]: `node probes/mark-package.mjs [产物目录]`。打好的包缺图标、版本号不是 semver、配了更新源却没写出给更新器的压缩包时，逐条列出并以 1 退出。
// [POS]: 发布前的关卡。CI 在两个平台打包后都跑它，mark-nsh/package.sh 打完也跑：没图标的包不许发出去。
//        macOS：Info.plist 写了 CFBundleIconFile，Resources 里有这个 .icns，系统（sips）读得出不小于 512 的图。
//        Windows：Mark.exe 的资源里有图标组（RT_GROUP_ICON），资源管理器和任务栏才有图标。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../mark-nsh/", import.meta.url));
const out = process.argv[2] ?? join(app, ".nsh/out"); // 可传别的目录：核对下载来的发布包
const config = JSON.parse(readFileSync(join(app, "nsh.json"), "utf8"));
const problems = [];
const fail = (text) => problems.push(text);

// ---- nsh.json：版本号与图标 ----
// semver 的数字段不许有前导零（0.4.003 不算），否则更新器比不了版本
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-.]+)?$/;
if (!SEMVER.test(config.version ?? "")) fail(`nsh.json 的 version「${config.version}」不是 semver`);
if (typeof config.icon !== "string" || !existsSync(join(app, config.icon))) fail("nsh.json 没写 icon，或图标文件不存在");

// ---- 打好的包 ----
const files = existsSync(out) ? readdirSync(out) : [];
if (process.platform === "darwin") checkMac();
else if (process.platform === "win32") checkWindows();
else fail(`不认识的平台 ${process.platform}`);

function checkMac() {
  const bundle = join(out, `${config.name}.app`);
  if (!existsSync(bundle)) return fail(`没找到 ${bundle}，先打包`);
  const plist = JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", join(bundle, "Contents/Info.plist")], { encoding: "utf8" }));
  const name = plist.CFBundleIconFile;
  if (!name) return fail("Info.plist 没写 CFBundleIconFile：系统设置的列表里 Mark 会没有图标");
  const icns = join(bundle, "Contents/Resources", name.endsWith(".icns") ? name : `${name}.icns`);
  if (!existsSync(icns)) return fail(`Info.plist 指向的 ${icns} 不存在`);
  if (readFileSync(icns).subarray(0, 4).toString("latin1") !== "icns") return fail(`${icns} 不是 icns 文件`);
  let width = 0;
  try {
    const text = execFileSync("/usr/bin/sips", ["-g", "pixelWidth", icns], { encoding: "utf8" });
    width = Number(/pixelWidth:\s*(\d+)/.exec(text)?.[1] ?? 0);
  } catch {}
  if (width < 512) fail(`系统读不出 ${icns} 的图，或图太小（${width}px）`);
  if (config.updater && !files.some((f) => /-macos-[a-z0-9_]+\.tar\.gz$/.test(f)))
    fail("配了 updater 却没写出给更新器的 .tar.gz（macOS 要用 --sign 打包）");
}

function checkWindows() {
  const exe = findExe(out);
  if (!exe) return fail(`在 ${out} 里没找到 ${config.name}.exe，先打包`);
  if (!hasIconGroup(readFileSync(exe))) fail(`${exe} 里没有图标：资源管理器和任务栏会显示默认图标`);
  if (config.updater && !files.some((f) => /-windows-[a-z0-9_]+\.zip$/.test(f)))
    fail("配了 updater 却没写出给更新器的 .zip");
}

function findExe(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findExe(path);
      if (found) return found;
    } else if (entry.name === `${config.name}.exe`) return path;
  }
  return null;
}

// PE 资源目录的第一层是资源类型；14 是 RT_GROUP_ICON
function hasIconGroup(pe) {
  if (pe.readUInt16LE(0) !== 0x5a4d) return false;
  const nt = pe.readUInt32LE(0x3c);
  if (pe.readUInt32LE(nt) !== 0x4550) return false;
  const sections = pe.readUInt16LE(nt + 6);
  const optSize = pe.readUInt16LE(nt + 20);
  const opt = nt + 24;
  const dirs = opt + (pe.readUInt16LE(opt) === 0x20b ? 112 : 96);
  const rva = pe.readUInt32LE(dirs + 2 * 8); // 第 3 项是资源表
  if (!rva) return false;
  for (let i = 0; i < sections; i++) {
    const s = opt + optSize + i * 40;
    const va = pe.readUInt32LE(s + 12);
    const size = Math.max(pe.readUInt32LE(s + 8), pe.readUInt32LE(s + 16));
    if (rva < va || rva >= va + size) continue;
    const root = pe.readUInt32LE(s + 20) + (rva - va);
    const count = pe.readUInt16LE(root + 12) + pe.readUInt16LE(root + 14);
    for (let k = 0; k < count; k++) if (pe.readUInt32LE(root + 16 + k * 8) === 14) return true;
    return false;
  }
  return false;
}

if (problems.length) {
  for (const p of problems) console.error(`✗ ${p}`);
  process.exit(1);
}
console.log(`✓ ${config.name} ${config.version} 的包有图标${config.updater ? "，也有给更新器的压缩包" : ""}`);
