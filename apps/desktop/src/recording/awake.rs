//! Keeps the computer from sleeping while a guard is held. The display may
//! still turn off.

/// Holds off App Nap and idle system sleep until dropped.
#[cfg(target_os = "macos")]
pub struct Awake(objc2::rc::Retained<objc2::runtime::ProtocolObject<dyn objc2::runtime::NSObjectProtocol>>);

#[cfg(target_os = "macos")]
impl Awake {
    pub fn new(reason: &str) -> Self {
        Self(objc2_foundation::NSProcessInfo::processInfo().beginActivityWithOptions_reason(
            objc2_foundation::NSActivityOptions::UserInitiated,
            &objc2_foundation::NSString::from_str(reason),
        ))
    }
}

#[cfg(target_os = "macos")]
impl Drop for Awake {
    fn drop(&mut self) {
        unsafe { objc2_foundation::NSProcessInfo::processInfo().endActivity(&self.0) };
    }
}

/// Inhibitors are released when their file or connection closes, so they are
/// only held, never read. A desktop without one of the services is skipped.
#[cfg(target_os = "linux")]
pub struct Awake {
    _logind: Vec<dbus::arg::OwnedFd>,
    _session: Option<dbus::blocking::Connection>,
}

#[cfg(target_os = "linux")]
impl Awake {
    pub fn new(reason: &str) -> Self {
        use dbus::blocking::Connection;
        let wait = std::time::Duration::from_secs(2);
        // Asked for one by one: a policy may refuse to block sleep and still
        // allow holding off idle actions.
        let bus = Connection::new_system().ok();
        let logind = ["idle", "sleep"].into_iter().filter_map(|what| {
            bus.as_ref()?.with_proxy("org.freedesktop.login1", "/org/freedesktop/login1", wait)
                .method_call("org.freedesktop.login1.Manager", "Inhibit", (what, "Memnoter", reason, "block"))
                .map(|(fd,): (dbus::arg::OwnedFd,)| fd)
                .map_err(|error| eprintln!("Keeping the computer awake ({what}): {error}"))
                .ok()
        }).collect();
        // GNOME and KDE decide about their own idle suspend.
        let session = Connection::new_session().ok().inspect(|bus| {
            let _: Result<(u32,), _> = bus.with_proxy("org.gnome.SessionManager", "/org/gnome/SessionManager", wait)
                .method_call("org.gnome.SessionManager", "Inhibit", ("Memnoter", 0u32, reason, 4u32));
            let _: Result<(u32,), _> = bus.with_proxy("org.freedesktop.PowerManagement.Inhibit", "/org/freedesktop/PowerManagement/Inhibit", wait)
                .method_call("org.freedesktop.PowerManagement.Inhibit", "Inhibit", ("Memnoter", reason));
        });
        Self { _logind: logind, _session: session }
    }
}

/// A power request belongs to its handle, not to a thread, so guards nest.
#[cfg(windows)]
pub struct Awake(Option<windows::Win32::Foundation::HANDLE>);

#[cfg(windows)]
impl Awake {
    pub fn new(reason: &str) -> Self {
        use windows::core::PWSTR;
        use windows::Win32::System::Power::{PowerCreateRequest, PowerRequestSystemRequired, PowerSetRequest};
        use windows::Win32::System::SystemServices::POWER_REQUEST_CONTEXT_VERSION;
        use windows::Win32::System::Threading::{POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0};
        let mut reason: Vec<u16> = reason.encode_utf16().chain([0]).collect();
        let context = REASON_CONTEXT {
            Version: POWER_REQUEST_CONTEXT_VERSION,
            Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
            Reason: REASON_CONTEXT_0 { SimpleReasonString: PWSTR(reason.as_mut_ptr()) },
        };
        let request = unsafe { PowerCreateRequest(&context) }.ok().filter(|&request| {
            let set = unsafe { PowerSetRequest(request, PowerRequestSystemRequired) }.is_ok();
            if !set {
                let _ = unsafe { windows::Win32::Foundation::CloseHandle(request) };
            }
            set
        });
        if request.is_none() {
            eprintln!("The computer could not be kept awake");
        }
        Self(request)
    }
}

#[cfg(windows)]
impl Drop for Awake {
    fn drop(&mut self) {
        if let Some(request) = self.0.take() {
            let _ = unsafe { windows::Win32::Foundation::CloseHandle(request) };
        }
    }
}
