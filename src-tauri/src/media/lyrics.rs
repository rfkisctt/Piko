use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const LRCLIB_GET: &str = "https://lrclib.net/api/get";
const LRCLIB_SEARCH: &str = "https://lrclib.net/api/search";
/// LRCLIB asks clients to stay at or below one request per second. The lookup
/// used to fire every rung back-to-back, which is exactly what tripped
/// Cloudflare's rate limit on some tracks and not others.
const MIN_GAP: Duration = Duration::from_millis(1100);
/// One whole lookup (all rungs + a flat fallback) must fit in this budget. A
/// single slow rung should never leave the panel spinning on the ♪.
const LOOKUP_BUDGET: Duration = Duration::from_secs(14);

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub time: i64,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lyrics {
    pub found: bool,
    pub synced: Vec<LyricLine>,
    pub plain: Vec<String>,
    pub instrumental: bool,
    pub source: String,
    /// True when the catalogue was rate-limited or challenged (Cloudflare)
    /// rather than simply having no row for this track. The panel uses this to
    /// say "busy, retrying" instead of the final "no lyrics" message.
    #[serde(default)]
    pub blocked: bool,
}

impl Lyrics {
    fn missing() -> Self {
        Self {
            found: false,
            synced: Vec::new(),
            plain: Vec::new(),
            instrumental: false,
            source: "LRCLIB".into(),
            blocked: false,
        }
    }
}

pub struct LyricsService {
    client: reqwest::Client,
    cache: Mutex<HashMap<String, Lyrics>>,
    /// Hits survive a restart: a track fetched once keeps its words even when
    /// Cloudflare is having a bad day on the next launch.
    disk: Option<PathBuf>,
    /// Serialises every outbound catalogue request across tracks. Skipping
    /// songs quickly used to stack five lookups on top of each other.
    gate: Mutex<Instant>,
}

impl LyricsService {
    pub fn new(cache_path: Option<PathBuf>) -> Self {
        let client = reqwest::Client::builder()
            .user_agent("Piko/0.1.0 (Windows notch; https://github.com/piko)")
            .timeout(Duration::from_secs(6))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let cache = cache_path.as_deref().map(load_disk).unwrap_or_default();
        Self {
            client,
            cache: Mutex::new(cache),
            disk: cache_path,
            gate: Mutex::new(Instant::now() - MIN_GAP),
        }
    }

    pub async fn fetch(
        &self,
        title: String,
        artist: String,
        album: String,
        duration: f64,
    ) -> Lyrics {
        let (title, artist) = clean_identity(&title, &artist);
        // "Unknown artist" is what browsers and video sites report; searching
        // for it is a guaranteed miss, so treat it as no artist at all.
        let artist = if unknown_artist(&artist) {
            String::new()
        } else {
            artist
        };
        if title.trim().is_empty() {
            return Lyrics::missing();
        }
        // The duration is part of the key: a studio cut and the live version of
        // the same song share a title and artist but not a timeline, and one
        // must never be served for the other.
        let key = format!(
            "{}|{}|{}",
            title.to_lowercase(),
            artist.to_lowercase(),
            (duration.max(0.0) / 5.0).round() as i64
        );
        if let Ok(cache) = self.cache.lock() {
            if let Some(hit) = cache.get(&key) {
                return hit.clone();
            }
        }

        let started = Instant::now();
        let (mut result, mut blocked) = self
            .lookup(&title, &artist, &album, duration, started)
            .await;

        // The source app often appends an edition marker to the title —
        // "Iqro' (folk Version)", "Song [Remastered]". LRCLIB usually stores
        // that variant with plain lyrics only, while the bare title has the
        // timestamped chart for the same recording. Fall back to it when we
        // have nothing at all, or nothing that can scroll.
        let core = core_title(&title);
        if !core.is_empty()
            && core != title
            // An acoustic or live title must not be answered with the studio
            // words just because LRCLIB has no row for the edition.
            && version_kinds(&title).is_empty()
            && result.synced.is_empty()
            && started.elapsed() < LOOKUP_BUDGET
        {
            let (alt, alt_blocked) = self.lookup(&core, &artist, "", duration, started).await;
            blocked |= alt_blocked;
            if alt.found && (!alt.synced.is_empty() || !result.found) {
                result = alt;
            }
        }

        // LRCLIB is the only catalogue that carries timestamps, and it is a
        // small volunteer service: when its origin is unwell every /api route
        // answers 502 and the whole ladder ends with nothing. A flat-text
        // source is still lyrics, so one is asked before giving up — but only
        // while the lookup budget has not already run out.
        if !result.found && started.elapsed() < LOOKUP_BUDGET {
            if let Some(alt) = self.fallback(&title, &artist, duration, started).await {
                result = alt;
            }
        }

        if result.found && result.synced.is_empty() && !result.plain.is_empty() && duration > 10.0 {
            if let Some(with_synced) = flat(result.plain.clone(), &result.source, duration) {
                result.synced = with_synced.synced;
            }
        }

        // A row for a longer recording (live cut, extended mix, album version)
        // carries a timeline this track cannot reach: every word would land
        // early. Better to report nothing than to sing out of time.
        if result.found && duration > 30.0 {
            let last_ms = result.synced.last().map(|line| line.time).unwrap_or(0);
            if last_ms as f64 > (duration + 90.0) * 1000.0 {
                result = Lyrics::missing();
            }
        }

        result.blocked = blocked && !result.found;

        // Only keep hits: caching a miss would freeze "no lyrics" for a track
        // that LRCLIB adds (or that one flaky request failed to fetch). The
        // flat fallback is not persisted either — it must not shadow the
        // synced version of the same song once the catalogue is healthy again.
        if result.found && result.source == "LRCLIB" {
            let mut cache = self.cache.lock().unwrap_or_else(|p| p.into_inner());
            if cache.len() > 360 {
                cache.clear();
            }
            cache.insert(key, result.clone());
            drop(cache);
            self.persist();
        }
        result
    }

