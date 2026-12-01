use base64::Engine as _;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession, GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
};
use windows::Storage::Streams::{DataReader, IRandomAccessStreamWithContentType};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub active: bool,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub source: String,
    pub playing: bool,
    pub position: f64,
    pub duration: f64,
    pub artwork: Option<String>,
    pub can_next: bool,
    pub can_prev: bool,
    /// "music", "video", "image" or "unknown" — the session's own playback
    /// type. A browser playing YouTube, TikTok or a reel reports video, which
    /// is how the notch tells a song from a clip when the title says nothing.
    pub kind: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaTick {
    pub position: f64,
    pub playing: bool,
    /// Unix timestamp (ms) at the exact moment position was read from the OS.
    /// The frontend adds elapsed time since this stamp to compensate for IPC latency.
    pub measured_at_ms: u64,
}

enum Command {
    Toggle,
    Next,
    Previous,
    Seek(f64),
}

#[derive(Clone)]
pub struct MediaHandle {
    tx: Sender<Command>,
    latest: Arc<Mutex<MediaInfo>>,
}

impl MediaHandle {
    pub fn latest(&self) -> MediaInfo {
        self.latest.lock().map(|v| v.clone()).unwrap_or_default()
    }

    pub fn control(&self, action: &str) {
        let command = match action {
            "toggle" => Command::Toggle,
            "next" => Command::Next,
            "prev" => Command::Previous,
            _ => return,
        };
        let _ = self.tx.send(command);
    }

    pub fn seek(&self, seconds: f64) {
        let _ = self.tx.send(Command::Seek(seconds));
    }
}

pub fn start(app: AppHandle) -> MediaHandle {
    let (tx, rx) = mpsc::channel::<Command>();
    let latest = Arc::new(Mutex::new(MediaInfo::default()));
    let handle = MediaHandle {
        tx,
        latest: latest.clone(),
    };

    // Players that never publish a cover (browser tabs, YT Music, TikTok) get
    // one looked up from the public iTunes catalogue instead of showing the
    // app icon. The fetch runs on its own thread so the tick never stalls.
    let covers: Arc<Mutex<HashMap<String, String>>> = Arc::new(Mutex::new(HashMap::new()));
    let (cover_tx, cover_rx) = mpsc::channel::<String>();
    spawn_cover_worker(cover_rx, covers.clone());

    thread::spawn(move || {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }

        let manager = loop {
            if let Ok(operation) = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            {
                if let Ok(manager) = operation.join() {
                    break manager;
                }
            }
            thread::sleep(Duration::from_secs(2));
        };

        let mut cached_art_key = String::new();
        // Which app the notch is following; see pick_session.
        let mut sticky_source = String::new();
        let mut cached_art: Option<String> = None;
        let mut art_failed_at: Option<Instant> = None;
        // (source app, artwork hash) pairs that turned out to be the app's own
        // mark rather than a sleeve, e.g. the Chrome logo on a silent tab
        let mut icon_marks: Vec<(String, u64)> = Vec::new();
        let mut signature = String::new();
        let mut last_tick = Instant::now();
        let mut last_cover_key = String::new();

        loop {
            match rx.recv_timeout(Duration::from_millis(500)) {
                Ok(command) => run_command(&manager, command, &mut sticky_source),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }

            let (mut info, art_key) = read_state(
                &manager,
                &cached_art_key,
                &mut cached_art,
                &mut art_failed_at,
                &mut icon_marks,
                &mut sticky_source,
            );

            if info.artwork.is_none() && !info.title.trim().is_empty() {
                let key = format!("{}|{}", info.title, info.artist);
                if let Ok(store) = covers.lock() {
                    if let Some(cover) = store.get(&key) {
                        info.artwork = Some(cover.clone());
                    }
                }
                if last_cover_key != key {
                    last_cover_key = key.clone();
                    let _ = cover_tx.send(key);
                }
            }

            if let Ok(mut guard) = latest.lock() {
                *guard = info.clone();
            }

            let changed = format!(
                "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
                info.active,
                info.title,
                info.artist,
                info.album,
                info.source,
                info.playing,
                info.duration.round() as i64,
                info.artwork.is_some(),
                info.can_next,
                info.can_prev,
                info.kind
            );
            let now = Instant::now();
            let just_changed = changed != signature;
            if just_changed || now.duration_since(last_tick) >= Duration::from_millis(500) {
                if just_changed {
                    let _ = app.emit("piko://media", &info);
                    signature = changed;
                }
                if info.active {
                    let measured_at_ms = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_millis() as u64;
                    let _ = app.emit(
                        "piko://media-tick",
                        &MediaTick {
                            position: info.position,
                            playing: info.playing,
                            measured_at_ms,
                        },
                    );
                    last_tick = now;
                }
            }
            cached_art_key = art_key;
        }
    });

    handle
}

