// Live web tools for Piko AI.
//
// Every provider gets the same tools, because none of this depends on the
// model API: Piko fetches the live data itself and hands the result to the
// model as context. No API keys, no provider-side function calling.
//
//   fetch_page  — read a URL as text
//   weather     — current conditions + a short forecast (Open-Meteo)
//   finance     — stocks, crypto and currency rates
//   news        — Google News RSS headlines

use serde_json::Value;
use std::time::Duration;

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                  (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(UA)
        .build()
        .map_err(|error| format!("Could not start the web client: {error}"))
}

fn collapse(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Remove a whole `<script>…</script>` / `<style>…</style>` block. The ASCII
/// lower-case copy keeps byte offsets identical, so slicing the original is
/// always valid even when the page contains non-ASCII text.
fn remove_block(html: &str, tag: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut out = String::with_capacity(html.len());
    let mut cursor = 0usize;
    while let Some(relative) = lower[cursor..].find(&open) {
        let start = cursor + relative;
        out.push_str(&html[cursor..start]);
        match lower[start..].find(&close) {
            Some(end) => cursor = start + end + close.len(),
            None => return out,
        }
    }
    out.push_str(&html[cursor..]);
    out
}

fn html_to_text(html: &str) -> String {
    let without_scripts = remove_block(&remove_block(html, "script"), "style");
    let text = crate::decode_entities(&crate::strip_tags(&without_scripts));
    collapse(&text)
}

fn truncate_chars(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let mut out: String = text.chars().take(limit).collect();
    out.push_str(" …[truncated]");
    out
}

fn html_title(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let Some(start) = lower.find("<title") else {
        return String::new();
    };
    let Some(gt) = lower[start..].find('>') else {
        return String::new();
    };
    let body = start + gt + 1;
    let Some(end) = lower[body..].find("</title>") else {
        return String::new();
    };
    collapse(&crate::decode_entities(crate::strip_tags(&html[body..body + end]).trim()))
}

fn looks_html(content_type: &str, body: &str) -> bool {
    content_type.contains("text/html")
        || content_type.contains("application/xhtml")
        || body.trim_start().starts_with("<!doctype")
        || body.trim_start().starts_with("<html")
}

/// A typed address is taken at face value: "google.com" and
/// "rfkisctt.my.id/blog" are filled in with https instead of being rejected,
/// because nobody wants to type a scheme to read a page.
pub fn normalize_target(input: &str) -> Result<String, String> {
    let raw = input
        .trim()
        .trim_start_matches(|ch: char| matches!(ch, '<' | '"' | '\''))
        .trim_end_matches(|ch: char| matches!(ch, '>' | '"' | '\'' | '.' | ',' | ')'))
        .trim();
    if raw.is_empty() {
        return Err("Type a web address, for example google.com.".into());
    }
    let lower = raw.to_ascii_lowercase();
    for scheme in ["https://", "http://"] {
        if let Some(rest) = lower.strip_prefix(scheme) {
            if rest.trim().is_empty() {
                return Err(format!("\"{raw}\" has no site name after the scheme."));
            }
            return Ok(format!("{}{}", &raw[..scheme.len()], &raw[scheme.len()..]));
        }
    }
    if raw.contains(char::is_whitespace) {
        return Err(format!(
            "\"{raw}\" is not a web address. Use one address, like example.com."
        ));
    }
    let host = raw.split('/').next().unwrap_or("").split(':').next().unwrap_or("");
    let looks_like_host = host == "localhost" || (host.contains('.') && !host.starts_with('.'));
    if !looks_like_host {
        return Err(format!(
            "\"{raw}\" is not a web address. Try example.com or google.com/news."
        ));
    }
    Ok(format!("https://{raw}"))
}

/// Read any page and return readable text. JSON and plain text come back as-is.
pub async fn fetch_page(url: &str) -> Result<String, String> {
    let target = normalize_target(url)?;
    let target = target.as_str();
    let response = client()?
        .get(target)
        .send()
        .await
        .map_err(|error| format!("Could not open {target}: {error}"))?;
    let status = response.status();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_lowercase();
    let body = response
        .text()
        .await
        .map_err(|error| format!("The page could not be read: {error}"))?;
    if !status.is_success() {
        return Err(format!("{target} answered HTTP {status}."));
    }
    if looks_html(&content_type, &body) {
        let title = html_title(&body);
        let text = html_to_text(&body);
        let head = if title.is_empty() {
            format!("Source: {target}\n\n")
        } else {
            format!("Source: {target}\nTitle: {title}\n\n")
        };
        Ok(format!("{head}{}", truncate_chars(&text, 15_000)))
    } else {
        Ok(format!(
            "Source: {target}\n\n{}",
            truncate_chars(&body, 15_000)
        ))
    }
}

/* ---------- weather ---------- */

fn weather_text(code: i64) -> &'static str {
    match code {
        0 => "clear sky",
        1 => "mainly clear",
        2 => "partly cloudy",
        3 => "overcast",
        45 | 48 => "fog",
        51 | 53 | 55 => "drizzle",
        56 | 57 => "freezing drizzle",
        61 | 63 | 65 => "rain",
        66 | 67 => "freezing rain",
        71 | 73 | 75 => "snow",
        77 => "snow grains",
        80 | 81 | 82 => "rain showers",
        85 | 86 => "snow showers",
        95 => "thunderstorm",
        96 | 99 => "thunderstorm with hail",
        _ => "unknown conditions",
    }
}

