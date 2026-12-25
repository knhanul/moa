import ReactDOM from 'react-dom/client';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import '@nuni-moa/editor/styles.css';
import './styles.css';
import { ListWindow } from './ListWindow';
import { NoteWindow } from './note/NoteWindow';
import { SettingsWindow } from './SettingsWindow';

/** 어떤 창인지는 Rust가 붙인 이름으로 정해진다. */
const label = getCurrentWebviewWindow().label;

function view() {
  if (label.startsWith('note-')) return <NoteWindow memoId={label.slice('note-'.length)} />;
  if (label === 'settings') return <SettingsWindow />;
  return <ListWindow />;
}

document.documentElement.dataset.window = label.startsWith('note-') ? 'note' : 'panel';
ReactDOM.createRoot(document.getElementById('root')!).render(view());
