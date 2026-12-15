// [INPUT]: 依赖 mark-nsh/ 下的界面源码（.tsx 与 .ts，不含测试）；只用 Node 自带模块。
// [OUTPUT]: 有文件在 design.tsx 之外写死颜色（#hex、rgb()、hsl()）、阴影串、弹簧参数或数字时长时，列出「文件:行」并以 1 退出。
// [POS]: 台账 mark-design 的探针，也由 mark-nsh/verify.sh 运行：Mark 的视觉值只能来自 design/tokens.json 经 design.tsx 给出。
//        Preview.tsx 画的是假桌面上的「别人的应用」，不是 Mark 的界面，所以豁免。
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("../mark-nsh/", import.meta.url));
const EXEMPT = new Set(["design.tsx", "Preview.tsx"]);
const RULES = [
  [/#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3}(?:[0-9a-fA-F]{2})?)?\b/, "写死的颜色"],
  [/\b(?:rgba?|hsla?)\(/, "写死的颜色"],
  [/\bboxShadow\s*:\s*["'`]/, "写死的阴影"],
  [/["'`]spring\(\s*\d/, "写死的弹簧"],
  [/\b(?:stiffness|damping)\s*:\s*\d/, "写死的弹簧"],
  [/\b(?:duration|delay|transitionDuration|transitionDelay|animationDuration|animationDelay)\s*:\s*\d/, "写死的时长"],
  [/\bsetTimeout\([^;]*,\s*\d+\s*\)/, "写死的时长"],
  [/["'`]\d+(?:\.\d+)?m?s["'`]/, "写死的时长"],
];
// 去掉注释再查：注释里可以讲数值
const strip = (line) => line.replace(/\/\/.*$/, "").replace(/\/\*.*?\*\//g, "");

const files = readdirSync(dir)
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !EXEMPT.has(f))
  .sort();
const problems = new Set();
for (const file of files) {
  let block = false;
  readFileSync(dir + file, "utf8")
    .split("\n")
    .forEach((raw, i) => {
      let line = raw;
      if (block) {
        if (!line.includes("*/")) return;
        line = line.slice(line.indexOf("*/") + 2);
        block = false;
      }
      if (/^\s*\/?\*/.test(line) && !line.includes("*/")) {
        block = line.trimStart().startsWith("/*");
        return;
      }
      const code = strip(line);
      for (const [re, what] of RULES) if (re.test(code)) problems.add(`mark-nsh/${file}:${i + 1} ${what}：${raw.trim()}`);
    });
}
if (problems.size) {
  console.error("视觉值要放进 design/tokens.json，经 mark-nsh/design.tsx 取用：\n" + [...problems].join("\n"));
  process.exit(1);
}