async fn ip_lookup(http: &reqwest::Client, url: &str) -> Option<Value> {
    let response = http.get(url).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    response.json::<Value>().await.ok()
}

fn ip_coords(value: &Value) -> Option<(f64, f64)> {
    Some((value["latitude"].as_f64()?, value["longitude"].as_f64()?))
}

/// Where this device is, worked out from its own network address: no location
/// permission, no Windows location service, nothing to turn on. Three providers
/// are tried in turn because one of them can rate-limit or misread a region.
async fn place_from_ip(http: &reqwest::Client) -> Option<(f64, f64, String, String)> {
    if let Some(value) = ip_lookup(http, "https://ipwho.is/").await {
        if value["success"].as_bool() != Some(false) {
            if let Some((lat, lon)) = ip_coords(&value) {
                let city = value["city"].as_str().unwrap_or("").trim();
                if !city.is_empty() {
                    return Some((
                        lat,
                        lon,
                        city.to_string(),
                        value["country"].as_str().unwrap_or("").to_string(),
                    ));
                }
            }
        }
    }
    if let Some(value) = ip_lookup(http, "https://ipapi.co/json/").await {
        if let Some((lat, lon)) = ip_coords(&value) {
            let city = value["city"].as_str().unwrap_or("").trim();
            if !city.is_empty() {
                return Some((
                    lat,
                    lon,
                    city.to_string(),
                    value["country_name"].as_str().unwrap_or("").to_string(),
                ));
            }
        }
    }
    if let Some(value) = ip_lookup(http, "https://freeipapi.com/api/json").await {
        if let Some((lat, lon)) = ip_coords(&value) {
            let city = value["cityName"].as_str().unwrap_or("").trim();
            if !city.is_empty() {
                return Some((
                    lat,
                    lon,
                    city.to_string(),
                    value["countryName"].as_str().unwrap_or("").to_string(),
                ));
            }
        }
    }
    None
}

async fn geocode(
    http: &reqwest::Client,
    name: &str,
) -> Option<(f64, f64, String, String)> {
    if name.trim().is_empty() {
        return place_from_ip(http).await;
    }
    let value: Value = http
        .get("https://geocoding-api.open-meteo.com/v1/search")
        .query(&[
            ("name", name.trim()),
            ("count", "1"),
            ("language", "en"),
            ("format", "json"),
        ])
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    let first = value["results"].as_array()?.first()?;
    Some((
        first["latitude"].as_f64()?,
        first["longitude"].as_f64()?,
        first["name"].as_str()?.to_string(),
        first["country"].as_str().unwrap_or("").to_string(),
    ))
}