fn read_state(
    manager: &GlobalSystemMediaTransportControlsSessionManager,
    cached_key: &str,
    cached_art: &mut Option<String>,
    art_failed_at: &mut Option<Instant>,
    icon_marks: &mut Vec<(String, u64)>,
    sticky: &mut String,
) -> (MediaInfo, String) {
    let Some(session) = pick_session(manager, sticky) else {
        return (MediaInfo::default(), String::new());
    };

    let mut info = MediaInfo {
        active: true,
        ..Default::default()
    };

    info.source = friendly_source(&session);

    if let Ok(playback) = session.GetPlaybackInfo() {
        if let Ok(status) = playback.PlaybackStatus() {
            info.playing =
                status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing;
        }
        if let Ok(kind) = playback.PlaybackType() {
            if let Ok(kind) = kind.Value() {
                info.kind = match kind.0 {
                    1 => "music".into(),
                    2 => "video".into(),
                    3 => "image".into(),
                    _ => "unknown".into(),
                };
            }
        }
        if let Ok(controls) = playback.Controls() {
            info.can_next = controls.IsNextEnabled().unwrap_or(false);
            info.can_prev = controls.IsPreviousEnabled().unwrap_or(false);
        }
    }

    let mut art_key = cached_key.to_string();
    if let Ok(properties) = session
        .TryGetMediaPropertiesAsync()
        .and_then(|operation| operation.join())
    {
        info.title = properties
            .Title()
            .map(|v| v.to_string())
            .unwrap_or_default();
        info.artist = properties
            .Artist()
            .map(|v| v.to_string())
            .unwrap_or_default();
        info.album = properties
            .AlbumTitle()
            .map(|v| v.to_string())
            .unwrap_or_default();
        art_key = format!("{}|{}", info.title, info.artist);

        let should_try_art = art_key != cached_key
            || (cached_art.is_none()
                && art_failed_at
                    .map(|when| when.elapsed() > Duration::from_secs(6))
                    .unwrap_or(true));
        if should_try_art && !info.title.is_empty() {
            match thumbnail_data_url(&properties) {
                Some(art) => {
                    let hash = art_hash(&art);
                    let known = icon_marks
                        .iter()
                        .any(|(source, seen)| source == &info.source && *seen == hash);
                    // The same picture arriving for a different song, from a
                    // browser, is that browser's own mark and not a sleeve.
                    let repeats = cached_art.as_deref() == Some(art.as_str())
                        && !cached_key.is_empty()
                        && cached_key != art_key;
                    if known || (is_browser_source(&info.source) && repeats) {
                        if !known {
                            if icon_marks.len() >= 12 {
                                icon_marks.remove(0);
                            }
                            icon_marks.push((info.source.clone(), hash));
                        }
                        // no sleeve from the session: let the catalogue answer
                        *cached_art = None;
                        *art_failed_at = Some(Instant::now());
                    } else {
                        *cached_art = Some(art);
                        *art_failed_at = None;
                    }
                }
                None => {
                    *cached_art = None;
                    *art_failed_at = Some(Instant::now());
                }
            }
        }
        info.artwork = cached_art.clone();
    } else {
        info.artwork = cached_art.clone();
    }

    if let Ok(timeline) = session.GetTimelineProperties() {
        let start = timeline
            .StartTime()
            .map(|value| value.Duration)
            .unwrap_or(0);
        let end = timeline.EndTime().map(|value| value.Duration).unwrap_or(0);
        let position = timeline.Position().map(|value| value.Duration).unwrap_or(0);
        info.duration = ((end - start).max(0) as f64) / 10_000_000.0;

        // LastUpdatedTime is the UTC wall-clock moment when Position was stamped.
        // By advancing Position by (now - LastUpdatedTime) we get a real-time
        // position without any polling lag — exactly what Spotify's own UI does.
        let last_updated = timeline
            .LastUpdatedTime()
            .map(|ft| ft.UniversalTime) // 100-ns ticks since 1601-01-01
            .unwrap_or(0);

        let interpolated = if info.playing && last_updated > 0 {
            // Convert Windows FILETIME (100-ns since 1601) to Unix epoch ms.
            // Difference between 1601-01-01 and 1970-01-01 is 11_644_473_600 seconds.
            const EPOCH_DIFF_100NS: i64 = 11_644_473_600 * 10_000_000;
            let last_updated_unix_ms = (last_updated - EPOCH_DIFF_100NS).max(0) / 10_000;
            let now_unix_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as i64;
            let elapsed_s = ((now_unix_ms - last_updated_unix_ms).max(0) as f64) / 1000.0;
            let raw = (((position - start).max(0)) as f64) / 10_000_000.0;
            raw + elapsed_s
        } else {
            (((position - start).max(0)) as f64) / 10_000_000.0
        };

        info.position = if info.duration > 0.0 {
            interpolated.min(info.duration).max(0.0)
        } else {
            interpolated.max(0.0)
        };
    }

    (info, art_key)
}

