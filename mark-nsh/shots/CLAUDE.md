# Mark 窗口样例
[上一级](../CLAUDE.md)

- 1-idle.png 空闲：屏幕上方一颗收起的把手（抓手、朱红「标注」、件数）。
- 2-expanded.png 悬停抓手：把手朝右弹开，标注 文字 | 交出去 新建组 历史 撤销 ⌄。
- 3-tip.png 停在「交出去」上：自绘提示写明会复制几条。
- 4-picking.png 拾取中悬停：最深的元素「立即购买」、名称条与底部手势提示。
- 5-composer.png 单击后贴在按钮下方的就地输入。
- 6-confirmed.png 确认后留下编号。
- 7-area.png 拖动框区域与「读文字」。
- 8-text-on.png 文字开关开着：开关亮起，提示改成「拖动 框文字」。
- 9-folder.png 点「历史」打开当前组：打开文件夹、复制提示词、各条批注。
- 10-projects.png 项目列表与底部设置行。
- 11-tab.png 拖到右边收成的细条。
- 12-review.png 点 ⌄ 审阅当前组：新的在上，悬停的一行出改字与删除（替身不写图片文件，缩略图是空底）。
- 14-talk.png 按住 ⌃ 说话：输入框顶上一行「正在听… 松开 ⌃ 结束」与波形（替身摆出的状态）。
- 13-no-access.png 没开辅助功能时：手势提示上方一条提醒「没有辅助功能权限，只能选整个窗口 · 去开启」。
- real-permissions.png 真机：打包后的 Mark.app 未授权时，项目面板顶上的两条权限提示（取自真实屏幕截图）。

由 shots.test.tsx 在 macOS 真实窗口生成（nsh test shots.test.tsx --target macos），再缩到长边 1600。替身系统层画假桌面。不进入应用资源。

[PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