pub async fn weather(location: &str) -> Result<String, String> {
    let http = client()?;
    let from_network = location.trim().is_empty();
    let (lat, lon, name, country) = geocode(&http, location)
        .await
        .ok_or_else(|| {
            if location.trim().is_empty() {
                "Could not work out your location. Name a city: \"weather in Jakarta\".".to_string()
            } else {
                format!("I could not find the place \"{location}\".")
            }
        })?;

    let value: Value = http
        .get("https://api.open-meteo.com/v1/forecast")
        .query(&[
            ("latitude", lat.to_string()),
            ("longitude", lon.to_string()),
            (
                "current",
                "temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m".to_string(),
            ),
            (
                "daily",
                "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max".to_string(),
            ),
            ("timezone", "auto".to_string()),
            ("forecast_days", "4".to_string()),
        ])
        .send()
        .await
        .map_err(|error| format!("The weather service did not answer: {error}"))?
        .json()
        .await
        .map_err(|error| format!("The weather service returned unreadable data: {error}"))?;

    let current = &value["current"];
    let temp = current["temperature_2m"].as_f64().unwrap_or(f64::NAN);
    let feels = current["apparent_temperature"].as_f64().unwrap_or(f64::NAN);
    let humidity = current["relative_humidity_2m"].as_i64().unwrap_or(0);
    let wind = current["wind_speed_10m"].as_f64().unwrap_or(f64::NAN);
    let precip = current["precipitation"].as_f64().unwrap_or(0.0);
    let code = current["weather_code"].as_i64().unwrap_or(-1);

    let mut out = format!(
        "Live weather — {name}{}:\nNow: {:.1}°C (feels {:.1}°C), {}, humidity {}%, wind {:.1} km/h, precipitation {:.1} mm",
        if country.is_empty() {
            String::new()
        } else {
            format!(", {country}")
        },
        temp,
        feels,
        weather_text(code),
        humidity,
        wind,
        precip,
    );

    let daily = &value["daily"];
    if let (Some(days), Some(highs), Some(lows), Some(codes), Some(rains)) = (
        daily["time"].as_array(),
        daily["temperature_2m_max"].as_array(),
        daily["temperature_2m_min"].as_array(),
        daily["weather_code"].as_array(),
        daily["precipitation_probability_max"].as_array(),
    ) {
        out.push_str("\nForecast:");
        for index in 0..days.len().min(4) {
            let day = days[index].as_str().unwrap_or("?");
            let code = codes.get(index).and_then(Value::as_i64).unwrap_or(-1);
            let rain = rains.get(index).and_then(Value::as_i64).unwrap_or(0);
            out.push_str(&format!(
                "\n{}: {}–{}°C, {}, {}% rain",
                day,
                lows.get(index).and_then(Value::as_f64).unwrap_or(f64::NAN),
                highs.get(index).and_then(Value::as_f64).unwrap_or(f64::NAN),
                weather_text(code),
                rain,
            ));
        }
    }
    if from_network {
        out.push_str("\nPlace: worked out from this device's network address (no location service needed)");
    }
    out.push_str("\nSource: Open-Meteo");
    Ok(out)
}

/* ---------- finance ---------- */

const COINS: &[(&str, &str)] = &[
    ("bitcoin", "bitcoin"),
    ("btc", "bitcoin"),
    ("ethereum", "ethereum"),
    ("eth", "ethereum"),
    ("solana", "solana"),
    ("sol", "solana"),
    ("bnb", "binancecoin"),
    ("binance", "binancecoin"),
    ("xrp", "ripple"),
    ("ripple", "ripple"),
    ("cardano", "cardano"),
    ("ada", "cardano"),
    ("dogecoin", "dogecoin"),
    ("doge", "dogecoin"),
    ("toncoin", "the-open-network"),
    ("ton", "the-open-network"),
    ("tron", "tron"),
    ("trx", "tron"),
    ("pi network", "pi-network"),
    ("pi", "pi-network"),
];

const CURRENCIES: &[(&str, &str)] = &[
    ("usd", "USD"),
    ("dollar", "USD"),
    ("idr", "IDR"),
    ("rupiah", "IDR"),
    ("eur", "EUR"),
    ("euro", "EUR"),
    ("gbp", "GBP"),
    ("pound", "GBP"),
    ("jpy", "JPY"),
    ("yen", "JPY"),
    ("cny", "CNY"),
    ("yuan", "CNY"),
    ("sgd", "SGD"),
    ("myr", "MYR"),
    ("aud", "AUD"),
    ("cad", "CAD"),
    ("chf", "CHF"),
    ("inr", "INR"),
    ("krw", "KRW"),
    ("sar", "SAR"),
    ("thb", "THB"),
];

