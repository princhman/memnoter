use block2::RcBlock;
use objc2::{rc::Retained, runtime::AnyObject, MainThreadMarker};
use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags, NSEventPhase, NSEventType};
use std::{cell::RefCell, ptr::NonNull};
use tauri::{AppHandle, Manager, WebviewWindow};

const COMMIT_DISTANCE: f64 = 65.0;

thread_local! {
    static MONITOR: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
}

struct ScrollGesture {
    window_number: isize,
    target: SwipeTarget,
    horizontal: f64,
    vertical_travel: f64,
}

pub fn install(app: AppHandle) {
    let gesture = RefCell::<Option<ScrollGesture>>::new(None);
    let handler = RcBlock::new(move |event: NonNull<NSEvent>| {
        // AppKit supplies a live event on the main thread.
        let native = unsafe { event.as_ref() };
        track_swipe(&app, native, &mut gesture.borrow_mut());
        event.as_ptr()
    });
    let mask = NSEventMask::ScrollWheel
        | NSEventMask::Swipe
        | NSEventMask::Magnify
        | NSEventMask::SmartMagnify
        | NSEventMask::Rotate;
    // Keep the app-local monitor for the lifetime of the main thread.
    let monitor = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &handler) };
    MONITOR.with(|slot| *slot.borrow_mut() = monitor);
}

fn track_swipe(app: &AppHandle, event: &NSEvent, gesture: &mut Option<ScrollGesture>) {
    let scroll_swipes = NSEvent::isSwipeTrackingFromScrollEventsEnabled();
    if event.r#type() != NSEventType::ScrollWheel {
        cancel_swipe(gesture);
        // AppKit can also deliver a discrete swipe for a different trackpad setup.
        if event.r#type() == NSEventType::Swipe && !scroll_swipes {
            let horizontal = event.deltaX();
            if horizontal.abs() > event.deltaY().abs() {
                if let Some(target) = SwipeTarget::for_event(app, event) {
                    target.send("commit", horizontal > 0.0, 1.0);
                }
            }
        }
        return;
    }
    if !scroll_swipes || !event.hasPreciseScrollingDeltas() || !event.momentumPhase().is_empty() {
        return;
    }
    let phase = event.phase();
    if phase.intersects(NSEventPhase::Cancelled | NSEventPhase::MayBegin)
        || event
            .modifierFlags()
            .intersects(NSEventModifierFlags::Control | NSEventModifierFlags::Command)
    {
        cancel_swipe(gesture);
        return;
    }
    if phase.contains(NSEventPhase::Began) {
        cancel_swipe(gesture);
        *gesture = SwipeTarget::for_event(app, event).map(|target| ScrollGesture {
            window_number: event.windowNumber(),
            target,
            horizontal: 0.0,
            vertical_travel: 0.0,
        });
    }
    let Some(active) = gesture.as_mut() else {
        return;
    };
    if active.window_number != event.windowNumber() {
        cancel_swipe(gesture);
        return;
    }

    let changed = phase.intersects(NSEventPhase::Began | NSEventPhase::Changed);
    if changed {
        active.horizontal += event.scrollingDeltaX();
        active.vertical_travel += event.scrollingDeltaY().abs();
    }
    let distance = active.horizontal.abs();
    let progress = if distance >= 2.0 * active.vertical_travel {
        (distance / COMMIT_DISTANCE).min(1.0)
    } else {
        0.0
    };
    let back = active.horizontal > 0.0;
    if phase.contains(NSEventPhase::Ended) {
        let finished = gesture.take().unwrap();
        if progress >= 1.0 {
            finished.target.send("commit", back, progress);
        } else {
            finished.target.send("cancel", back, 0.0);
        }
    } else if changed {
        active.target.send("progress", back, progress);
    }
}

fn cancel_swipe(gesture: &mut Option<ScrollGesture>) {
    if let Some(active) = gesture.take() {
        active.target.send("cancel", false, 0.0);
    }
}

struct SwipeTarget {
    window: WebviewWindow,
    x: f64,
    y: f64,
}

impl SwipeTarget {
    fn for_event(app: &AppHandle, event: &NSEvent) -> Option<Self> {
        let native_window = MainThreadMarker::new().and_then(|main| event.window(main))?;
        let handle = Retained::as_ptr(&native_window).cast_mut().cast();
        let window = app
            .webview_windows()
            .into_values()
            .find(|w| w.ns_window().ok() == Some(handle))?;
        let view = native_window.contentView()?;
        // The webview fills the content view. Convert to the DOM's top-left origin.
        let point = view.convertPoint_fromView(event.locationInWindow(), None);
        let bounds = view.bounds();
        let x = point.x - bounds.origin.x;
        let local_y = point.y - bounds.origin.y;
        let y = if view.isFlipped() {
            local_y
        } else {
            bounds.size.height - local_y
        };
        if !(0.0..bounds.size.width).contains(&x) || !(0.0..bounds.size.height).contains(&y) {
            return None;
        }
        Some(Self { window, x, y })
    }

    fn send(&self, phase: &str, back: bool, progress: f64) {
        let detail = serde_json::json!({
            "x": self.x, "y": self.y, "phase": phase, "back": back, "progress": progress,
        });
        let _ = self.window.eval(format!(
            "window.dispatchEvent(new CustomEvent('memnoter:navigation-swipe', {{ detail: {detail} }}))"
        ));
    }
}
