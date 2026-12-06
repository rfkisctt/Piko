// Drives the decision hook end to end without opening Piko's window: the
// payload goes through the same parser and approval store the loopback server
// uses, `decide` blocks exactly like the hook process, and `answer` plays the
// part of a click on the notch card. `cargo test --test approval` runs this in
// a couple of seconds with no WebView.

use std::thread;
use std::time::Duration;

use piko_lib::approval_probe::{answer, approvals, decide};

#[test]
fn answers_an_antigravity_approval_without_the_window() {
    let app = tauri::test::mock_app();
    let handle = app.handle().clone();
    let payload = serde_json::json!({
        "piko_agent": "antigravity",
        "conversationId": "conv-rt",
        "hookEventName": "PreToolUse",
        "cwd": "C:\\project",
        "toolCall": {
            "id": "toolu_rt",
            "name": "run_command",
            "args": { "CommandLine": "npm test" }
        }
    });

    // `decide` blocks like the hook process does; answer it from here.
    let worker = {
        let handle = handle.clone();
        let payload = payload.clone();
        thread::spawn(move || decide(&handle, &payload))
    };
    let card = (0..400)
        .find_map(|_| match approvals().into_iter().next() {
            Some(card) => Some(card),
            None => {
                thread::sleep(Duration::from_millis(5));
                None
            }
        })
        .expect("the Antigravity card should reach the notch");

    assert_eq!(card.agent, "antigravity");
    assert_eq!(card.session_id, "antigravity:conv-rt");
    assert_eq!(card.title, "Running command npm test");
    assert_eq!(card.code, "npm test");
    assert_eq!(card.detail, "$ npm test");

    assert!(answer(&handle, &card.id, "deny"));
    assert_eq!(worker.join().unwrap()["decision"], "deny");
    assert!(approvals().is_empty());
}
