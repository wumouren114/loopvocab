import React, { useEffect, useState } from 'react';
import type { AppSettings, ZoneId } from './types/vocab';
import { SESSION_TARGET } from './engine/loopScheduler';
import { audioPlayer } from './utils/audioPlayer';
import { Navbar, type NavTab } from './components/Navbar';
import { ExamPrepHome } from './components/ExamPrepHome';
import { StudySession } from './components/StudySession';
import { VocabTestView } from './components/VocabTestView';
import { WrongBookStats } from './components/WrongBookStats';

const SETTINGS_STORAGE_KEY = 'loopvocab_settings_v1';

const DEFAULT_SETTINGS: AppSettings = {
  accent: 'us',
  autoPlay: true,
  muted: false,
  rate: 1.0,
  darkMode: false,
  sessionTarget: SESSION_TARGET,
};

function loadInitialSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<NavTab>('prep');
  const [activeZone, setActiveZone] = useState<ZoneId | null>(null);
  const [settings, setSettings] = useState<AppSettings>(loadInitialSettings);

  // 同步暗色模式 class 与 localStorage 持久化
  useEffect(() => {
    const root = document.documentElement;
    if (settings.darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // 忽略隐私模式下 localStorage 写入异常
    }
  }, [settings]);

  // 同步全局发音配置到三层发音引擎
  useEffect(() => {
    audioPlayer.updateConfig({
      accent: settings.accent,
      rate: settings.rate,
      muted: settings.muted,
    });
  }, [settings.accent, settings.rate, settings.muted]);

  const handleUpdateSettings = (patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  };

  const handleChangeTab = (tab: NavTab) => {
    audioPlayer.stopAll();
    setActiveTab(tab);
    if (tab !== 'prep') {
      setActiveZone(null);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar
        activeTab={activeTab}
        onChangeTab={handleChangeTab}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
      />

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 py-6 sm:py-8">
        {activeTab === 'prep' &&
          (activeZone ? (
            <StudySession
              zone={activeZone}
              settings={settings}
              onExit={() => {
                audioPlayer.stopAll();
                setActiveZone(null);
              }}
            />
          ) : (
            <ExamPrepHome
              sessionTarget={settings.sessionTarget}
              onChangeSessionTarget={(target) =>
                handleUpdateSettings({ sessionTarget: target })
              }
              onSelectZone={(zone) => setActiveZone(zone)}
            />
          ))}

        {activeTab === 'test' && (
          <VocabTestView
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
          />
        )}

        {activeTab === 'stats' && <WrongBookStats settings={settings} />}
      </main>
    </div>
  );
};

export default App;
