# 发布与应用内更新

Mark 用 NSH 自带的更新器（`nsh/updater`）自己更新：查清单、带进度下载、核对、装好并重启。界面在设置 › 关于与托盘的「检查更新」。代码在 update.ts，macOS 的签名核对在 os/src/update.rs。

## 现在的样子

- nsh.json 写着 `"updater": { "github": "IDKhow2do/mark" }`。装好的 Mark 读 `https://github.com/IDKhow2do/mark/releases/latest/download/latest.json`，即最新一个**正式版**的清单。
- 只有推 `v*` 标签发的正式版带 latest.json。nightly 是预发布，更新器不看它。
- 没有签清单的钥匙。清单从 GitHub 的 HTTPS 地址读，谁能往这个仓库发版，谁就能给装好的 Mark 推新版本。
- 每夜版渠道还没开：NSH 的 `channels` 必须配 `publicKey`。所以 update.ts 的 `channels` 为 false，设置里不显示渠道。

## 发一个正式版

1. 改 nsh.json：`version` 写新版本（semver，数字段不许以 0 开头：`0.4.3`，不能写 `0.4.003`），`build` 加一。
2. 推到 main，等 CI 绿。
3. 打标签并推：`git tag v0.4.3 && git push origin v0.4.3`。

CI 两个平台各自打包，过发布前关卡，再在 release job 里用 `nsh update-manifest` 写 latest.json，一起传到这个正式版。版本号必须比上一个正式版大，否则已装的 Mark 不认它。

## 发布前关卡

`node probes/mark-package.mjs [产物目录]`。CI 在两个平台打包后都跑，`./package.sh` 打完也跑。不过就不出包：

- nsh.json 的 `version` 是 semver，`icon` 指向的文件存在。
- macOS：Info.plist 写了 `CFBundleIconFile`，`.icns` 在包里，系统（sips）读得出不小于 512 的图。
- Windows：Mark.exe 的资源里有图标组。
- 配了 updater 时，写出了给更新器的压缩包：`Mark-<版本>-macos-<架构>.tar.gz`、`Mark-<版本>-windows-<架构>.zip`。

2026-12-19 前 CI 打包没带图标，发出去的 Mark 在「系统设置 › 隐私与安全性 › 辅助功能」里是一块空白。图标现在写在 nsh.json 的 `icon`，本机与 CI 同一处。

## 更新器验什么

- 版本只升不降：清单里的版本不比正在跑的新，就不算更新。
- 下载的包的大小与 SHA-256（写在清单里）。不对就写「下载的新版本没通过校验，还在用当前版本」。
- macOS 另验一道（Mark 自己做，不是 NSH 做），看正在跑的 Mark 怎么签的：
  - 稳定签名（本机 `./package.sh` 用 Apple Development 签的）：新 app 必须满足它的指定要求（designated requirement）。CI 出的是 ad hoc 签名，满足不了，不装，写「……请从源码构建更新」。这样自己构建的 Mark 不会被 GitHub 的包换掉、授权不掉。
  - ad hoc 签名（GitHub 下载的）：照装。它的辅助功能与屏幕录制授权只认这一个构建，手动下载新版也一样要重开。重启后 Mark 自己替用户打开辅助功能那一页（每个版本问一次）。
- 用户正在标注（拾取中或输入框开着）时下好了也先等，标完再装。

## 以后想加签名钥匙（每夜版、更强的校验）

本人做，Agent 不碰钥匙：

```sh
cd mark-nsh
mkdir -p keys                      # keys/ 已在 .gitignore 里
nsh keygen keys/update             # 写 keys/update.secret 与 keys/update.pub
base64 -i keys/update.secret | gh secret set MARK_UPDATE_KEY --repo IDKhow2do/mark   # 不在屏幕上显示
```

之后由 Agent 接：nsh.json 的 updater 加 `publicKey` 与 `"channels": { "nightly": "https://github.com/IDKhow2do/mark/releases/download/nightly/latest.json" }`，update.ts 的 `channels` 改为 true，CI 的 `nsh update-manifest` 加 `--key`，nightly 也写清单（版本写成 `<version>-nightly.<run_number>`）。

注意：一旦配了 `publicKey`，已装的 Mark 只认这把钥匙签的清单。钥匙丢了或换了，它们只能手动装一次新版本。

macOS 授权想在更新后保住，CI 得用稳定的证书签名（Developer ID，要 Apple 开发者账号），同样是本人决定。

## 怎么验

- 无头：`nsh test update.test.tsx`（替身更新源：没有新版本、有新版本、下载失败、清单不对、包校验不过、macOS 签名不同、拾取中等着装、换渠道、没配每夜版时不显示渠道、开发运行不联网）；`nsh test front.test.tsx`（没开辅助功能时每个版本第一次启动替用户打开那一页）。
- 签名核对：`cd os && cargo test update`。
- 关卡：`node probes/mark-package.mjs <解开的发布包目录>`。
- 真机：装一个旧版本，发一个新的正式版，看设置里的提示、进度、重启后的版本号。