    /// The lookup ladder: exact hit with album, then without album, then
    /// without duration, then the search endpoint, then a title-only search.
    /// A hit that only carries plain lyrics is held onto, but every later rung
    /// is still tried: a scrolling version beats a flat one.
    async fn lookup(
        &self,
        title: &str,
        artist: &str,
        album: &str,
        duration: f64,
        started: Instant,
    ) -> (Lyrics, bool) {
        let mut best: Option<Lyrics> = None;
        let mut blocked = false;

        // If the exact lookup with album failed, retry without album — the
        // reported album from SMTC often differs from LRCLIB's album name
        // (e.g. Spotify reports single name, LRCLIB stores the EP name).
        let (hit, was_blocked) = self.exact(title, artist, album, duration, started).await;
        blocked |= was_blocked;
        if offer(&mut best, hit) {
            return (best.unwrap_or_else(Lyrics::missing), false);
        }

        if !album.trim().is_empty() && started.elapsed() < LOOKUP_BUDGET {
            let (hit, was_blocked) = self.exact(title, artist, "", duration, started).await;
            blocked |= was_blocked;
            if offer(&mut best, hit) {
                return (best.unwrap_or_else(Lyrics::missing), false);
            }
        }

        // Retry without duration — some sources report slightly wrong lengths
        // (off by a few seconds), which causes LRCLIB's /api/get to 404.
        if duration > 1.0 && started.elapsed() < LOOKUP_BUDGET {
            let (hit, was_blocked) = self.exact(title, artist, "", 0.0, started).await;
            blocked |= was_blocked;
            if offer(&mut best, hit) {
                return (best.unwrap_or_else(Lyrics::missing), false);
            }
        }

        if started.elapsed() < LOOKUP_BUDGET {
            let (hit, was_blocked) = self.search(title, artist, album, duration, started).await;
            blocked |= was_blocked;
            if offer(&mut best, hit) {
                return (best.unwrap_or_else(Lyrics::missing), false);
            }
        }

        let core = core_title(title);
        if !core.is_empty()
            && core != title
            && version_kinds(title).is_empty()
            && started.elapsed() < LOOKUP_BUDGET
        {
            let (hit, was_blocked) = self.search(&core, artist, album, duration, started).await;
            blocked |= was_blocked;
            if offer(&mut best, hit) {
                return (best.unwrap_or_else(Lyrics::missing), false);
            }
        }

        if artist.trim().is_empty() && started.elapsed() < LOOKUP_BUDGET {
            let (hit, was_blocked) = self.search(title, "", album, duration, started).await;
            blocked |= was_blocked;
            if offer(&mut best, hit) {
                return (best.unwrap_or_else(Lyrics::missing), false);
            }
        }

        (best.unwrap_or_else(Lyrics::missing), blocked)
    }

    async fn exact(
        &self,
        title: &str,
        artist: &str,
        album: &str,
        duration: f64,
        started: Instant,
    ) -> (Lyrics, bool) {
        let Ok(mut url) = reqwest::Url::parse(LRCLIB_GET) else {
            return (Lyrics::missing(), false);
        };
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("track_name", title);
            if !artist.trim().is_empty() {
                query.append_pair("artist_name", artist);
            }
            if !album.trim().is_empty() {
                query.append_pair("album_name", album);
            }
            if duration > 1.0 {
                query.append_pair("duration", &format!("{}", duration.round() as i64));
            }
        }

