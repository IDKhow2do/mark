# 发布与应用内更新

Mark 用 NSH 自带的更新器（`nsh/updater`）自己更新：查清单、带进度下载、核对、装好并重启。界面在设置 › 关于与托盘的「检查更新」。代码在 update.ts，macOS 的签名核对在 os/src/update.rs。

现在的状态：**更新是关着的**。nsh.json 里还没有 `"updater"`，装好的 Mark 在设置里写「这个版本没带自动更新」，不联网。要打开，照下面「一次性准备」做完，再把那段 `"updater"` 加进 nsh.json。

## 更新器验什么

- 清单 latest.json 的签名（Ed25519，公钥写在 nsh.json 的 `updater.publicKey`）。签名不对，设置里写「新版本的签名对不上，没有更新」。
- 版本只升不降：清单里的版本不比正在跑的新，就不算更新。
- 下载的包的大小与 SHA-256（都写在签过名的清单里）。不对就写「下载的新版本没通过校验，还在用当前版本」。
- macOS 另验一道（Mark 自己做，不是 NSH 做）：新 app 必须满足正在跑的 Mark 的代码签名要求（designated requirement，含 Apple Development 证书与开发者团队）。辅助功能、屏幕录制等授权绑在签名上，换成没签名或别人签的包，授权全掉。不满足就不装，写「……请从源码构建更新」。正在跑的是 ad hoc 签名的 Mark（CI 出的 unsigned 包）时，任何新包都满足不了，一律不装。

## 要哪些钥匙

应用内更新只要**一把**：签清单的钥匙。

| 钥匙 | 用途 | 放哪 |
| --- | --- | --- |
| `keys/update.secret` | `nsh update-manifest --key` 签 latest.json | GitHub Actions secret `MARK_UPDATE_KEY`（base64）。本机另存一份离线备份，不进仓库 |
| `keys/update.pub` | 装好的 Mark 用它验清单 | nsh.json 的 `updater.publicKey`，进仓库 |

NSH 的根钥匙与发布钥匙（`nsh keygen keys/root`、`nsh keygen keys/release`、`nsh certify`）只给签名包（OTA，`nsh publish` 的 `.nshpkg`）用。Mark 现在不发 OTA 包，不需要它们。以后要发：根钥匙离线保存，只用来 `nsh certify` 发布钥匙；发布钥匙放进 CI 的 secret；`root.pub` 写进 nsh.json 的 `updater.packages.roots`。

换签清单的钥匙等于让已装的 Mark 再也不认新清单：它们只能手动装一次新版本。钥匙丢了也一样。所以备份要有。

## 一次性准备（本人做）

```sh
cd mark-nsh
mkdir -p keys                      # keys/ 已在 .gitignore 里
nsh keygen keys/update             # 写 keys/update.secret 与 keys/update.pub
base64 -i keys/update.secret | gh secret set MARK_UPDATE_KEY --repo IDKhow2do/mark   # 不在屏幕上显示
```

把 keys/update.secret 拷到离线的地方，然后在 nsh.json 加上（`publicKey` 填 keys/update.pub 的内容）：

```json
"updater": {
  "github": "IDKhow2do/mark",
  "channels": { "nightly": "https://github.com/IDKhow2do/mark/releases/download/nightly/latest.json" },
  "publicKey": "<keys/update.pub 的内容>"
}
```

- 正式版走 `github`：读最新一个正式发布（v* 标签）的 latest.json，预发布（nightly）不算。
- 每夜版走 `channels.nightly`：设置 › 关于 › 更新渠道选「每夜版」时查它。
- 渠道只升不降：从每夜版换回正式版，等正式版比手上的新才更新。

## 版本号

NSH 只给比正在跑的新的版本。

- main 上 nsh.json 的 `version` 写**下一个要发的正式版**（发完 0.5.0 就改成 0.5.1），`build` 每次发布加一。
- 正式版：打 `v<version>` 标签，版本就是 nsh.json 的。
- 每夜版：`<version>-nightly.<run_number>`，比上一个正式版新，比同号的正式版旧。CI 打包前把它写进 nsh.json（update-manifest 从 nsh.json 读版本）。

## CI 要加的步骤

现在的 .github/workflows/build.yml 只出 zip。有了 `"updater"` 后，`nsh package` 另写一份给更新器用的包：Windows `Mark-<version>-windows-x86_64.zip`，macOS `Mark-<version>-macos-aarch64.tar.gz`。

1. 每夜版先改版本（两个打包 job 都要）：

   ```sh
   cd mark-nsh
   v=$(jq -r .version nsh.json)-nightly.${GITHUB_RUN_NUMBER}
   jq --arg v "$v" '.version = $v' nsh.json > nsh.json.tmp && mv nsh.json.tmp nsh.json
   ```

2. Windows job 把 `.nsh/out/` 下的 `Mark-*-windows-*.zip` 也传成 artifact。
3. release job 在 `gh release create` 之前签清单：

   ```sh
   printf '%s' "$MARK_UPDATE_KEY" | base64 -d > "$RUNNER_TEMP/update.secret"
   nsh update-manifest dist/Mark-*-windows-*.zip [dist/Mark-*-macos-*.tar.gz] \
     --entry mark-nsh --key "$RUNNER_TEMP/update.secret" --notes CHANGES.md \
     --base-url "https://github.com/IDKhow2do/mark/releases/download/<tag>" -o dist
   rm "$RUNNER_TEMP/update.secret"
   ```

   `<tag>` 是 `v<version>` 或 `nightly`。`--notes` 给这次改了什么的文件（设置里「更新内容…」展开的就是它；仓库里还没有 CHANGES.md，没有就去掉这个参数）。把 dist/latest.json 与 dist/latest.json.sig 跟包一起传进发布。release job 要先装 NSH，并 checkout 仓库（读 nsh.json）；`MARK_UPDATE_KEY` 经 `env:` 传入。

macOS 的包不能用 CI 出的：CI 只能 ad hoc 签名，正在跑的 Mark 不会装它。正式版的 macOS 包由本人在本机构建、签名：

```sh
cd mark-nsh
./package.sh                                   # Apple Development 签名，出 .nsh/out/Mark.app
codesign -d -r- .nsh/out/Mark.app              # 看一眼：designated 里有 Apple Development 证书
tar -czf Mark-<version>-macos-aarch64.tar.gz -C .nsh/out Mark.app
```

再把它放进发布，重新签一次清单（同上，带上 macOS 的包），覆盖 latest.json 与 .sig。每夜版的 macOS 包每晚都要本机签名，做不到，所以每夜版的清单只有 Windows：用每夜版的 Mac 从源码构建。

## 怎么验

- 无头：`nsh test update.test.tsx`（替身更新源：没有新版本、有新版本、下载失败、清单签名不对、包校验不过、macOS 签名不同、拾取中等着装、换渠道、开发运行不联网）。
- 签名核对：`cd os && cargo test update`（ad hoc 签的另一个构建满足不了要求、团队不对不算）。
- 真机（还没做，等钥匙）：装一个旧版本，发一个新版本到测试仓库或 nightly，看设置里的提示、进度、重启后版本号，以及授权还在。
