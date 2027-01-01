//! AppKit logs an exception raised while it handles an event and carries on.
//! tao's `sendEvent:` override can't unwind, so the same exception aborts the
//! app instead (macOS 27's Writing Tools button over selected text raises one).
//! Catch it in `-[NSApplication sendEvent:]`, which tao's override calls.

use objc2::{
    class, exception, msg_send,
    runtime::{AnyClass, AnyObject, Imp, Sel},
    sel,
};
use std::{panic::AssertUnwindSafe, sync::OnceLock};

type SendEvent = unsafe extern "C-unwind" fn(&AnyObject, Sel, &AnyObject);

static ORIGINAL: OnceLock<SendEvent> = OnceLock::new();

pub fn install() {
    guard(class!(NSApplication));
}

fn guard(class: &AnyClass) {
    let Some(method) = class.instance_method(sel!(sendEvent:)) else { return };
    ORIGINAL.get_or_init(|| {
        // Both signatures are `-(void)sendEvent:(id)event`.
        unsafe {
            let original = std::mem::transmute::<Imp, SendEvent>(method.implementation());
            method.set_implementation(std::mem::transmute::<SendEvent, Imp>(send_event));
            original
        }
    });
}

unsafe extern "C-unwind" fn send_event(app: &AnyObject, selector: Sel, event: &AnyObject) {
    let Some(original) = ORIGINAL.get() else { return };
    let dispatch = AssertUnwindSafe(|| unsafe { original(app, selector, event) });
    if let Err(Some(error)) = exception::catch(dispatch) {
        let _: () = unsafe { msg_send![app, reportException: &*error] };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2::{define_class, rc::Retained, runtime::NSObject, ClassType};
    use std::sync::atomic::{AtomicUsize, Ordering};

    static REPORTED: AtomicUsize = AtomicUsize::new(0);

    define_class!(
        #[unsafe(super(NSObject))]
        struct FailingApp;

        impl FailingApp {
            #[unsafe(method(sendEvent:))]
            fn send_event(&self, _event: &AnyObject) {
                let empty: Retained<AnyObject> = unsafe { msg_send![class!(NSArray), array] };
                let _: *mut AnyObject = unsafe { msg_send![&*empty, objectAtIndex: 0usize] };
            }

            #[unsafe(method(reportException:))]
            fn report_exception(&self, _error: &AnyObject) {
                REPORTED.fetch_add(1, Ordering::SeqCst);
            }
        }
    );

    #[test]
    fn an_exception_during_an_event_is_reported_instead_of_escaping() {
        guard(FailingApp::class());
        let app: Retained<FailingApp> = unsafe { msg_send![FailingApp::class(), new] };
        let event = NSObject::new();
        let _: () = unsafe { msg_send![&*app, sendEvent: &*event] };
        assert_eq!(REPORTED.load(Ordering::SeqCst), 1);
    }
}
