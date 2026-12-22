// [INPUT]: 依赖 std 的文件与进程；macOS 上调用系统自带的 /usr/bin/codesign 与 /usr/bin/tar。
// [OUTPUT]: 提供 update_signer（下好的新版本与正在跑的 Mark 是不是同一个签名；不是时给一句原因），
//           以及供 mac 与测试使用的 own_app / keeps_signer / designated_requirement / satisfies / newest_download。
// [POS]: 应用内更新在 macOS 上的最后一道关。NSH 的更新器核对清单签名、版本、大小与 SHA-256，装之前只验新 app 的签名「有效」
//        （ad hoc 也算有效）。可 macOS 的辅助功能、屏幕录制等授权绑在代码签名上：换成没签名或别人签的 Mark，授权全掉。
//        所以装之前另验一次：正在跑的 Mark 有稳定签名（本机 package.sh 用 Apple Development 签的）时，新 app 必须满足它的
//        指定要求（designated requirement，含团队与证书），不然不装，免得 GitHub 上 ad hoc 的包换掉它、授权全掉。
//        正在跑的是 ad hoc 签名（GitHub 下载的包，要求只是 cdhash）时照装：它的授权只认这一个构建，手动下载新版也一样要重开，
//        Mark 重启后自己请用户再开辅助功能。核对不了稳定签名的也拒绝（宁可不更新）。
//        下好的包在 NSH 的数据目录 updates/ 下：整包 download-<sha256>，增量拼出的 delta-<sha256>.tar；取最新的那个解到临时目录里验。
//        Windows 没有绑签名的授权，不验。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md

use std::path::{Path, PathBuf};

/// 下好的更新能不能装：None 是同一个签名，可以装；Some 是不能装的原因（一句话，给界面直接写）。
/// app_id 是 nsh.json 的 id（NSH 的数据目录按它取名）。只在 macOS 上验，别处恒为 None。
pub fn update_signer(app_id: &str) -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        mac::check(app_id).err()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app_id;
        None
    }
}

/// 正在跑的 Mark 的授权跟着签名身份走（不随构建变）时，新版本必须同一签名；ad hoc 的要求是 cdhash，只认这一个构建。
pub fn keeps_signer(requirement: &str) -> bool {
    !requirement.starts_with("cdhash")
}

/// updates/ 下最新的一份下好的包（整包或增量拼好的 tar），没有为 None。未下完的 .part 与锁文件不算。
pub fn newest_download(updates: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(updates).ok()?;
    entries
        .flatten()
        .filter(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            let hex = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_hexdigit());
            name.strip_prefix("download-").is_some_and(hex)
                || name.strip_prefix("delta-").and_then(|s| s.strip_suffix(".tar")).is_some_and(hex)
        })
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .max_by_key(|(at, _)| *at)
        .map(|(_, path)| path)
}

#[cfg(target_os = "macos")]
pub use mac::{designated_requirement, own_app, satisfies};

#[cfg(target_os = "macos")]
mod mac {
    use super::{keeps_signer, newest_download};
    use std::path::{Path, PathBuf};
    use std::process::Command;

    const FROM_SOURCE: &str = "请从源码构建更新";

    pub(super) fn check(app_id: &str) -> Result<(), String> {
        let own = own_app().ok_or_else(|| format!("开发版不能自己更新，{FROM_SOURCE}"))?;
        let requirement = designated_requirement(&own).ok_or_else(|| format!("读不到这个 Mark 的签名，{FROM_SOURCE}"))?;
        if !keeps_signer(&requirement) {
            return Ok(()); // ad hoc：没有能保住的授权，照装
        }
        let home = std::env::var_os("HOME").ok_or_else(|| format!("找不到下好的新版本，{FROM_SOURCE}"))?;
        let updates = PathBuf::from(home).join("Library/Application Support").join(app_id).join("updates");
        let archive = newest_download(&updates).ok_or_else(|| format!("找不到下好的新版本，{FROM_SOURCE}"))?;
        let scratch = Scratch::new()?;
        let unpacked = Command::new("/usr/bin/tar").arg("-xf").arg(&archive).arg("-C").arg(&scratch.0).status();
        if !unpacked.is_ok_and(|s| s.success()) {
            return Err(format!("解不开下好的新版本，{FROM_SOURCE}"));
        }
        let new = single_app(&scratch.0).ok_or_else(|| format!("下好的新版本里没有 Mark，{FROM_SOURCE}"))?;
        if satisfies(&new, &requirement) {
            Ok(())
        } else {
            Err(format!("新版本的签名与这台电脑上的 Mark 不同，{FROM_SOURCE}"))
        }
    }