        let (value, blocked) = self.get_json(url, started).await;
        match value {
            // `/api/get` matches loosely: it will hand back a live take or
            // another artist's cover for the same title. Only a row whose own
            // name, artist and length agree is the song that is playing.
            Some(value) if record_matches(&value, title, artist, duration) => {
                (from_value(&value), blocked)
            }
            _ => (Lyrics::missing(), blocked),
        }
    }

    async fn search(
        &self,
        title: &str,
        artist: &str,
        album: &str,
        duration: f64,
        started: Instant,
    ) -> (Lyrics, bool) {
        let Ok(mut url) = reqwest::Url::parse(LRCLIB_SEARCH) else {
            return (Lyrics::missing(), false);
        };
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("track_name", title);
            if !artist.trim().is_empty() {
                query.append_pair("artist_name", artist);
            }
        }
        let (value, blocked) = self.get_json(url, started).await;
        let Some(value) = value else {
            return (Lyrics::missing(), blocked);
        };
        let values = value.as_array().cloned().unwrap_or_default();
        let target_title = normalize(title);
        let target_artist = normalize(artist);
        let target_album = normalize(album);
        let target_kinds = version_kinds(title);

        // A title-only or loose search happily returns other artists' songs
        // with the same name ("Open Arms" by Tracy Chapman while Journey
        // plays). Score every candidate and drop anything that is not the song.
        let best = values
            .iter()
            .filter_map(|value| {
                let candidate_title = value
                    .get("trackName")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let candidate_artist = value
                    .get("artistName")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let candidate_duration =
                    value.get("duration").and_then(Value::as_f64).unwrap_or(0.0);

                if !titles_match(&target_title, &normalize(candidate_title)) {
                    return None;
                }
                // A studio title and an acoustic/live/remix row are different
                // recordings with different words; the edition has to agree.
                if version_kinds(candidate_title) != target_kinds {
                    return None;
                }

                let synced = value
                    .get("syncedLyrics")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .map(str::is_empty)
                    .map(|empty| !empty)
                    .unwrap_or(false);

                let mut penalty = 0.0;
                if !synced {
                    penalty += 8.0;
                }

                if !target_artist.is_empty() {
                    let candidate = normalize(candidate_artist);
                    if candidate == target_artist {
                        penalty -= 6.0;
                    } else if artist_match(&candidate, &target_artist) {
                        penalty -= 2.0;
                    } else {
                        // Candidate artist does not match requested artist at all.
                        // Reject to avoid returning a completely different artist's song.
                        return None;
                    }
                }

                let duration_gap = if duration > 1.0 && candidate_duration > 0.0 {
                    let gap = (candidate_duration - duration).abs();
                    // Twenty seconds' drift is already a different cut: a live
                    // take, the album version and the single edit all sit
                    // further apart than that, and their timelines cannot be
                    // swapped without every line landing early or late.
                    if gap > 20.0 {
                        return None;
                    }
                    gap
                } else {
                    10.0
                };

                // Same title, same artist, same length: the album is what
                // separates the record from a deluxe reissue, a compilation
                // chapter or a soundtrack row that carries the same timeline.
                if !target_album.is_empty() {
                    let candidate_album = normalize(
                        value.get("albumName").and_then(Value::as_str).unwrap_or_default(),
                    );
                    if !candidate_album.is_empty() {
                        if candidate_album == target_album {
                            penalty -= 4.0;
                        } else if candidate_album.contains(&target_album)
                            || target_album.contains(&candidate_album)
                        {
                            penalty -= 1.0;
                        }
                    }
                }

                Some((duration_gap + penalty, value))
            })
            .min_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal))
            .map(|(_, value)| value);

        (
            best.map(from_value).unwrap_or_else(Lyrics::missing),
            blocked,
        )
    }

    /// Flat-text backups for the day LRCLIB answers 502 or challenges the
    /// client. They have no timestamps, so the returned lyrics are plain: the
    /// panel already knows how to render those, and a song with unsynced words
    /// beats a panel that says none exist.
    async fn fallback(
        &self,
        title: &str,
        artist: &str,
        duration: f64,
        started: Instant,
    ) -> Option<Lyrics> {
        if title.trim().is_empty() || artist.trim().is_empty() {
            return None;
        }
        if let Some(lyrics) = self.ovh(title, artist, duration).await {
            return Some(lyrics);
        }
        let core = core_title(title);
        if !core.is_empty() && core != title && version_kinds(title).is_empty() {
            if let Some(lyrics) = self.ovh(&core, artist, duration).await {
                return Some(lyrics);
            }
        }
        if started.elapsed() >= LOOKUP_BUDGET {
            return None;
        }
        if let Some(lyrics) = self.lyrist(title, artist, duration).await {
            return Some(lyrics);
        }
        if !core.is_empty() && core != title && version_kinds(title).is_empty() {
            if let Some(lyrics) = self.lyrist(&core, artist, duration).await {
                return Some(lyrics);
            }
        }
        None
    }

    async fn ovh(&self, title: &str, artist: &str, duration: f64) -> Option<Lyrics> {
        let mut url = reqwest::Url::parse("https://api.lyrics.ovh/v1").ok()?;
        url.path_segments_mut().ok()?.push(artist).push(title);
        let response = self.client.get(url).send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let value: Value = response.json().await.ok()?;
        let plain = plain_lines(
            value
                .get("lyrics")
                .and_then(Value::as_str)
                .unwrap_or_default(),
        );
        flat(plain, "lyrics.ovh", duration)
    }

    async fn lyrist(&self, title: &str, artist: &str, duration: f64) -> Option<Lyrics> {
        let mut url = reqwest::Url::parse("https://lyrist.vercel.app/api").ok()?;
        url.path_segments_mut().ok()?.push(title).push(artist);
        let response = self.client.get(url).send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let value: Value = response.json().await.ok()?;
        let plain = plain_lines(
            value
                .get("lyrics")
                .and_then(Value::as_str)
                .unwrap_or_default(),
        );
        flat(plain, "lyrist", duration)
    }

    /// Waits for this process's turn to talk to a public catalogue. LRCLIB
    /// asks for at most one request per second, and the old code fired the
    /// whole ladder at once — which is what made Cloudflare start answering
    /// 403 to a machine that had merely skipped a few songs.
    async fn pace(&self) {
        let wait = {
            let mut gate = self.gate.lock().unwrap_or_else(|p| p.into_inner());
            let wait = MIN_GAP.checked_sub(gate.elapsed()).unwrap_or_default();
            *gate = Instant::now() + wait;
            wait
        };
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
    }

    /// One paced GET with a small retry ladder. Cloudflare answers a
    /// rate-limited client with 403/429 and a challenged one with an HTML page
    /// under 200, so both are treated as "blocked, try again later" instead of
    /// "this song has no lyrics".
    async fn get_json(&self, url: reqwest::Url, started: Instant) -> (Option<Value>, bool) {
        let mut delay = Duration::from_millis(700);
        let mut blocked = false;
        for attempt in 0..2 {
            if started.elapsed() >= LOOKUP_BUDGET {
                return (None, blocked);
            }
            self.pace().await;

            let response = match self.client.get(url.clone()).send().await {
                Ok(response) => response,
                // A transport hiccup is worth one more try; after that the
                // lookup ladder (and the flat fallback) takes over.
                Err(_) => {
                    if attempt == 1 {
                        return (None, blocked);
                    }
                    tokio::time::sleep(delay).await;
                    delay *= 2;
                    continue;
                }
            };

            let status = response.status();
            if status.is_success() {
                let body = response.text().await.unwrap_or_default();
                // A challenge page is HTML, not JSON: parsing fails and the
                // empty body is reported as blocked rather than as a miss.
                return match serde_json::from_str::<Value>(&body) {
                    Ok(value) => (Some(value), false),
                    Err(_) => (None, true),
                };
            }

            let code = status.as_u16();
            let throttled = matches!(code, 403 | 429 | 502 | 503 | 520 | 521 | 522 | 523 | 524);
            blocked |= throttled;
            // 404 is LRCLIB's ordinary "no such track": not an error.
            if !throttled || attempt == 1 {
                return (None, blocked);
            }
            tokio::time::sleep(delay).await;
            delay *= 2;
        }
        (None, blocked)
    }

    /// Writes the in-memory hits to the cache file, best effort. Losing the
    /// cache costs a network round-trip, so a failure is not worth reporting.
    fn persist(&self) {
        let Some(path) = &self.disk else {
            return;
        };
        let snapshot = {
            let cache = self.cache.lock().unwrap_or_else(|p| p.into_inner());
            cache.clone()
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(text) = serde_json::to_string(&snapshot) {
            let _ = std::fs::write(path, text);
        }
    }
}