fn session_app_id(session: &GlobalSystemMediaTransportControlsSession) -> String {
    session
        .SourceAppUserModelId()
        .map(|value| value.to_string())
        .unwrap_or_default()
}

/// Which session the notch follows.
///
/// `sticky` is the app that was on screen a moment ago. Windows hands `Current`
/// to whichever app touched the media session last — so when YouTube Music
/// buffers for a beat during a skip, a paused Spotify could become `Current`
/// and its cover flashed over the track that was actually playing. Keeping the
/// session we already show while it is still alive fixes that; only a session
/// that is genuinely playing somewhere else takes the notch over.
fn pick_session(
    manager: &GlobalSystemMediaTransportControlsSessionManager,
    sticky: &mut String,
) -> Option<GlobalSystemMediaTransportControlsSession> {
    let current = manager.GetCurrentSession().ok();
    let mut playing: Option<GlobalSystemMediaTransportControlsSession> = None;
    let mut known: Option<GlobalSystemMediaTransportControlsSession> = None;
    if let Ok(sessions) = manager.GetSessions() {
        if let Ok(size) = sessions.Size() {
            for index in 0..size {
                if let Ok(session) = sessions.GetAt(index) {
                    if !sticky.is_empty() && session_app_id(&session) == *sticky {
                        known = Some(session.clone());
                    }
                    if is_playing(&session) {
                        playing = Some(session);
                        break;
                    }
                }
            }
        }
    }

    if let Some(session) = known {
        if is_playing(&session) || playing.is_none() {
            *sticky = session_app_id(&session);
            return Some(session);
        }
    }

    let picked = playing.or(current)?;
    *sticky = session_app_id(&picked);
    Some(picked)
}

