import { useEffect, useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import { backend, errorMessage, type AppSettings, type SettingsView } from './backend';
import { shortcutFromEvent } from './shortcut';

const SHORTCUTS: Array<{ key: 'shortcutNew' | 'shortcutList' | 'shortcutToggle'; label: string }> = [
  { key: 'shortcutNew', label: '새 메모' },
  { key: 'shortcutList', label: '메모 목록' },
  { key: 'shortcutToggle', label: '전체 표시/숨김' },
];

export function SettingsWindow() {
  const [view, setView] = useState<SettingsView | null>(null);
  const [error, setError] = useState('');
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    backend.getSettings().then(setView, (err) => setError(errorMessage(err)));
  }, []);

  const run = async (work: () => Promise<void>) => {
    setError('');
    try {
      await work();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (!view) return <main className="panel">{error && <p className="panel-error" role="alert">{error}</p>}</main>;

  const update = (patch: Partial<AppSettings>) =>
    void run(async () => setView(await backend.updateSettings({ ...view.settings, ...patch })));

  const moveData = () =>
    void run(async () => {
      setMoving(true);
      try {
        // 옮기고 나면 앱이 다시 시작되므로 그때까지 화면을 그대로 둔다.
        if (!(await backend.moveDataDir())) setMoving(false);
      } catch (err) {
        setMoving(false);
        throw err;
      }
    });

  return (
    <main className="panel">
      <header className="panel-head"><h1>설정</h1></header>
      {error && <p className="panel-error" role="alert">{error}</p>}

      <section className="setting-group">
        <h2>시작</h2>
        <label className="setting-check">
          <input
            type="checkbox"
            checked={view.autostart}
            onChange={(e) => {
              const enabled = e.target.checked;
              void run(async () => {
                const autostart = await backend.setAutostart(enabled);
                setView((v) => v && { ...v, autostart });
              });
            }}
          />
          윈도우를 시작할 때 자동으로 실행
        </label>
        <label className="setting-check">
          <input type="checkbox" checked={view.settings.startInTray} onChange={(e) => update({ startInTray: e.target.checked })} />
          자동으로 실행될 때는 포스트잇을 펼치지 않고 트레이에만 두기
        </label>
        <label className="setting-check">
          <input type="checkbox" checked={view.settings.restoreNotes} onChange={(e) => update({ restoreNotes: e.target.checked })} />
          다시 실행할 때 열려 있던 포스트잇 복원
        </label>
      </section>

      <section className="setting-group">
        <h2>전역 단축키</h2>
        <p className="setting-help">칸을 누르고 원하는 조합을 누르세요. 다른 프로그램을 쓰는 중에도 동작합니다.</p>
        {SHORTCUTS.map(({ key, label }) => {
          const failed = view.shortcutErrors.find((e) => e.action === key);
          return (
            <div key={key} className="setting-shortcut">
              <label htmlFor={key}>{label}</label>
              <input
                id={key}
                readOnly
                value={view.settings[key] || '사용 안 함'}
                aria-invalid={Boolean(failed)}
                onKeyDown={(e) => {
                  if (e.key === 'Tab') return;
                  e.preventDefault();
                  const next = shortcutFromEvent(e.nativeEvent);
                  if (next && next !== view.settings[key]) update({ [key]: next });
                }}
              />
              <button type="button" className="panel-icon" aria-label={`${label} 단축키 쓰지 않기`} title="사용 안 함" disabled={!view.settings[key]} onClick={() => update({ [key]: '' })}><X size={15} /></button>
              {failed && <p className="panel-error">{failed.message}</p>}
            </div>
          );
        })}
      </section>

      <section className="setting-group">
        <h2>저장 위치</h2>
        <p className="setting-path">{view.dataDir}</p>
        <p className="setting-help">메모와 첨부파일은 이 PC에만 저장하며 인터넷으로 보내지 않습니다.</p>
        <div className="setting-actions">
          <button type="button" className="panel-secondary" onClick={() => void run(backend.openDataDir)}><FolderOpen size={15} /> 폴더 열기</button>
          <button type="button" className="panel-secondary" disabled={moving} onClick={moveData}>{moving ? '옮기는 중…' : '위치 변경'}</button>
        </div>
        <p className="setting-help">위치를 바꾸면 자료를 복사해 확인한 뒤 앱을 다시 시작합니다. 이전 폴더의 자료는 지우지 않습니다.</p>
      </section>

      <footer className="setting-version">누니 모아 포스트잇 {view.version}</footer>
    </main>
  );
}