fn flat(plain: Vec<String>, source: &str, duration: f64) -> Option<Lyrics> {
    if plain.is_empty() {
        return None;
    }
    let mut synced = Vec::new();
    let valid_lines: Vec<&String> = plain.iter().filter(|l| !l.trim().is_empty()).collect();
    let total_s = if duration > 10.0 { duration } else { 180.0 };
    if !valid_lines.is_empty() {
        let total_ms = (total_s * 1000.0) as i64;
        let intro_ms = (total_ms / 10).min(15_000).max(3_000);
        let usable_ms = (total_ms - intro_ms - 5_000).max(5_000);
        let step_ms = (usable_ms / valid_lines.len() as i64).max(2_500);
        for (i, line) in valid_lines.iter().enumerate() {
            synced.push(LyricLine {
                time: intro_ms + (i as i64) * step_ms,
                text: (*line).clone(),
            });
        }
    }
    Some(Lyrics {
        found: true,
        synced,
        plain,
        instrumental: false,
        source: source.into(),
        blocked: false,
    })
}

fn load_disk(path: &Path) -> HashMap<String, Lyrics> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return HashMap::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn from_value(value: &Value) -> Lyrics {
    let synced_raw = value
        .get("syncedLyrics")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let plain_raw = value
        .get("plainLyrics")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let instrumental = value
        .get("instrumental")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let synced = parse_lrc(synced_raw);
    let plain = plain_lines(plain_raw);

    Lyrics {
        found: !synced.is_empty() || !plain.is_empty() || instrumental,
        synced,
        plain,
        instrumental,
        source: "LRCLIB".into(),
        blocked: false,
    }
}