fn is_playing(session: &GlobalSystemMediaTransportControlsSession) -> bool {
    session
        .GetPlaybackInfo()
        .ok()
        .and_then(|info| info.PlaybackStatus().ok())
        .map(|status| status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
        .unwrap_or(false)
}

fn run_command(
    manager: &GlobalSystemMediaTransportControlsSessionManager,
    command: Command,
    sticky: &mut String,
) {
    let Some(session) = pick_session(manager, sticky) else {
        return;
    };
    match command {
        Command::Toggle => {
            let _ = session
                .TryTogglePlayPauseAsync()
                .and_then(|operation| operation.join());
        }
        Command::Next => {
            let _ = session
                .TrySkipNextAsync()
                .and_then(|operation| operation.join());
        }
        Command::Previous => {
            let _ = session
                .TrySkipPreviousAsync()
                .and_then(|operation| operation.join());
        }
        Command::Seek(seconds) => {
            let ticks = (seconds.max(0.0) * 10_000_000.0) as i64;
            let _ = session
                .TryChangePlaybackPositionAsync(ticks)
                .and_then(|operation| operation.join());
        }
    }
}

fn friendly_source(session: &GlobalSystemMediaTransportControlsSession) -> String {
    let raw = session
        .SourceAppUserModelId()
        .map(|value| value.to_string())
        .unwrap_or_default();
    let lower = raw.to_lowercase();

    if lower.contains("spotify") {
        return "Spotify".into();
    }
    if lower.contains("youtube music") || lower.contains("youtubemusic") {
        return "YouTube Music".into();
    }
    if lower.contains("applemusic") || lower.contains("apple music") {
        return "Apple Music".into();
    }
    if lower.contains("msedge") {
        return "Edge".into();
    }
    if lower.contains("chrome") {
        return "Chrome".into();
    }
    if lower.contains("firefox") {
        return "Firefox".into();
    }
    if lower.contains("brave") {
        return "Brave".into();
    }
    if lower.contains("zunemusic") || lower.contains("media player") {
        return "Media Player".into();
    }
    if lower.contains("tidal") {
        return "TIDAL".into();
    }
    if lower.contains("soundcloud") {
        return "SoundCloud".into();
    }

    let tail = raw.split('!').next().unwrap_or(&raw);
    let tail = tail.rsplit('\\').next().unwrap_or(tail);
    let tail = tail.trim_end_matches(".exe");
    if tail.is_empty() {
        "Media".into()
    } else {
        tail.to_string()
    }
}

fn thumbnail_data_url(
    properties: &windows::Media::Control::GlobalSystemMediaTransportControlsSessionMediaProperties,
) -> Option<String> {
    let reference = properties.Thumbnail().ok()?;
    let stream: IRandomAccessStreamWithContentType = reference.OpenReadAsync().ok()?.join().ok()?;
    let size = stream.Size().ok()? as u32;
    if size == 0 || size > 12_000_000 {
        return None;
    }

    let reader = DataReader::CreateDataReader(&stream).ok()?;
    let loaded = reader.LoadAsync(size).ok()?.join().ok()?;
    if loaded == 0 {
        return None;
    }
    let mut bytes = vec![0u8; loaded as usize];
    reader.ReadBytes(&mut bytes).ok()?;
    let _ = reader.Close();

    // A browser with no artwork often hands over its own favicon or its app
    // mark. A 16–48px icon is not a cover, and neither is a mark drawn on a
    // transparent field: album art is opaque. Report nothing in both cases so
    // the catalogue lookup can find the real sleeve.
    if let Ok(img) = image::load_from_memory(&bytes) {
        if img.width() < 64 || img.height() < 64 {
            return None;
        }
        if has_transparency(&img) {
            return None;
        }
    }

    let content_type = stream
        .ContentType()
        .map(|value| value.to_string())
        .unwrap_or_else(|_| "image/png".into());
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or("image/png")
        .trim()
        .to_lowercase();
    let mime = if mime.starts_with("image/") {
        mime
    } else {
        "image/png".to_string()
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{mime};base64,{encoded}"))
}

/// Fetches missing covers in the background and keeps them by "title|artist".
fn spawn_cover_worker(rx: mpsc::Receiver<String>, store: Arc<Mutex<HashMap<String, String>>>) {
    thread::spawn(move || {
        let Ok(client) = reqwest::Client::builder()
            .user_agent("Piko/0.1.0 (Windows notch; https://github.com/piko)")
            .timeout(Duration::from_secs(8))
            .build()
        else {
            return;
        };
        while let Ok(key) = rx.recv() {
            if store
                .lock()
                .map(|covers| covers.contains_key(&key))
                .unwrap_or(false)
            {
                continue;
            }
            let Some((title, artist)) = key.split_once('|') else {
                continue;
            };
            let cover = tauri::async_runtime::block_on(itunes_cover(&client, title, artist));
            if let Some(data) = cover {
                if let Ok(mut covers) = store.lock() {
                    if covers.len() > 60 {
                        covers.clear();
                    }
                    covers.insert(key, data);
                }
            }
        }
    });
}

/// Catalogue lookup: the iTunes Search API is keyless and returns square art.
async fn itunes_cover(client: &reqwest::Client, title: &str, artist: &str) -> Option<String> {
    let title = title.trim();
    let artist = artist.trim();
    let term = if artist.is_empty() {
        title.to_string()
    } else {
        format!("{title} {artist}")
    };
    if term.is_empty() {
        return None;
    }

    let response = client
        .get("https://itunes.apple.com/search")
        .query(&[
            ("term", term.as_str()),
            ("media", "music"),
            ("entity", "song"),
            ("limit", "6"),
        ])
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let body: serde_json::Value = response.json().await.ok()?;
    let results = body.get("results")?.as_array()?;

    // Never paste a random cover onto a track: the title or artist has to line
    // up with what is playing. A browser tab usually has no artist at all, so
    // a strong title match is enough on its own.
    let mut best: Option<(&serde_json::Value, i32)> = None;
    for item in results {
        let name = item
            .get("trackName")
            .and_then(|value| value.as_str())
            .unwrap_or_default();
        let by = item
            .get("artistName")
            .and_then(|value| value.as_str())
            .unwrap_or_default();
        // "Song (Official Video)" still matches "Song" — word overlap counts.
        let title_score = match_score(title, name) * 2;
        let artist_score = if artist.is_empty() {
            1
        } else {
            match_score(artist, by)
        };
        let score = title_score + artist_score;
        if best.map(|(_, value)| score > value).unwrap_or(true) {
            best = Some((item, score));
        }
    }

    let (item, score) = best?;
    if score < 4 {
        return None;
    }

    let art = item.get("artworkUrl100")?.as_str()?;
    let large = art.replace("100x100bb", "600x600bb");
    let bytes = client.get(&large).send().await.ok()?.bytes().await.ok()?;
    if bytes.len() < 2_000 {
        return None;
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:image/jpeg;base64,{encoded}"))
}

/// Lowercase letters and digits only, so "Iqro'" matches "Iqro".
fn loose(text: &str) -> String {
    text.chars()
        .filter(|ch| ch.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// How well a catalogue line matches what is playing.
/// 3 exact, 2 contained or every word present, 1 most words, 0 no confidence.
fn match_score(wanted: &str, candidate: &str) -> i32 {
    let want = loose(wanted);
    let have = loose(candidate);
    if want.is_empty() || have.is_empty() {
        return 0;
    }
    if have == want {
        return 3;
    }
    if have.contains(&want) || want.contains(&have) {
        return 2;
    }
    let words: Vec<String> = wanted
        .split_whitespace()
        .map(loose)
        .filter(|word| word.chars().count() > 2)
        .collect();
    if words.is_empty() {
        return 0;
    }
    let hits = words
        .iter()
        .filter(|word| have.contains(word.as_str()))
        .count();
    if hits == words.len() {
        2
    } else if hits * 2 >= words.len() {
        1
    } else {
        0
    }
}

fn is_browser_source(source: &str) -> bool {
    matches!(
        source,
        "Chrome" | "Edge" | "Firefox" | "Brave" | "Opera" | "Vivaldi" | "Safari" | "Arc"
    )
}

/// True when the picture has see-through corners: an app mark or a favicon
/// drawn on transparency, never an album sleeve.
fn has_transparency(img: &image::DynamicImage) -> bool {
    if !img.color().has_alpha() {
        return false;
    }
    let rgba = img.to_rgba8();
    let (width, height) = rgba.dimensions();
    if width == 0 || height == 0 {
        return true;
    }
    let edge = [
        (0, 0),
        (width - 1, 0),
        (0, height - 1),
        (width - 1, height - 1),
        (width / 2, 0),
        (0, height / 2),
        (width - 1, height / 2),
        (width / 2, height - 1),
    ];
    edge.iter()
        .filter(|(x, y)| rgba.get_pixel(*x, *y)[3] < 24)
        .count()
        >= 2
}

fn art_hash(art: &str) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in art.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogue_matching_survives_video_noise() {
        assert_eq!(match_score("Song (Official Video)", "Song"), 2);
        assert_eq!(match_score("Iqro'", "Iqro"), 3);
        assert!(match_score("Lofi Beats", "Something Else") < 2);
    }

    #[test]
    fn a_mark_on_transparency_is_not_album_art() {
        let mut mark = image::RgbaImage::from_pixel(128, 128, image::Rgba([200, 40, 40, 255]));
        for y in 0..8 {
            for x in [0..8, 120..128].into_iter().flatten() {
                mark.put_pixel(x, y, image::Rgba([200, 40, 40, 0]));
            }
        }
        assert!(has_transparency(&image::DynamicImage::ImageRgba8(mark)));

        let sleeve = image::RgbaImage::from_pixel(128, 128, image::Rgba([10, 10, 10, 255]));
        assert!(!has_transparency(&image::DynamicImage::ImageRgba8(sleeve)));
    }
}
