#!/bin/sh
# [INPUT]: 依赖 本机 Apple Development 身份、NSH 0.10.1（连同 Rust 工具链，编 os/ 的 mark-os）、macOS 14+ SDK、Node（sources.mjs）。
# [OUTPUT]: 生成稳定签名的 .nsh/out/Mark.app（单一进程，系统层 mark-os 链进应用本身）与给更新器的 Mark-<版本>-macos-<架构>.tar.gz，并过 probes/mark-package.mjs。
# [POS]: Mark 的本机打包入口。Info.plist 的键写在 nsh.json 的 macos.infoPlist；这里只负责签名身份与校验。
# [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
set -eu
cd "$(dirname "$0")"
# 临时签名把构建哈希作为身份，会使更新前的系统授权失效。
identity=${CODE_SIGN_IDENTITY:-}
if test -z "$identity"; then
    identities=$(security find-identity -v -p codesigning | awk '/"Apple Development:/ {print $2}')
    if test "$(printf '%s\n' "$identities" | grep -c .)" != 1; then
        echo "请通过 CODE_SIGN_IDENTITY 指定一个 Apple Development 身份" >&2
        exit 1
    fi
    identity=$identities
fi
test "$identity" != "-" || { echo "Mark 不接受临时签名" >&2; exit 1; }
# 自标注用的「部件 → 文件:行」表随源码重新生成
node sources.mjs
nsh package . --target macos --sign "$identity"  # 图标写在 nsh.json 的 icon
app=.nsh/out/Mark.app
cp icons/LICENSE "$app/Contents/Resources/Lucide-LICENSE"
codesign --force --sign "$identity" --timestamp=none "$app"
# 授权跟着签名要求走：要求里出现 cdhash 就会随每次构建失效，宁可中止
requirement=$(codesign -d -r- "$app" 2>&1 | sed -n 's/^.*designated => //p')
case "$requirement" in
    *cdhash*|"") echo "签名会随构建变化，已中止打包" >&2; exit 1 ;;
    *) codesign --verify --strict -R="$requirement" "$app" ;;
esac
codesign --verify --strict --deep "$app"
# 发布前关卡：图标、版本号、给更新器的压缩包
node ../probes/mark-package.mjs
echo "$app"