const COMPANY_TICKERS: &[(&str, &str)] = &[
    ("apple", "AAPL"),
    ("tesla", "TSLA"),
    ("nvidia", "NVDA"),
    ("microsoft", "MSFT"),
    ("google", "GOOGL"),
    ("alphabet", "GOOGL"),
    ("amazon", "AMZN"),
    ("meta", "META"),
    ("facebook", "META"),
    ("netflix", "NFLX"),
    ("intel", "INTC"),
    ("amd", "AMD"),
    ("broadcom", "AVGO"),
    ("tsmc", "TSM"),
    ("palantir", "PLTR"),
    ("coinbase", "COIN"),
    ("ihsg", "^JKSE"),
    ("jakarta composite", "^JKSE"),
    ("bbca", "BBCA.JK"),
    ("bbri", "BBRI.JK"),
    ("bmri", "BMRI.JK"),
    ("tlkm", "TLKM.JK"),
    ("asii", "ASII.JK"),
    ("goto", "GOTO.JK"),
    ("gold", "GC=F"),
    ("emas", "GC=F"),
    ("oil", "CL=F"),
    ("minyak", "CL=F"),
];

fn contains_word(haystack: &str, needle: &str) -> bool {
    haystack
        .split(|ch: char| !ch.is_ascii_alphanumeric())
        .any(|word| word == needle)
}

fn crypto_ids(query: &str) -> Vec<(String, String)> {
    let lower = query.to_lowercase();
    let mut found: Vec<(String, String)> = Vec::new();
    for (word, id) in COINS {
        if contains_word(&lower, word) || lower.contains(&format!("{word} ")) {
            if !found.iter().any(|(existing, _)| existing == id) {
                found.push(((*id).to_string(), (*word).to_string()));
            }
        }
    }
    found
}

fn currency_codes(query: &str) -> Vec<String> {
    let lower = query.to_lowercase();
    let mut found: Vec<String> = Vec::new();
    for (word, code) in CURRENCIES {
        if contains_word(&lower, word) {
            if !found.iter().any(|existing| existing == code) {
                found.push((*code).to_string());
            }
        }
    }
    found
}

fn tickers(query: &str) -> Vec<String> {
    let lower = query.to_lowercase();
    let mut found: Vec<String> = Vec::new();
    for (name, symbol) in COMPANY_TICKERS {
        if lower.contains(name) && !found.iter().any(|existing| existing == symbol) {
            found.push((*symbol).to_string());
        }
    }
    // Explicit uppercase tickers: BBCA, AAPL, ^JKSE, BBCA.JK.
    for word in query.split(|ch: char| ch.is_whitespace() || ch == ',' || ch == '?') {
        let cleaned = word.trim_matches(|ch: char| ch == '"' || ch == '\'' || ch == '(' || ch == ')');
        let valid = cleaned.len() >= 2
            && cleaned.len() <= 10
            && cleaned.chars().all(|ch| ch.is_ascii_uppercase() || ch == '.' || ch == '^' || ch == '-')
            && cleaned.chars().any(|ch| ch.is_ascii_alphabetic());
        if valid && !found.iter().any(|existing| existing == cleaned) {
            found.push(cleaned.to_string());
        }
    }
    found
}

async fn yahoo_quote(http: &reqwest::Client, symbol: &str) -> Option<String> {
    let value: Value = http
        .get(format!(
            "https://query1.finance.yahoo.com/v8/finance/chart/{}",
            symbol.replace(' ', "%20")
        ))
        .query(&[("range", "1d"), ("interval", "1d")])
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    let result = value["chart"]["result"].as_array()?.first()?;
    let meta = &result["meta"];
    let price = meta["regularMarketPrice"].as_f64()?;
    let previous = meta["chartPreviousClose"]
        .as_f64()
        .or_else(|| meta["previousClose"].as_f64())
        .unwrap_or(price);
    let change = if previous > 0.0 {
        ((price - previous) / previous) * 100.0
    } else {
        0.0
    };
    let currency = meta["currency"].as_str().unwrap_or("");
    let name = meta["shortName"]
        .as_str()
        .or_else(|| meta["symbol"].as_str())
        .unwrap_or(symbol);
    Some(format!(
        "{name} ({symbol}): {price:.2} {currency} ({change:+.2}% today)"
    ))
}

async fn yahoo_search(http: &reqwest::Client, query: &str) -> Vec<String> {
    let value: Value = match http
        .get("https://query1.finance.yahoo.com/v1/finance/search")
        .query(&[("q", query), ("quotesCount", "5"), ("newsCount", "0")])
        .send()
        .await
    {
        Ok(response) => match response.json().await {
            Ok(value) => value,
            Err(_) => return Vec::new(),
        },
        Err(_) => return Vec::new(),
    };
    let mut out = Vec::new();
    if let Some(quotes) = value["quotes"].as_array() {
        for quote in quotes.iter().take(5) {
            let symbol = quote["symbol"].as_str().unwrap_or("");
            if symbol.is_empty() {
                continue;
            }
            if let Some(line) = yahoo_quote(http, symbol).await {
                out.push(line);
            }
        }
    }
    out
}