fn clean_identity(title: &str, artist: &str) -> (String, String) {
    let mut title = title.trim().to_string();
    let mut artist = artist.trim().to_string();

    if artist.is_empty() {
        if let Some((left, right)) = title.split_once(" - ") {
            artist = left.trim().to_string();
            title = right.trim().to_string();
        }
    }

    // Remove the usual video-service decorations, but keep feat. credits.
    let suffixes = [
        " (official video)",
        " [official video]",
        " (official music video)",
        " [official music video]",
        " (official audio)",
        " [official audio]",
        " (lyric video)",
        " [lyric video]",
        " (lyrics)",
        " [lyrics]",
        " (audio)",
        " [audio]",
        " (visualizer)",
        " [visualizer]",
        " (music video)",
        " [music video]",
        " | official video",
    ];
    let mut changed = true;
    while changed {
        changed = false;
        let lower = title.to_lowercase();
        for suffix in suffixes {
            if lower.ends_with(suffix) {
                title.truncate(title.len() - suffix.len());
                title = title.trim().to_string();
                changed = true;
                break;
            }
        }
    }

    // Strip a trailing " - Topic" auto-generated artist suffix.
    if lower_ends_with(&artist, " - topic") {
        artist = artist[..artist.len() - 8].trim().to_string();
    }

    (title, artist)
}

/// Keeps a candidate that only has plain lyrics while the ladder keeps
/// looking. Returns true when the candidate can scroll, so the caller stops.
fn offer(best: &mut Option<Lyrics>, candidate: Lyrics) -> bool {
    if !candidate.found {
        return false;
    }
    if !candidate.synced.is_empty() {
        *best = Some(candidate);
        return true;
    }
    if best.is_none() {
        *best = Some(candidate);
    }
    false
}

/// "Iqro' (folk Version)" → "Iqro'", "Paper Sky [Remastered]" → "Paper Sky".
/// Only used as a fallback query: LRCLIB stores the bare name for tracks whose
/// source app adds an edition marker to the title.
fn core_title(title: &str) -> String {
    let mut out = String::with_capacity(title.len());
    let mut depth = 0usize;
    for ch in title.chars() {
        match ch {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => depth = depth.saturating_sub(1),
            _ if depth > 0 => {}
            _ => out.push(ch),
        }
    }
    let collapsed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed
        .trim_matches(|c: char| c.is_whitespace() || matches!(c, '-' | '/' | '|' | ',' | '–'))
        .trim()
        .to_string()
}

fn lower_ends_with(value: &str, suffix: &str) -> bool {
    value.to_lowercase().ends_with(&suffix.to_lowercase())
}

