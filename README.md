# LoopVocab · 20分钟大循环背词（全量考纲词库版）

## 下载安装

### Android（推荐）

- **最新版本**：https://github.com/wumouren114/loopvocab/releases/latest
- **APK 直链**：https://github.com/wumouren114/loopvocab/releases/download/v4.0.2/LoopVocab-v4.0.2.apk
- 系统要求：Android 5.1（API 22）及以上

安装步骤：

1. 手机浏览器打开上面的链接，页面底部 **Assets** 区域点击 `LoopVocab-v4.0.2.apk`
2. 下载完成后点击安装
3. 系统提示「禁止安装未知应用」时，进入设置允许当前浏览器安装
4. 返回继续安装，桌面出现「单词记忆助手」

常见问题：

- 微信内打开会被拦截，点右上角 `···` → 「在浏览器打开」
- 小米提示「纯净模式」：设置 → 应用设置 → 关闭纯净模式
- 提示「签名冲突」：手机上装过其他版本，先卸载旧版
- 无法访问 GitHub：直接让对方发送 `单词记忆助手.apk` 文件（约 3.8 MB）

### iOS

APK 仅适用于 Android。iPhone 用户请使用网页版：Safari 打开应用地址 → 分享 → 「添加到主屏幕」。如需原生 App，需在 macOS + Xcode 中用 Capacitor 自行构建。

---

基于 **React + TypeScript + Vite + Tailwind CSS + Dexie.js (IndexedDB)** 开发的极简护眼背单词 Web 应用，现已内置 **20,131 词全量开源考纲词库（小升初 ~ 考研）** 并完成大词库懒加载性能优化。

## 核心特性

1. **全量开源考纲词库（20,131 词）与确定性 `wordId`**
   - 小升初 `xiaoshengchu`（819 词，Lv.1）：合并自 `RealKai42/qwerty-learner` 人教版小学 3~6 年级词库
   - 中考 `zhongkao`（1,987 词，Lv.2）：`KyleBing/english-vocabulary` 初中全量词表
   - 高考 `gaokao`（3,743 词，Lv.3）：`KyleBing/english-vocabulary` 高中全量词表
   - 四级 `cet4`（4,544 词，Lv.4）：`KyleBing/english-vocabulary` CET-4 全量词表
   - 六级 `cet6`（3,991 词，Lv.5）：`KyleBing/english-vocabulary` CET-6 全量词表
   - 考研 `kaoyan`（5,047 词，Lv.6）：`KyleBing/english-vocabulary` 考研全量词表
   - 统一采用确定性主键 `${zone}_${word.toLowerCase().trim()}`，词库更新后 IndexedDB 学习进度不错位。
2. **大词库性能优化架构**
   - **首页秒开**：首页仅拉取 `< 1 KB` 的 `public/data/vocab/meta.json` 元数据索引。
   - **按需懒加载 + 内存缓存**：点击学习区时按需 `fetch('/data/vocab/${zone}.json')` 并做内存缓存，加载期显示骨架屏。
   - **测试模式极速启动**：仅加载 `public/data/vocab/test-pool.json`（每难度均匀抽取 300 词，共 1,800 词），无需拉取 6 个全量词库。
   - **错词本防卡顿**：内置中英文实时搜索、分区筛选与每页 50 条分页渲染。
   - **自定义词库导入**：支持在「错词本与统计」页导入外部 JSON / CSV 词表并作为独立学习区持久化到 IndexedDB。
3. **20 分钟大循环调度引擎（`src/engine/loopScheduler.ts`）**
   - 组内 5 词初筛 + 立刻回扫、每 2 组前 10 词混合抽查、不熟词动态插队（+3/+10 或 +8 位）、整轮结束大循环连续答对 2 次清零。
   - 快捷键：`Space` 翻面、`1` 不认识、`2` 模糊、`3` 认识、`R` 重读单词、`S` 朗读例句（无例句词条优雅隐藏）。
4. **三层降级发音引擎（`src/utils/audioPlayer.ts`）**
   - 本地 AI 预录音 `public/audio/{us|uk}/{word}.mp3` -> 在线高清词典语音（预加载队列后 2 词） -> 浏览器 `window.speechSynthesis` 兜底。

## 快速启动

```bash
npm install
npm run dev
```

重新拉取并构建全量考纲词库（优先走 jsDelivr CDN，失败自动回退 GitHub Raw，离线支持 `raw_vocab/` 本地兜底）：

```bash
npm run vocab:build
# 或直接运行：
node scripts/build_full_vocab.mjs
```

生产构建：

```bash
npm run build
npm run preview
```

## 离线 AI 批量录音脚本（`edge-tts`）

```bash
pip install edge-tts
python scripts/generate_audio.py --accent both --concurrency 6
```

## 部署与环境注意事项

- **离线音频说明（可选）**：默认未附带预录 MP3（`public/audio/` 为空），运行时会自动走「有道在线高清音源 + 后 2 词预加载 → 浏览器 `speechSynthesis`」无缝发音；如需完全离线零延迟播放，请运行上方的 `scripts/generate_audio.py`。
- **新环境 `esbuild` 脚本策略**：若包管理器默认禁用 `postinstall` 导致 `vite build` 找不到 `esbuild` 二进制，执行 `npm rebuild esbuild`（或 `npm approve-scripts`）即可。

## 打包 Android APK（Capacitor 6）

项目已内置完整的 Capacitor Android 原生工程（`capacitor.config.ts` + `android/`，已同步最新 20,130 词构建产物）与 GitHub Actions 自动打包工作流：

1. **云端一键打包（无需本地安装 Android Studio，推荐）**
   - 将项目推送至 GitHub 仓库，自动触发 `.github/workflows/build-android-apk.yml`。
   - 等待约 2 分钟后，在仓库 **Actions → Build Android APK → Artifacts** 中直接下载 `LoopVocab-Android-APK`（`app-debug.apk`）即可安装到安卓手机。
2. **本地编译 APK**
   - 确保本机已安装 JDK 17 与 Android Studio / Android SDK 34，执行：
     ```bash
     npm install
     npm run android:apk
     ```
   - 编译产物位于：`android/app/build/outputs/apk/debug/app-debug.apk`（也可直接用 Android Studio 打开 `android/` 目录点击 **Build → Build Bundle(s) / APK(s) → Build APK(s)**）。
