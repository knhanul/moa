use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::model::NoteView;
use crate::store::Store;

pub struct AppState {
    pub store: Store,
    /// 저장 위치를 바꿨을 때 그 위치를 적어 두는 폴더. 자료 폴더와 달리 옮기지 않는다.
    pub config_dir: PathBuf,
    /// 열려 있는 포스트잇의 배치. 아직 저장된 적 없는 빈 포스트잇도 들어 있다.
    pub notes: Mutex<HashMap<String, NoteView>>,
    /// 옮기거나 크기를 바꿔 배치를 다시 기록해야 하는 포스트잇
    pub moved: Mutex<HashSet<String>>,
    /// 창 닫기를 요청한 시각. 화면이 응답하지 않을 때 강제로 닫는 데 쓴다.
    pub close_requests: Mutex<HashMap<String, Instant>>,
    pub shortcut_errors: Mutex<Vec<ShortcutError>>,
    pub flushes: FlushTracker,
    pub tray_dirty: AtomicBool,
    pub quitting: AtomicBool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutError {
    pub action: &'static str,
    pub shortcut: String,
    pub message: String,
}

pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl AppState {
    pub fn new(store: Store, config_dir: PathBuf) -> Self {
        Self {
            store,
            config_dir,
            notes: Mutex::default(),
            moved: Mutex::default(),
            close_requests: Mutex::default(),
            shortcut_errors: Mutex::default(),
            flushes: FlushTracker::default(),
            tray_dirty: AtomicBool::new(false),
            quitting: AtomicBool::new(false),
        }
    }
}

/// 여러 창에 저장을 요청하고 모두 대답할 때까지 기다린다.
#[derive(Default)]
pub struct FlushTracker {
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, Round>>,
    changed: Condvar,
}

#[derive(Default)]
struct Round {
    pending: HashSet<String>,
    failed: Vec<String>,
}

impl FlushTracker {
    pub fn begin(&self, windows: impl IntoIterator<Item = String>) -> u64 {
        let token = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        lock(&self.waiting).insert(token, Round { pending: windows.into_iter().collect(), failed: Vec::new() });
        token
    }

    pub fn finish(&self, token: u64, window: &str, ok: bool) {
        if let Some(round) = lock(&self.waiting).get_mut(&token) {
            if round.pending.remove(window) && !ok {
                round.failed.push(window.to_string());
            }
        }
        self.changed.notify_all();
    }

    /// 비운 메모를 휴지통으로 보낼 때처럼, 대답 대신 창이 닫힌 경우
    pub fn window_closed(&self, window: &str) {
        for round in lock(&self.waiting).values_mut() {
            round.pending.remove(window);
        }
        self.changed.notify_all();
    }

    /// 저장하지 못했거나 시간 안에 대답하지 않은 창을 돌려준다.
    pub fn wait(&self, token: u64, timeout: Duration) -> Vec<String> {
        let guard = lock(&self.waiting);
        let busy = |rounds: &mut HashMap<u64, Round>| rounds.get(&token).is_some_and(|r| !r.pending.is_empty());
        let (mut rounds, _) =
            self.changed.wait_timeout_while(guard, timeout, busy).unwrap_or_else(|e| e.into_inner());
        let Some(round) = rounds.remove(&token) else { return Vec::new() };
        round.failed.into_iter().chain(round.pending).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn waits_for_every_window_and_reports_the_ones_that_failed() {
        let tracker = Arc::new(FlushTracker::default());
        let token = tracker.begin(["a", "b", "c"].map(String::from));
        let other = tracker.clone();
        let answers = std::thread::spawn(move || {
            other.finish(token, "a", true);
            other.finish(token + 1, "c", true); // 다른 요청의 대답은 세지 않는다.
            std::thread::sleep(Duration::from_millis(30));
            other.finish(token, "b", false);
        });
        let mut left = tracker.wait(token, Duration::from_millis(200));
        answers.join().unwrap();
        left.sort();
        assert_eq!(left, ["b", "c"]);

        let token = tracker.begin(["a".to_string()]);
        tracker.window_closed("a");
        assert!(tracker.wait(token, Duration::from_secs(5)).is_empty());

        let token = tracker.begin(Vec::new());
        assert!(tracker.wait(token, Duration::from_secs(5)).is_empty());
    }
}