/// Lowercase, drop bracketed decorations and punctuation, collapse spaces.
fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut depth = 0usize;
    for ch in text.chars() {
        match ch {
            '(' | '[' | '{' => {
                depth += 1;
                continue;
            }
            ')' | ']' | '}' => {
                depth = depth.saturating_sub(1);
                continue;
            }
            _ => {}
        }
        if depth > 0 {
            continue;
        }
        if ch.is_alphanumeric() {
            out.extend(ch.to_lowercase());
        } else if ch.is_whitespace() || ch == '-' || ch == '_' {
            out.push(' ');
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Words that may follow a title on a catalogue row for the *same* recording:
/// "Song - Live at Wembley", "Song Remastered 2011", "Song Radio Edit".
/// Without them, "Kiss" would happily match "Kiss Me" and the panel would sing
/// a completely different song.
const EDITION_TAILS: &[&str] = &[
    "live", "remaster", "remastered", "version", "edit", "remix", "mix", "acoustic",
    "instrumental", "demo", "extended", "radio", "single", "original", "deluxe", "bonus",
    "feat", "ft", "with", "from", "soundtrack", "theme", "sped", "slowed", "nightcore",
    "karaoke", "cover", "mono", "stereo", "reprise", "part", "pt", "vol", "volume",
    "anniversary", "edition", "album", "ost", "score", "session", "sessions", "take",
    "unplugged", "orchestral", "piano", "medley", "rework", "vip",
];

/// Same song, allowing for edition markers on an unbracketed title. Bracketed
/// decorations are already dropped by `normalize`, so this only has to handle
/// tails such as "Open Arms - Live at Wembley".
fn titles_match(a: &str, b: &str) -> bool {
    if a.is_empty() || b.is_empty() {
        return false;
    }
    if a == b {
        return true;
    }
    let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    // The short title must be the whole opening words of the long one: "song"
    // never matches "songbird", and "kiss" never matches "kiss me".
    let Some(tail) = long.strip_prefix(short).and_then(|rest| rest.strip_prefix(' ')) else {
        return false;
    };
    let first = tail.split(' ').next().unwrap_or_default();
    EDITION_TAILS.contains(&first) || first.chars().all(|c| c.is_ascii_digit())
}

/// Recording kinds that make two rows carrying the same title different
/// songs: an acoustic take, a live cut and a remix share a title and an
/// artist, but their words are not the studio cut's words.
const VERSION_KINDS: &[&str] = &[
    "acoustic",
    "live",
    "remix",
    "instrumental",
    "karaoke",
    "demo",
    "cover",
    "orchestral",
    "piano",
    "unplugged",
    "sped",
    "slowed",
    "nightcore",
    "extended",
    "radio",
    "session",
    "rework",
    "vip",
    "reprise",
    "medley",
    "mono",
    "stereo",
];

/// Everything a title puts in brackets, plus its ` - ` tail. Only those parts
/// name an edition; "Live and Let Die" is a title, not a live recording.
fn version_text(title: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut depth = 0usize;
    let mut current = String::new();
    for ch in title.chars() {
        match ch {
            '(' | '[' | '{' => {
                depth += 1;
                current.clear();
            }
            ')' | ']' | '}' => {
                if depth > 0 {
                    depth -= 1;
                    parts.push(std::mem::take(&mut current));
                }
            }
            _ if depth > 0 => current.push(ch),
            _ => {}
        }
    }
    if let Some((_, tail)) = title.split_once(" - ") {
        parts.push(tail.to_string());
    }
    parts.join(" ")
}

/// Which recording a title names, as a sorted list of kinds. Two rows may only
/// stand in for each other when these are equal: a plain request must not be
/// answered with the acoustic take, and an acoustic request must not be handed
/// the studio words.
fn version_kinds(title: &str) -> Vec<&'static str> {
    let text = normalize(&version_text(title));
    let words: Vec<&str> = text.split_whitespace().collect();
    let mut kinds: Vec<&'static str> = VERSION_KINDS
        .iter()
        .copied()
        .filter(|kind| {
            words.iter().any(|word| {
                word == kind
                    || *word == format!("{kind}ed")
                    || *word == format!("{kind}s")
            })
        })
        .collect();
    kinds.sort_unstable();
    kinds.dedup();
    kinds
}

/// A catalogue row is the recording that was asked for only when its title,
/// artist and length all agree. `/api/get` happily answers with a different
/// edition of a same-named song, so every field is checked before its words
/// are trusted.
fn record_matches(value: &Value, title: &str, artist: &str, duration: f64) -> bool {
    let record_title = value
        .get("trackName")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let record_artist = value
        .get("artistName")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if record_title.trim().is_empty() {
        return false;
    }
    if version_kinds(record_title) != version_kinds(title) {
        return false;
    }
    if !titles_match(&normalize(title), &normalize(record_title)) {
        return false;
    }
    if !artist.trim().is_empty() {
        let wanted = normalize(artist);
        let candidate = normalize(record_artist);
        if candidate != wanted && !artist_match(&candidate, &wanted) {
            return false;
        }
    }
    let record_duration = value.get("duration").and_then(Value::as_f64).unwrap_or(0.0);
    if duration > 5.0
        && record_duration > 1.0
        && (record_duration - duration).abs() > 12.0
    {
        return false;
    }
    true
}

/// Same artist, allowing a credit list: "the weeknd" matches "the weeknd feat
/// dua lipa", but "jay" never matches "jay z".
fn artist_match(a: &str, b: &str) -> bool {
    if a.is_empty() || b.is_empty() {
        return false;
    }
    if a == b {
        return true;
    }
    let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    let Some(tail) = long.strip_prefix(short).and_then(|rest| rest.strip_prefix(' ')) else {
        return false;
    };
    let first = tail.split(' ').next().unwrap_or_default();
    matches!(
        first,
        "feat" | "ft" | "featuring" | "with" | "and" | "x" | "vs" | "&"
    )
}

fn unknown_artist(artist: &str) -> bool {
    let lower = artist.trim().to_lowercase();
    matches!(
        lower.as_str(),
        "" | "unknown" | "unknown artist" | "various artists" | "artist"
    )
}

/// Flat lyrics arrive as one block of text with blank lines between stanzas:
/// trim each line, drop the empties, and keep the panel from carrying a whole
/// novel.
fn plain_lines(raw: &str) -> Vec<String> {
    let mut lines: Vec<String> = raw
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_string)
        .collect();
    if lines.len() > 400 {
        lines.truncate(400);
    }
    lines
}