    /// 正在跑的 .app（可执行文件往上找第一个 .app）。开发运行不在 .app 里时为 None。
    pub fn own_app() -> Option<PathBuf> {
        let exe = std::env::current_exe().ok()?;
        exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")).map(Path::to_path_buf)
    }

    /// 一个 .app 的指定要求（codesign -d -r-）：「designated => 」后面那段。没签名为 None。
    pub fn designated_requirement(app: &Path) -> Option<String> {
        let out = Command::new("/usr/bin/codesign").args(["-d", "-r-"]).arg(app).output().ok()?;
        if !out.status.success() {
            return None;
        }
        // 要求写在 stdout（新系统）或 stderr（旧系统），两处都找；ad hoc 的隐含要求前面带「# 」
        [out.stdout, out.stderr]
            .iter()
            .flat_map(|b| String::from_utf8_lossy(b).lines().map(str::to_owned).collect::<Vec<_>>())
            .find_map(|line| line.trim_start_matches("# ").strip_prefix("designated => ").map(|r| r.trim().to_owned()))
    }

    /// app 的签名有效（含里面的代码）且满足 requirement。
    pub fn satisfies(app: &Path, requirement: &str) -> bool {
        Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(format!("-R={requirement}"))
            .arg(app)
            .output()
            .is_ok_and(|o| o.status.success())
    }

    fn single_app(dir: &Path) -> Option<PathBuf> {
        let mut apps = std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "app"));
        let app = apps.next()?;
        apps.next().is_none().then_some(app)
    }

    /// 解包用的临时目录，用完即删。
    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Result<Scratch, String> {
            let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
            let dir = std::env::temp_dir().join(format!("mark-update-{}-{nanos}", std::process::id()));
            std::fs::create_dir_all(&dir).map_err(|e| format!("没地方解包（{e}），{FROM_SOURCE}"))?;
            Ok(Scratch(dir))
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mark-update-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn newest_download_takes_finished_archives_only() {
        let dir = temp("newest");
        assert_eq!(newest_download(&dir), None);
        fs::write(dir.join("download-abc123.part"), b"half").unwrap();
        fs::write(dir.join("download-abc123.part.lock"), b"").unwrap();
        fs::write(dir.join("next.nshpkg"), b"ota").unwrap();
        assert_eq!(newest_download(&dir), None);
        fs::write(dir.join("download-abc123"), b"whole").unwrap();
        assert_eq!(newest_download(&dir), Some(dir.join("download-abc123")));
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(dir.join("delta-def456.tar"), b"patched").unwrap();
        assert_eq!(newest_download(&dir), Some(dir.join("delta-def456.tar")));
        fs::remove_dir_all(&dir).unwrap();
    }

    /// 用 ad hoc 签一个最小的 .app：要求只是 cdhash，换一个构建（内容不同）就不满足——所以 ad hoc 的 Mark 不拿它拦更新。
    #[cfg(target_os = "macos")]
    #[test]
    fn a_different_build_never_satisfies_an_ad_hoc_requirement() {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Command;
        let dir = temp("adhoc");
        let make = |name: &str, body: &str| {
            let app = dir.join(format!("{name}.app"));
            let macos = app.join("Contents/MacOS");
            fs::create_dir_all(&macos).unwrap();
            fs::write(
                app.join("Contents/Info.plist"),
                r#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>run</string><key>CFBundleIdentifier</key><string>dev.mark.updatetest</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>"#,
            )
            .unwrap();
            let exe = macos.join("run");
            fs::write(&exe, format!("#!/bin/sh\necho {body}\n")).unwrap();
            fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();
            let signed = Command::new("/usr/bin/codesign").args(["-s", "-", "--force"]).arg(&app).output().unwrap();
            assert!(signed.status.success(), "{}", String::from_utf8_lossy(&signed.stderr));
            app
        };
        let old = make("Old", "old");
        let new = make("New", "new");
        let requirement = designated_requirement(&old).expect("ad hoc 签名也有指定要求");
        assert!(requirement.starts_with("cdhash"), "{requirement}");
        assert!(!keeps_signer(&requirement), "ad hoc 的 Mark 不拦更新");
        assert!(keeps_signer(r#"identifier "dev.stem.mark" and anchor apple generic and certificate leaf[subject.OU] = "TEAMID0000""#));
        assert!(satisfies(&old, &requirement), "自己满足自己的要求");
        assert!(!satisfies(&new, &requirement), "别的构建满足不了 ad hoc 的要求");
        // 要求写的团队不对：签名有效也不算
        assert!(!satisfies(&old, r#"anchor apple generic and certificate leaf[subject.OU] = "TEAMID0000""#));
        assert_eq!(designated_requirement(&dir.join("Missing.app")), None);
        fs::remove_dir_all(&dir).unwrap();
    }
}
