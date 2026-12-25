//! 포스트잇을 둘 자리 계산. 위치는 모두 물리 픽셀이다.

use crate::model::{NoteView, MIN_NOTE_HEIGHT, MIN_NOTE_WIDTH};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Screen {
    pub name: Option<String>,
    /// 작업 표시줄을 뺀 영역
    pub work: Rect,
    pub scale: f64,
}

/// 제목줄이 이만큼은 보여야 잡아서 옮길 수 있다.
const GRAB_WIDTH: i32 = 80;
const TITLE_HEIGHT: i32 = 34;
const CASCADE: i32 = 28;

fn overlap(a0: i32, a1: i32, b0: i32, b1: i32) -> i32 {
    (a1.min(b1) - a0.max(b0)).max(0)
}

fn is_grabbable(note: Rect, screen: &Screen) -> bool {
    let w = screen.work;
    let scaled = |v: i32| (v as f64 * screen.scale) as i32;
    let visible = overlap(note.x, note.x + note.w, w.x, w.x + w.w);
    let title = overlap(note.y, note.y + scaled(TITLE_HEIGHT), w.y, w.y + w.h);
    visible >= scaled(GRAB_WIDTH).min(note.w) && title >= scaled(TITLE_HEIGHT) / 2
}

fn distance(note: Rect, work: Rect) -> i64 {
    let (cx, cy) = (note.x + note.w / 2, note.y + note.h / 2);
    let dx = (cx - cx.clamp(work.x, work.x + work.w)) as i64;
    let dy = (cy - cy.clamp(work.y, work.y + work.h)) as i64;
    dx * dx + dy * dy
}

fn size_on(view: &NoteView, screen: &Screen) -> (i32, i32) {
    let fit = |v: f64, min: f64, max: i32| ((v.max(min) * screen.scale).round() as i32).min(max);
    (fit(view.width, MIN_NOTE_WIDTH, screen.work.w), fit(view.height, MIN_NOTE_HEIGHT, screen.work.h))
}

fn clamp_into(note: Rect, work: Rect) -> Rect {
    Rect {
        x: note.x.clamp(work.x, work.x + work.w - note.w),
        y: note.y.clamp(work.y, work.y + work.h - note.h),
        ..note
    }
}

/// 저장된 자리가 지금 화면에서 잡을 수 있는 곳이면 그대로, 아니면 가장 가까운 화면 안으로 옮긴다.
/// `screens`의 첫 번째는 주 모니터다. 자리가 없는 새 포스트잇은 주 모니터에 `nth`번째로 비껴 놓는다.
pub fn place(view: &NoteView, screens: &[Screen], nth: usize) -> Option<Rect> {
    let primary = screens.first()?;
    let (Some(x), Some(y)) = (view.x, view.y) else {
        let (w, h) = size_on(view, primary);
        let work = primary.work;
        let margin = (48.0 * primary.scale) as i32;
        let step = (CASCADE as f64 * primary.scale) as i32;
        let slots = ((work.h - h - 2 * margin) / step.max(1)).max(1);
        let offset = (nth as i32 % slots) * step;
        let note = Rect { x: work.x + work.w - w - margin - offset, y: work.y + margin + offset, w, h };
        return Some(clamp_into(note, work));
    };
    for screen in screens {
        let (w, h) = size_on(view, screen);
        let note = Rect { x, y, w, h };
        if is_grabbable(note, screen) {
            return Some(note);
        }
    }
    let rough = |s: &Screen| {
        let (w, h) = size_on(view, s);
        Rect { x, y, w, h }
    };
    let nearest = screens.iter().min_by_key(|s| distance(rough(s), s.work))?;
    Some(clamp_into(rough(nearest), nearest.work))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(x: i32, y: i32, w: i32, h: i32, scale: f64) -> Screen {
        Screen { name: None, work: Rect { x, y, w, h }, scale }
    }
    fn at(x: i32, y: i32) -> NoteView {
        NoteView { x: Some(x), y: Some(y), ..Default::default() }
    }

    #[test]
    fn keeps_a_reachable_position() {
        let screens = [screen(0, 0, 1920, 1040, 1.0), screen(-1920, 0, 1920, 1080, 1.0)];
        assert_eq!(place(&at(100, 200), &screens, 0), Some(Rect { x: 100, y: 200, w: 320, h: 300 }));
        assert_eq!(place(&at(-1000, 50), &screens, 0), Some(Rect { x: -1000, y: 50, w: 320, h: 300 }));
        // 가장자리에 걸쳐 있어도 잡을 수 있으면 그대로 둔다.
        assert_eq!(place(&at(1800, 900), &screens, 0).unwrap().x, 1800);
    }

    #[test]
    fn brings_notes_back_when_their_monitor_is_gone() {
        let screens = [screen(0, 0, 1920, 1040, 1.0)];
        assert_eq!(place(&at(-1000, 50), &screens, 0), Some(Rect { x: 0, y: 50, w: 320, h: 300 }));
        assert_eq!(place(&at(3000, 5000), &screens, 0), Some(Rect { x: 1600, y: 740, w: 320, h: 300 }));
        // 제목줄이 화면 위로 나가면 옮길 수 없다.
        assert_eq!(place(&at(100, -200), &screens, 0).unwrap().y, 0);
    }

    #[test]
    fn uses_the_scale_of_the_monitor_it_lands_on() {
        let screens = [screen(0, 0, 2560, 1400, 1.5), screen(2560, 0, 1920, 1080, 1.0)];
        assert_eq!(place(&at(10, 10), &screens, 0).unwrap().w, 480);
        assert_eq!(place(&at(2600, 10), &screens, 0).unwrap().w, 320);
    }

    #[test]
    fn new_notes_do_not_stack_exactly_and_stay_on_screen() {
        let screens = [screen(0, 0, 1366, 728, 1.0)];
        let spots: Vec<Rect> = (0..20).map(|i| place(&NoteView::default(), &screens, i).unwrap()).collect();
        assert_ne!((spots[0].x, spots[0].y), (spots[1].x, spots[1].y));
        for s in spots {
            assert!(s.x >= 0 && s.y >= 0 && s.x + s.w <= 1366 && s.y + s.h <= 728, "{s:?}");
        }
    }

    #[test]
    fn a_huge_note_is_cut_to_the_screen() {
        let screens = [screen(0, 0, 800, 600, 1.0)];
        let view = NoteView { width: 5000.0, height: 5000.0, ..Default::default() };
        assert_eq!(place(&view, &screens, 0), Some(Rect { x: 0, y: 0, w: 800, h: 600 }));
    }
}
