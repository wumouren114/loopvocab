import React, { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Volume2,
  VolumeX,
  Moon,
  Sun,
  Download,
  Upload,
  FolderPlus,
  Trash2,
  AlertTriangle,
} from 'lucide-react';
import type { AppSettings, CustomZoneId, SpeechRate } from '../types/vocab';
import {
  db,
  deleteCustomVocabZone,
  exportBackupJSON,
  importBackupJSON,
  importCustomVocabZone,
  resetAllAccountData,
} from '../db/database';

interface SettingsViewProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onAccountReset: () => void;
}

const RATES: SpeechRate[] = [0.8, 1.0, 1.2];

/**
 * V4 独立「设置」Tab 页：
 * 收拢美/英音切换、自动朗读、静音、语速、暗色模式、JSON 备份导入导出与自定义词库导入
 */
export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onUpdateSettings,
  onAccountReset,
}) => {
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const customVocabInputRef = useRef<HTMLInputElement | null>(null);
  const [customZoneName, setCustomZoneName] = useState('');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const customZones =
    useLiveQuery(() => db.customZones.orderBy('createdAt').reverse().toArray(), []) ?? [];

  const showToast = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => setToast(null), 3800);
  };

  const handleExport = async () => {
    try {
      const payload = await exportBackupJSON();
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `loopvocab-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('ok', `已导出 ${payload.wordProgress.length} 条学习进度与自定义词库。`);
    } catch (err) {
      showToast('err', `导出失败：${err instanceof Error ? err.message : '未知错误'}`);
    }
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const res = await importBackupJSON(text);
      showToast(
        'ok',
        `备份已恢复：合并 ${res.progressCount} 条学习进度、${res.studyLogCount} 条学习记录。`
      );
    } catch (err) {
      showToast('err', `导入失败：${err instanceof Error ? err.message : 'JSON 格式错误'}`);
    } finally {
      e.target.value = '';
    }
  };

  const handleImportCustomVocab = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const created = await importCustomVocabZone(customZoneName, file.name, text);
      setCustomZoneName('');
      showToast('ok', `已导入「${created.name}」（${created.wordCount} 词），可在背诵页查看。`);
    } catch (err) {
      showToast('err', `词库导入失败：${err instanceof Error ? err.message : '格式错误'}`);
    } finally {
      e.target.value = '';
    }
  };

  const handleDeleteCustomZone = async (id: CustomZoneId, name: string) => {
    await deleteCustomVocabZone(id);
    showToast('ok', `已删除自定义词库「${name}」。`);
  };

  return (
    <div className="max-w-lg mx-auto space-y-4">
      <div className="flex items-center justify-between px-0.5">
        <h1 className="text-lg font-bold text-slate-900 dark:text-white">设置</h1>
        <span className="text-xs text-slate-400 font-mono">LoopVocab V4</span>
      </div>

      {toast && (
        <div
          className={`rounded-2xl px-4 py-3 text-xs font-medium border ${
            toast.type === 'ok'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-800'
              : 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-200 dark:border-rose-800'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* 发音设置 */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 divide-y divide-paper-100 dark:divide-slate-800 shadow-sm">
        <div className="px-4 py-3 text-xs font-semibold text-slate-400 uppercase tracking-wider">
          发音与听觉记忆
        </div>

        {/* 美/英音 */}
        <div className="px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="text-sm font-medium text-slate-800 dark:text-slate-100">
            发音口音
          </div>
          <div className="inline-flex rounded-xl bg-paper-100 dark:bg-slate-800 p-0.5">
            {(['us', 'uk'] as const).map((acc) => (
              <button
                key={acc}
                onClick={() => onUpdateSettings({ accent: acc })}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all ${
                  settings.accent === acc
                    ? 'bg-white dark:bg-slate-700 text-sage-700 dark:text-sage-200 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {acc === 'us' ? 'US 美音' : 'UK 英音'}
              </button>
            ))}
          </div>
        </div>

        {/* 自动朗读 */}
        <div className="px-4 py-3.5 flex items-center justify-between gap-3">
          <div>
            <div className="text-sm font-medium text-slate-800 dark:text-slate-100">
              切词自动朗读
            </div>
            <div className="text-[11px] text-slate-400">
              背词与测评切题时自动播报读音
            </div>
          </div>
          <button
            onClick={() => onUpdateSettings({ autoPlay: !settings.autoPlay })}
            className={`w-11 h-6 rounded-full transition-colors p-0.5 shrink-0 ${
              settings.autoPlay ? 'bg-sage-600' : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <div
              className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
                settings.autoPlay ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {/* 全局静音 */}
        <div className="px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-medium text-slate-800 dark:text-slate-100">
            {settings.muted ? (
              <VolumeX className="w-4 h-4 text-rose-500" />
            ) : (
              <Volume2 className="w-4 h-4 text-sage-600 dark:text-sage-400" />
            )}
            全局静音
          </div>
          <button
            onClick={() => onUpdateSettings({ muted: !settings.muted })}
            className={`w-11 h-6 rounded-full transition-colors p-0.5 shrink-0 ${
              settings.muted ? 'bg-rose-500' : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <div
              className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
                settings.muted ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {/* 朗读语速 */}
        <div className="px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="text-sm font-medium text-slate-800 dark:text-slate-100">
            朗读语速
          </div>
          <div className="flex items-center gap-1.5">
            {RATES.map((rate) => (
              <button
                key={rate}
                onClick={() => onUpdateSettings({ rate })}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                  settings.rate === rate
                    ? 'border-sage-600 bg-sage-50 text-sage-700 dark:bg-sage-900/50 dark:text-sage-200'
                    : 'border-paper-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                }`}
              >
                {rate.toFixed(1)}x
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* 外观与护眼模式 */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 shadow-sm">
        <div className="px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {settings.darkMode ? (
              <Moon className="w-4 h-4 text-indigo-400" />
            ) : (
              <Sun className="w-4 h-4 text-amber-500" />
            )}
            <div>
              <div className="text-sm font-medium text-slate-800 dark:text-slate-100">
                护眼暗色模式
              </div>
              <div className="text-[11px] text-slate-400">
                {settings.darkMode ? '已开启低眩光暗色主题' : '当前为温暖纸白护眼主题'}
              </div>
            </div>
          </div>
          <button
            onClick={() => onUpdateSettings({ darkMode: !settings.darkMode })}
            className={`w-11 h-6 rounded-full transition-colors p-0.5 shrink-0 ${
              settings.darkMode ? 'bg-sage-600' : 'bg-slate-300 dark:bg-slate-700'
            }`}
          >
            <div
              className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
                settings.darkMode ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>
      </section>

      {/* 数据备份与迁移 */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-4 shadow-sm space-y-3">
        <div>
          <div className="text-sm font-semibold text-slate-900 dark:text-white">
            学习数据 JSON 备份与恢复
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            所有记忆进度保存在本地 IndexedDB，换设备前可导出 JSON 迁移。
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <button
            onClick={handleExport}
            className="py-2.5 px-3 rounded-xl bg-sage-600 hover:bg-sage-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" /> 导出 JSON 备份
          </button>
          <button
            onClick={() => backupInputRef.current?.click()}
            className="py-2.5 px-3 rounded-xl border border-paper-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" /> 导入 JSON 恢复
          </button>
          <input
            ref={backupInputRef}
            type="file"
            accept="application/json,.json"
            onChange={handleImportBackup}
            className="hidden"
          />
        </div>
      </section>

      {/* 自定义词库导入 */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-4 shadow-sm space-y-3">
        <div>
          <div className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
            <FolderPlus className="w-4 h-4 text-fuchsia-600 dark:text-fuchsia-400" />
            导入自定义词库（JSON / CSV）
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            CSV 列头支持 word,meaning,pos,phoneticUS,example,difficulty。
          </p>
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            value={customZoneName}
            onChange={(e) => setCustomZoneName(e.target.value)}
            placeholder="自定义词库名（可选）"
            className="flex-1 min-w-0 px-3 py-2 rounded-xl text-xs border border-paper-200 dark:border-slate-700 bg-paper-50 dark:bg-slate-950 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-sage-500"
          />
          <button
            onClick={() => customVocabInputRef.current?.click()}
            className="px-3.5 py-2 rounded-xl bg-fuchsia-600 hover:bg-fuchsia-500 text-white text-xs font-semibold shrink-0 inline-flex items-center gap-1"
          >
            <Upload className="w-3.5 h-3.5" /> 导入
          </button>
          <input
            ref={customVocabInputRef}
            type="file"
            accept=".json,.csv,application/json,text/csv"
            onChange={handleImportCustomVocab}
            className="hidden"
          />
        </div>

        {customZones.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-2 border-t border-paper-100 dark:border-slate-800">
            {customZones.map((cz) => (
              <div
                key={cz.id}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-fuchsia-50 dark:bg-fuchsia-950/40 text-xs text-fuchsia-800 dark:text-fuchsia-200"
              >
                <span className="font-medium">{cz.name}</span>
                <span className="font-mono opacity-75">{cz.wordCount}词</span>
                <button
                  onClick={() => handleDeleteCustomZone(cz.id, cz.name)}
                  className="text-fuchsia-500 hover:text-rose-500"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 账号初始化（二次确认恢复全新状态） */}
      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-rose-200/80 dark:border-rose-900/60 p-4 shadow-sm space-y-2.5">
        <div className="flex items-center gap-1.5 text-sm font-semibold text-rose-600 dark:text-rose-400">
          <AlertTriangle className="w-4 h-4" />
          账号初始化
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
          清空所有已掌握单词、学习打卡记录、测评历史、错词本与自定义词库，恢复为全新未使用状态。
        </p>
        <button
          type="button"
          onClick={() => setConfirmResetOpen(true)}
          className="w-full py-2.5 px-3 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/50 dark:hover:bg-rose-950 text-rose-700 dark:text-rose-300 text-xs font-semibold transition-colors"
        >
          初始化账号（恢复出厂状态）
        </button>
      </section>

      {/* 二次确认弹窗 */}
      {confirmResetOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 border border-paper-200 dark:border-slate-800 p-6 shadow-xl space-y-4">
            <div className="flex items-center gap-2 text-base font-bold text-rose-600 dark:text-rose-400">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              确定要初始化账号吗？
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              此操作不可撤销：将永久清空全部背词进度、已掌握清单、热力图打卡、词汇量测试报告、错词本及自定义词库，并将设置恢复默认。建议先在上方导出 JSON 备份。
            </p>
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                disabled={resetting}
                onClick={() => setConfirmResetOpen(false)}
                className="py-2.5 rounded-xl border border-paper-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300"
              >
                取消
              </button>
              <button
                type="button"
                disabled={resetting}
                onClick={async () => {
                  setResetting(true);
                  try {
                    await resetAllAccountData();
                    setConfirmResetOpen(false);
                    onAccountReset();
                  } finally {
                    setResetting(false);
                  }
                }}
                className="py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold disabled:opacity-60"
              >
                {resetting ? '正在初始化...' : '确定初始化'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
