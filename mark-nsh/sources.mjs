// [INPUT]: 依赖 mark-nsh 下的 .ts / .tsx 源码（不含测试）里 part("名字", …) 的调用；只用 Node 自带模块。
// [OUTPUT]: 写 sources.json：Mark 自己的部件名 → 「文件:行」（相对 mark-nsh/）。--check 只核对，过时或重名时以 1 退出。
// [POS]: 自标注的源码位置表。NSH 运行时的调用栈只到 bundle.js，所以在构建前按源码生成；
//        package.sh 与 verify.sh 运行它，台账 mark-self 的探针用 --check 防止表过时。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL(".", import.meta.url));
const out = new URL("sources.json", import.meta.url);
const CALL = /\bpart\(\s*"([^"]+)"/g;

const files = readdirSync(dir)
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== "self.ts")
  .sort();
const map = {};
const problems = [];
for (const file of files) {
  readFileSync(dir + file, "utf8")
    .split("\n")
    .forEach((line, i) => {
      for (const [, name] of line.matchAll(CALL)) {
        if (map[name]) problems.push(`部件名重复：${name}（${map[name]} 与 ${file}:${i + 1}）`);
        map[name] = `${file}:${i + 1}`;
      }
    });
}
const sorted = Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
const text = JSON.stringify(sorted, null, 2) + "\n";

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
if (process.argv.includes("--check")) {
  let saved = "";
  try {
    saved = readFileSync(out, "utf8");
  } catch {}
  if (saved !== text) {
    console.error("mark-nsh/sources.json 过时：运行 node mark-nsh/sources.mjs 重新生成");
    process.exit(1);
  }
} else {
  writeFileSync(out, text);
}
