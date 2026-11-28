import React, { useState } from 'react';
import {
  BookOpen,
  ClipboardCheck,
  BarChart3,
  Volume2,
  VolumeX,
  Moon,
  Sun,
  SlidersHorizontal,
  Repeat,
} from 'lucide-react';
import type { AppSettings, SpeechRate } from '../types/vocab';

export type NavTab = 'prep' | 'test' | 'stats';

interface NavbarProps {
  activeTab: NavTab;
  onChangeTab: (tab: NavTab) => void;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
}

const RATES: SpeechRate[] = [0.8, 1.0, 1.2];

export const Navbar: React.FC<NavbarProps> = ({
  activeTab,
  onChangeTab,
  settings,
  onUpdateSettings,
}) => {
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);

  const navItems: Array<{ id: NavTab; label: string; shortLabel: string; icon: React.ReactNode }> = [
    {
      id: 'prep',
      label: '备考模式',
      shortLabel: '备考',
      icon: <BookOpen className="w-4 h-4" />,
    },
    {
      id: 'test',
      label: '测试模式',
      shortLabel: '测试',
      icon: <ClipboardCheck className="w-4 h-4" />,
    },
    {
      id: 'stats',
      label: '错词本与统计',
      shortLabel: '统计',
      icon: <BarChart3 className="w-4 h-4" />,
    },
  ];

  return (
    <header className="sticky top-0 z-30 border-b border-paper-200/80 dark:border-slate-800/80 bg-paper-50/90 dark:bg-slate-950/90 backdrop-blur-md">
      <div className="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
        {/* 左侧品牌 */}
        <button
          onClick={() => onChangeTab('prep')}
          className="flex items-center gap-2.5 text-left group shrink-0"
        >
          <div className="w-9 h-9 rounded-xl bg-sage-600 text-white flex items-center justify-center shadow-sm group-hover:bg-sage-500 transition-colors">
            <Repeat className="w-5 h-5" />
          </div>
          <div className="hidden sm:block leading-tight">
            <div className="font-bold tracking-tight text-slate-900 dark:text-slate-100">
              LoopVocab
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              20分钟大循环背词
            </div>
          </div>
        </button>

        {/* 中部主导航 */}
        <nav className="flex items-center bg-paper-100 dark:bg-slate-900 p-1 rounded-xl border border-paper-200/80 dark:border-slate-800">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onChangeTab(item.id)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-all ${
                  active
                    ? 'bg-white dark:bg-slate-800 text-sage-700 dark:text-sage-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {item.icon}
                <span className="hidden md:inline">{item.label}</span>
                <span className="md:hidden">{item.shortLabel}</span>
              </button>
            );
          })}
        </nav>

        {/* 右侧全局发音快捷控制 + 暗色模式 */}
        <div className="relative flex items-center gap-1.5 shrink-0">
          {/* 美/英音一键切换 */}
          <button
            onClick={() =>
              onUpdateSettings({ accent: settings.accent === 'us' ? 'uk' : 'us' })
            }
            title="切换美音 / 英音"
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-sage-500 transition-colors"
          >
            {settings.accent === 'us' ? 'US 美音' : 'UK 英音'}
          </button>

          {/* 静音快捷开关 */}
          <button
            onClick={() => onUpdateSettings({ muted: !settings.muted })}
            title={settings.muted ? '取消静音' : '全局静音'}
            className={`p-2 rounded-lg border transition-colors ${
              settings.muted
                ? 'border-rose-200 bg-rose-50 text-rose-600 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-400'
                : 'border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-sage-500'
            }`}
          >
            {settings.muted ? (
              <VolumeX className="w-4 h-4" />
            ) : (
              <Volume2 className="w-4 h-4" />
            )}
          </button>

          {/* 发音详细设置弹层 */}
          <button
            onClick={() => setAudioMenuOpen((v) => !v)}
            title="语音与语速设置"
            className={`p-2 rounded-lg border transition-colors ${
              audioMenuOpen
                ? 'border-sage-500 bg-sage-50 text-sage-700 dark:bg-sage-700/30 dark:text-sage-100'
                : 'border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-sage-500'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>

          {/* 护眼浅色 / 暗色模式 */}
          <button
            onClick={() => onUpdateSettings({ darkMode: !settings.darkMode })}
            title={settings.darkMode ? '切换至浅色护眼模式' : '切换至暗色模式'}
            className="p-2 rounded-lg border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-sage-500 transition-colors"
          >
            {settings.darkMode ? (
              <Sun className="w-4 h-4 text-amber-400" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>

          {audioMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setAudioMenuOpen(false)}
              />
              <div className="absolute right-0 top-12 z-50 w-64 rounded-2xl border border-paper-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl p-4 space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                    全局发音设置
                  </span>
                  <span className="text-[11px] text-sage-600 dark:text-sage-400">
                    三层降级引擎
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-700 dark:text-slate-200">
                    切词自动连读
                  </span>
                  <button
                    onClick={() => onUpdateSettings({ autoPlay: !settings.autoPlay })}
                    className={`w-11 h-6 rounded-full transition-colors p-0.5 ${
                      settings.autoPlay
                        ? 'bg-sage-600'
                        : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                  >
                    <div
                      className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
                        settings.autoPlay ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                <div>
                  <div className="text-sm text-slate-700 dark:text-slate-200 mb-2">
                    朗读语速
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {RATES.map((rate) => (
                      <button
                        key={rate}
                        onClick={() => onUpdateSettings({ rate })}
                        className={`py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                          settings.rate === rate
                            ? 'border-sage-600 bg-sage-50 text-sage-700 dark:bg-sage-700/30 dark:text-sage-100'
                            : 'border-paper-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-sage-400'
                        }`}
                      >
                        {rate.toFixed(1)}x
                      </button>
                    ))}
                  </div>
                </div>

                <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400 pt-1 border-t border-paper-100 dark:border-slate-800">
                  优先播放本地 AI 离线 MP3，其次在线高清词典音源并预加载后 2 词，离线无音频自动回退浏览器 TTS。
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
};