pub async fn finance(query: &str) -> Result<String, String> {
    let http = client()?;
    let coins = crypto_ids(query);
    let currencies = currency_codes(query);
    let symbols = tickers(query);
    let mut sections: Vec<String> = Vec::new();

    if !coins.is_empty() {
        let ids: Vec<String> = coins.iter().map(|(id, _)| id.clone()).collect();
        let response = http
            .get("https://api.coingecko.com/api/v3/simple/price")
            .query(&[
                ("ids", ids.join(",")),
                ("vs_currencies", "usd,idr,eur".to_string()),
                ("include_24hr_change", "true".to_string()),
            ])
            .send()
            .await;
        if let Ok(response) = response {
            if let Ok(value) = response.json::<Value>().await {
                for (id, label) in &coins {
                    let row = &value[id];
                    if let Some(usd) = row["usd"].as_f64() {
                        let idr = row["idr"].as_f64().unwrap_or(0.0);
                        let change = row["usd_24h_change"].as_f64().unwrap_or(0.0);
                        sections.push(format!(
                            "{label} ({id}): ${usd:.2} · Rp{idr:.0} ({change:+.2}% 24h)"
                        ));
                    }
                }
            }
        }
    }

    if currencies.len() >= 2 {
        let base = currencies[0].clone();
        let target = currencies[1].clone();
        if let Ok(response) = http
            .get(format!("https://open.er-api.com/v6/latest/{base}"))
            .send()
            .await
        {
            if let Ok(value) = response.json::<Value>().await {
                if let Some(rate) = value["rates"][&target].as_f64() {
                    sections.push(format!(
                        "1 {base} = {rate:.4} {target} (live reference rate, {})",
                        value["time_last_update_utc"].as_str().unwrap_or("today")
                    ));
                }
            }
        }
    }

    if !symbols.is_empty() {
        for symbol in symbols.iter().take(4) {
            if let Some(line) = yahoo_quote(&http, symbol).await {
                sections.push(line);
            } else if symbol.len() == 4 && symbol.chars().all(|ch| ch.is_ascii_uppercase()) {
                // Indonesian listings live behind the .JK suffix on Yahoo.
                if let Some(line) = yahoo_quote(&http, &format!("{symbol}.JK")).await {
                    sections.push(line);
                }
            }
        }
    }

    if sections.is_empty() {
        let found = yahoo_search(&http, query).await;
        sections.extend(found);
    }

    if sections.is_empty() {
        return Err(format!(
            "No live quote found for \"{query}\". Name a ticker (BBCA, AAPL), a coin (bitcoin) or a pair (usd to idr)."
        ));
    }
    Ok(format!(
        "Live market data:\n{}\nSource: CoinGecko / Yahoo Finance / open.er-api.com",
        sections.join("\n")
    ))
}

/* ---------- news ---------- */

fn rss_tag(item: &str, tag: &str) -> String {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let Some(start) = item.find(&open) else {
        return String::new();
    };
    let body = start + open.len();
    let Some(end) = item[body..].find(&close) else {
        return String::new();
    };
    let raw = item[body..body + end].trim();
    let raw = raw
        .trim_start_matches("<![CDATA[")
        .trim_end_matches("]]>")
        .trim();
    collapse(&crate::decode_entities(crate::strip_tags(raw).trim()))
}

