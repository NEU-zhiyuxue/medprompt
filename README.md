# MedPrompt

Windows 本地提词器（[Tauri 2](https://tauri.app/) + Rust + 前端）。支持磨砂/透明浮窗、录屏隐形、全局快捷键，以及 PowerPoint 放映页跟随。

## 功能

- 本地词条库与所见即所得编辑（分页、大纲、公式）
- 紧凑浮窗提词：拖动顶栏、边缘缩放；背景色 / 底色浓度可调
- 全局快捷键（设置中可改）；列表续播、参考线、循环、镜像、智能暂停
- 隐形提词：`SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`，本机可见、多数录屏/会议共享不可见
- 跟随放映：PowerPoint COM 读放映页码；可选屏幕特征哈希兜底

## 一键启动（Windows）

1. 双击 `启动 MedPrompt.bat`  
   - 已有正式版：直接打开 `medprompt.exe`  
   - 尚未编译：自动 `npm install` + `npm run build` 后再启动  
2. 需要桌面图标时，双击 `创建桌面快捷方式.bat`

> 不要直接运行 `src-tauri/target/debug/medprompt.exe`。调试版依赖 `tauri dev` 的临时服务。

正式版产物：`src-tauri/target/release/medprompt.exe`

## 开发

需要：Node.js、Rust、Windows 上的 WebView2。

```bash
npm install
npm run dev
```

打包（不生成安装包）：

```bash
npm run build
```

## PPT 汇报用法

1. 词条内用分页（工具栏分页或单独一行 `---`）对应幻灯片顺序  
2. 设置 → 提词板：按需开启紧凑浮窗、磨砂/无底色、跟随放映  
3. **先开始提词，再对 PPT 按 F5 进入放映**（编辑视图读不到放映页码）  
4. 焦点在 PPT 上时用全局快捷键翻页 / 播放

默认快捷键示例（均可在设置中修改）：

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl+Alt+Shift+[` / `]` | 上一页 / 下一页 |
| `Ctrl+Alt+空格` | 播放 / 暂停 |
| `Ctrl+Alt+R` | 复位 |
| `Ctrl+Alt+U` / `J` | 回退 / 前进滚动 |
| `Ctrl+Alt+Shift+W` | 开关提词 |

## 隐私与范围

本仓库仅包含 MedPrompt 应用源码。不含个人讲稿、账号密钥、本机路径或第三方闭源分析材料。词条内容保存在本机浏览器存储中，不会上传。

## 许可证

[MIT](./LICENSE)
