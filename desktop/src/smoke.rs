// Compiled only for the local desktop check. Never write to the user's saved poses or Downloads.
use std::{env, path::PathBuf};
use tauri::{webview::WebviewWindowBuilder, App, Manager, Wry};

pub fn capture(path: &mut PathBuf) {
    *path = PathBuf::from(env::var_os("HANDREF_TEST_DIR").unwrap()).join("capture.png");
}

pub fn instrument(
    window: WebviewWindowBuilder<'_, Wry, App>,
) -> WebviewWindowBuilder<'_, Wry, App> {
    let window = window.profile_identifier(*b"HandRefTestStore");
    let phase = env::var("HANDREF_TEST_PHASE").unwrap();
    window
        // Mark the launch as counted, so test runs stay out of the statistics.
        // The settings persist between runs. Start the first phase without them: a garment that is already open
        // at launch isn't dressed again when the check selects it, and the check would wait forever.
        .initialization_script(format!(
            "window.testPhase = '{phase}'; sessionStorage.setItem('handref.launch.counted', '1');
            if (window.testPhase === 'save') localStorage.clear();"
        ))
        .on_document_title_changed(|view, title| {
            if let Some(message) = title.strip_prefix("test:") {
                println!("{message}");
                if message == "passed" || message.starts_with("failed") {
                    view.app_handle().exit(i32::from(message != "passed"));
                }
            }
        })
}
