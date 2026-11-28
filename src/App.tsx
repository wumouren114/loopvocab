import React, { useEffect, useState } from 'react';
import type { AppSettings, ZoneId } from './types/vocab';
import { SESSION_TARGET } from './engine/loopScheduler';
import { audioPlayer } from './utils/audioPlayer';
import { BottomTabBar, type BottomTab } from './components/BottomTabBar';
import { ExamPrepHome } from './components/ExamPrepHome';
import { StudySession } from './components/StudySession';
import { VocabTestView } from './components/VocabTestView';
import { WrongBookStats } from './components/WrongBookStats';
import { SettingsView } from './components/SettingsView';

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
  const [activeTab, setActiveTab] = useState<BottomTab>('study');
  const [activeZone, setActiveZone] = useState<ZoneId | null>(null);
  const [testImmersive, setTestImmersive] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(loadInitialSettings);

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

  const handleChangeTab = (tab: BottomTab) => {
    audioPlayer.stopAll();
    setActiveTab(tab);
    if (tab !== 'study') {
      setActiveZone(null);
    }
  };

  // 进入「背词会话页」或「测试答题页」时自动进入沉浸态，隐藏底部 4 Tab 导航栏
  const isImmersive =
    (activeTab === 'study' && activeZone !== null) ||
    (activeTab === 'test' && testImmersive);

  return (
    <div className="min-h-dvh flex flex-col safe-top">
      <main
        className={`flex-1 w-full mx-auto px-3.5 pt-3 ${
          isImmersive ? 'pb-4' : 'pb-20'
        }`}
      >
        {activeTab === 'study' &&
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
            onImmersiveChange={setTestImmersive}
          />
        )}

        {activeTab === 'stats' && <WrongBookStats settings={settings} onGoToTest={() => handleChangeTab('test')} />}

        {activeTab === 'settings' && (
          <SettingsView
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            onAccountReset={() => {
              audioPlayer.stopAll();
              setSettings(DEFAULT_SETTINGS);
              setActiveZone(null);
              setTestImmersive(false);
              setActiveTab('study');
            }}
          />
        )}
      </main>

      {!isImmersive && (
        <BottomTabBar activeTab={activeTab} onChangeTab={handleChangeTab} />
      )}
    </div>
  );
};

export default App;