fn parse_lrc(raw: &str) -> Vec<LyricLine> {
    if raw.trim().is_empty() {
        return Vec::new();
    }
    let mut offset_ms = 0i64;
    for line in raw.lines() {
        let lower = line.trim().to_lowercase();
        if let Some(value) = lower.strip_prefix("[offset:") {
            if let Some(number) = value.strip_suffix(']') {
                if let Ok(parsed) = number.trim().parse::<i64>() {
                    offset_ms = parsed;
                }
            }
        }
    }

    let mut lines: Vec<LyricLine> = Vec::new();
    for raw_line in raw.lines() {
        let mut rest = raw_line.trim_start();
        let mut stamps: Vec<i64> = Vec::new();

        loop {
            if !rest.starts_with('[') {
                break;
            }
            let Some(end) = rest.find(']') else { break };
            let stamp = &rest[1..end];
            if let Some(ms) = parse_stamp(stamp) {
                stamps.push(ms);
            }
            rest = rest[end + 1..].trim_start();
        }

        // Strip enhanced (word-level) timestamps from the display text.
        let text = strip_word_stamps(rest).trim().to_string();
        if text.is_empty() {
            continue;
        }
        for stamp in stamps {
            lines.push(LyricLine {
                time: (stamp + offset_ms).max(0),
                text: text.clone(),
            });
        }
    }
    lines.sort_by_key(|line| line.time);
    lines.dedup_by(|a, b| a.time == b.time && a.text == b.text);
    lines
}

fn parse_stamp(stamp: &str) -> Option<i64> {
    let stamp = stamp.trim();
    let (minutes, rest) = stamp.split_once(':')?;
    let minutes: i64 = minutes.trim().parse().ok()?;
    let (seconds, fraction) = if let Some((s, f)) = rest.split_once('.') {
        (s, Some(f))
    } else if let Some((s, f)) = rest.split_once(':') {
        (s, Some(f))
    } else {
        (rest, None)
    };
    let seconds: i64 = seconds.trim().parse().ok()?;
    let fraction_ms = match fraction {
        Some(f) => {
            let digits: String = f.chars().filter(char::is_ascii_digit).collect();
            if digits.is_empty() {
                0
            } else if digits.len() == 1 {
                digits.parse::<i64>().ok()? * 100
            } else if digits.len() == 2 {
                digits.parse::<i64>().ok()? * 10
            } else {
                digits[..3].parse::<i64>().ok()?
            }
        }
        None => 0,
    };
    Some((minutes * 60 + seconds) * 1000 + fraction_ms)
}