pub async fn news(query: &str) -> Result<String, String> {
    let http = client()?;
    let q = query.trim();
    let mut request = http.get("https://news.google.com/rss/search");
    if !q.is_empty() {
        request = request.query(&[
            ("q", q),
            ("hl", "en-US"),
            ("gl", "US"),
            ("ceid", "US:en"),
        ]);
    }
    let body = request
        .send()
        .await
        .map_err(|error| format!("The news service did not answer: {error}"))?
        .text()
        .await
        .map_err(|error| format!("The news feed could not be read: {error}"))?;

    let mut rows: Vec<String> = Vec::new();
    for chunk in body.split("<item>").skip(1) {
        let item = chunk.split("</item>").next().unwrap_or(chunk);
        let title = rss_tag(item, "title");
        if title.is_empty() {
            continue;
        }
        let date = rss_tag(item, "pubDate");
        let link = rss_tag(item, "link");
        rows.push(format!(
            "{}. {}{}{}",
            rows.len() + 1,
            title,
            if date.is_empty() {
                String::new()
            } else {
                format!("\n   {date}")
            },
            if link.is_empty() {
                String::new()
            } else {
                format!("\n   {link}")
            }
        ));
        if rows.len() >= 8 {
            break;
        }
    }
    if rows.is_empty() {
        return Err(format!("No recent headlines for \"{q}\"."));
    }
    Ok(format!(
        "Latest headlines{}:\n{}\nSource: Google News",
        if q.is_empty() {
            String::new()
        } else {
            format!(" for \"{q}\"")
        },
        rows.join("\n")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block<T>(future: impl std::future::Future<Output = T>) -> T {
        tauri::async_runtime::block_on(future)
    }

    #[test]
    fn recognises_coins_currencies_and_tickers() {
        assert_eq!(crypto_ids("harga bitcoin sekarang").first().unwrap().0, "bitcoin");
        assert_eq!(crypto_ids("ETH vs solana").len(), 2);
        assert_eq!(currency_codes("usd to idr"), vec!["USD", "IDR"]);
        let saham = tickers("harga saham BBCA");
        assert!(saham.contains(&"BBCA.JK".to_string()), "{saham:?}");
        assert!(saham.contains(&"BBCA".to_string()), "{saham:?}");
        assert_eq!(tickers("AAPL and TSLA"), vec!["AAPL", "TSLA"]);
        assert!(tickers("what is the weather").is_empty());
    }

    #[test]
    fn parses_rss_items_with_entities() {
        let item = "<item><title>Hello &amp; welcome</title><pubDate>Mon, 17 Nov 2026</pubDate><link>https://example.com/a</link></item>";
        assert_eq!(rss_tag(item, "title"), "Hello & welcome");
        assert_eq!(rss_tag(item, "link"), "https://example.com/a");
    }

    #[test]
    fn accepts_addresses_without_a_scheme() {
        assert_eq!(normalize_target("google.com").unwrap(), "https://google.com");
        assert_eq!(
            normalize_target(" rfkisctt.my.id/blog ").unwrap(),
            "https://rfkisctt.my.id/blog"
        );
        assert_eq!(
            normalize_target("http://localhost:5173/x").unwrap(),
            "http://localhost:5173/x"
        );
        assert!(normalize_target("two words").is_err());
        assert!(normalize_target("").is_err());
    }

    #[test]
    fn strips_scripts_and_styles_from_pages() {
        let html = "<html><head><style>body{color:red}</style></head><body><script>alert(1)</script><p>Read me</p></body></html>";
        let text = html_to_text(html);
        assert_eq!(text, "Read me");
        assert_eq!(html_title("<html><head><title>Piko &amp; Co</title></head></html>"), "Piko & Co");
    }

    #[test]
    #[ignore = "hits the live internet"]
    fn live_weather_answers() {
        let text = block(weather("Jakarta")).expect("weather");
        assert!(text.contains("Live weather"), "{text}");
        assert!(text.contains("Forecast:"), "{text}");
    }

    #[test]
    #[ignore = "hits the live internet"]
    fn live_weather_follows_the_network_location() {
        let text = block(weather("")).expect("weather without a city");
        println!("{text}");
        assert!(text.contains("Place: worked out"), "{text}");
    }

    #[test]
    #[ignore = "hits the live internet"]
    fn live_finance_answers() {
        let text = block(finance("bitcoin and usd to idr")).expect("finance");
        assert!(text.contains("Live market data"), "{text}");
        assert!(text.contains("bitcoin"), "{text}");
        assert!(text.contains("1 USD"), "{text}");
    }

    #[test]
    #[ignore = "hits the live internet"]
    fn live_news_answers() {
        let text = block(news("Jakarta")).expect("news");
        assert!(text.contains("Latest headlines"), "{text}");
        assert!(text.contains("Source: Google News"), "{text}");
    }

    #[test]
    #[ignore = "hits the live internet"]
    fn live_page_answers() {
        let text = block(fetch_page("https://example.com")).expect("page");
        assert!(text.contains("Example Domain"), "{text}");
    }
}
