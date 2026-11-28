import React from 'react';
import { BookOpen, ClipboardCheck, BarChart3, Settings } from 'lucide-react';

export type BottomTab = 'study' | 'test' | 'stats' | 'settings';

interface BottomTabBarProps {
  activeTab: BottomTab;
  onChangeTab: (tab: BottomTab) => void;
}

const TABS: Array<{ id: BottomTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'study', label: '背诵', icon: BookOpen },
  { id: 'test', label: '测试', icon: ClipboardCheck },
  { id: 'stats', label: '统计', icon: BarChart3 },
  { id: 'settings', label: '设置', icon: Settings },
];

/**
 * 仿微信底部固定 4 Tab 导航栏（适配移动端底部安全区）
 * 进入沉浸态（背词会话 / 测试答题）时由父级自动隐藏
 */
export const BottomTabBar: React.FC<BottomTabBarProps> = ({
  activeTab,
  onChangeTab,
}) => {
  return (
    <nav
      aria-label="主导航"
      className="fixed bottom-0 inset-x-0 z-40 border-t border-paper-200/90 dark:border-slate-800 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md safe-bottom"
    >
      <div className="max-w-lg mx-auto grid grid-cols-4 h-14">
        {TABS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onChangeTab(id)}
              className={`flex flex-col items-center justify-center gap-0.5 transition-colors ${
                active
                  ? 'text-sage-600 dark:text-sage-400'
                  : 'text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
              }`}
            >
              <Icon className={`w-5 h-5 ${active ? 'stroke-[2.3]' : 'stroke-[1.8]'}`} />
              <span className={`text-[11px] leading-none ${active ? 'font-semibold' : 'font-medium'}`}>
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