fn strip_word_stamps(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

#[derive(Deserialize)]
#[allow(dead_code)]
struct LrclibResponse {
    #[serde(rename = "syncedLyrics")]
    synced: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_timestamps_and_offset() {
        let lyrics = parse_lrc("[offset:250]\n[00:12.50]first line\n[00:20.000][00:25.00]again");
        assert_eq!(lyrics.len(), 3);
        assert_eq!(lyrics[0].time, 12_750);
        assert_eq!(lyrics[1].time, 20_250);
        assert_eq!(lyrics[1].text, "again");
        assert_eq!(lyrics[2].time, 25_250);
    }

    #[test]
    fn matches_decorated_titles() {
        assert!(titles_match(
            &normalize("Open Arms (feat. Travis Scott)"),
            &normalize("Open Arms")
        ));
        // A parenthetical variant of the same song still counts; the duration
        // window is what throws out live/remix recordings.
        assert!(titles_match(
            &normalize("Open Arms"),
            &normalize("Open Arms (Live at Wembley)")
        ));
        assert!(!titles_match(&normalize("Open Arms"), &normalize("Kiss")));
    }

    #[test]
    fn rejects_a_different_song_that_starts_with_the_title() {
        // The old containment rule accepted these: 4/7 and 4/12 of the string
        // is not the same song, it is just the title being a prefix.
        assert!(!titles_match(&normalize("Kiss"), &normalize("Kiss Me")));
        assert!(!titles_match(&normalize("Song"), &normalize("Songbird")));
        assert!(!titles_match(&normalize("Halo"), &normalize("Halo Halo")));
    }

    #[test]
    fn keeps_unbracketed_edition_markers() {
        assert!(titles_match(
            &normalize("Open Arms"),
            &normalize("Open Arms - Live at Wembley")
        ));
        assert!(titles_match(&normalize("Paper Sky"), &normalize("Paper Sky 2011 Remaster")));
    }

    #[test]
    fn tells_editions_apart() {
        assert!(version_kinds("Like a Tattoo").is_empty());
        assert_eq!(version_kinds("Like a Tattoo (Acoustic)"), vec!["acoustic"]);
        assert_eq!(
            version_kinds("Like a Tattoo - Live at Wembley"),
            vec!["live"]
        );
        assert_eq!(version_kinds("Like a Tattoo [Sped Up]"), vec!["sped"]);
        // A kind word in the title itself is not an edition marker.
        assert!(version_kinds("Live and Let Die").is_empty());
        assert!(version_kinds("Cover Me").is_empty());
        // Remasters are the same recording, so they still match plainly.
        assert!(version_kinds("Paper Sky (2011 Remaster)").is_empty());
    }

    #[test]
    fn a_record_must_be_the_same_song_and_edition() {
        let record = |title: &str, artist: &str, duration: f64| {
            serde_json::json!({
                "trackName": title,
                "artistName": artist,
                "duration": duration,
                "syncedLyrics": "[00:01.00]line"
            })
        };
        assert!(record_matches(
            &record("Like a Tattoo", "Sade", 213.0),
            "Like a Tattoo",
            "Sade",
            212.0
        ));
        // The acoustic take is a different recording, not a stand-in.
        assert!(!record_matches(
            &record("Like a Tattoo (Acoustic)", "Sade", 213.0),
            "Like a Tattoo",
            "Sade",
            212.0
        ));
        // And another artist's cover of the same title is not the song either.
        assert!(!record_matches(
            &record("Like a Tattoo", "Some Cover Band", 213.0),
            "Like a Tattoo",
            "Sade",
            212.0
        ));
        // A different length is a different cut (live, extended, remix).
        assert!(!record_matches(
            &record("Like a Tattoo", "Sade", 420.0),
            "Like a Tattoo",
            "Sade",
            212.0
        ));
    }

    #[test]
    fn artist_match_allows_credits_only() {
        assert!(artist_match("the weeknd feat dua lipa", "the weeknd"));
        assert!(artist_match("the weeknd", "the weeknd feat dua lipa"));
        assert!(!artist_match("jay z", "jay"));
        assert!(artist_match("calvin harris", "calvin harris"));
    }

    #[test]
    fn a_scrolling_hit_beats_a_flat_one() {
        let plain = Lyrics {
            found: true,
            synced: Vec::new(),
            plain: vec!["line".into()],
            instrumental: false,
            source: "LRCLIB".into(),
            blocked: false,
        };
        let synced = Lyrics {
            found: true,
            synced: vec![LyricLine {
                time: 0,
                text: "line".into(),
            }],
            plain: Vec::new(),
            instrumental: false,
            source: "LRCLIB".into(),
            blocked: false,
        };

        let mut best = None;
        assert!(!offer(&mut best, plain));
        assert_eq!(best.as_ref().map(|l| l.plain.len()), Some(1));
        assert!(offer(&mut best, synced));
        assert_eq!(best.map(|l| l.synced.len()), Some(1));
    }

    #[test]
    fn strips_edition_markers() {
        assert_eq!(core_title("Iqro' (folk Version)"), "Iqro'");
        assert_eq!(core_title("Paper Sky [Remastered 2011]"), "Paper Sky");
        assert_eq!(core_title("Open Arms (feat. Travis Scott)"), "Open Arms");
        assert_eq!(core_title("Lovely"), "Lovely");
        assert_eq!(core_title("Song [Live]"), "Song");
    }

    #[test]
    fn splits_flat_lyrics_into_lines() {
        assert_eq!(
            plain_lines("first\n\n  second  \r\n"),
            vec!["first".to_string(), "second".to_string()]
        );
    }

    #[test]
    fn cleans_video_suffixes() {
        let (title, artist) = clean_identity("Paper Sky (Official Video)", "Lumen Coast");
        assert_eq!(title, "Paper Sky");
        assert_eq!(artist, "Lumen Coast");
    }

    #[test]
    #[ignore = "network smoke test; run with --ignored when checking LRCLIB"]
    fn live_lookup_smoke() {
        let service = LyricsService::new(None);
        for (title, artist) in [("Open Arms", "Journey"), ("Blinding Lights", "The Weeknd")] {
            let started = std::time::Instant::now();
            let lyrics = tauri::async_runtime::block_on(service.fetch(
                title.into(),
                artist.into(),
                "".into(),
                0.0,
            ));
            println!(
                "{title}: found={} synced={} plain={} blocked={} source={} in {:.1}s",
                lyrics.found,
                lyrics.synced.len(),
                lyrics.plain.len(),
                lyrics.blocked,
                lyrics.source,
                started.elapsed().as_secs_f32(),
            );
            assert!(lyrics.found || lyrics.blocked);
        }
    }
}
