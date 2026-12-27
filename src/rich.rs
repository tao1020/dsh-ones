use crate::*;
use regex::Regex;
use std::{fmt::Write, sync::LazyLock};

static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<!--.*?-->|<[^>]*>").unwrap());
static ATTR: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\s(href|src|data-uuid)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))"#).unwrap()
});
static LINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"https?://[^\s<>()（）"']+"#).unwrap());
static ATTACHMENT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"/res/attachment/([a-zA-Z0-9_-]+)(?:[/?#]|$)").unwrap());
const SAFE: &[&str] = &[
    "p",
    "br",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "code",
    "pre",
    "ul",
    "ol",
    "li",
    "h1",
    "h2",
    "h3",
    "h4",
    "blockquote",
];
const SKIP: &[&str] = &[
    "script", "style", "head", "title", "noscript", "iframe", "object", "svg",
];
fn escape_text(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
fn decode(s: &str) -> String {
    s.replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}
fn attr(tag: &str, key: &str) -> String {
    ATTR.captures_iter(tag)
        .find(|c| c[1].eq_ignore_ascii_case(key))
        .and_then(|c| {
            c.iter()
                .skip(2)
                .flatten()
                .next()
                .map(|m| decode(m.as_str().trim()))
        })
        .unwrap_or_default()
}
fn valid(s: &str) -> bool {
    s.len() <= 2048
        && !s.contains(['<', '>', '"'])
        && !s.contains(|c: char| c.is_whitespace() || c.is_control())
        && transport::validate(s, "url").is_ok()
}
fn image(tag: &str, id: &str, cfg: &Value) -> Option<String> {
    let src = attr(tag, "src");
    let uuid = attr(tag, "data-uuid");
    let att = uuid
        .strip_prefix("image:ones-file:")
        .or_else(|| ATTACHMENT.captures(&src)?.get(1).map(|m| m.as_str()));
    let link = if let Some(a) = att.filter(|a| require_id(&json!(a)).is_ok()) {
        format!(
            "api/dsh-ones/image?conn={}&issue={}&id={}&scope={}",
            encode(text(&cfg["ref"])),
            encode(id),
            encode(a),
            encode(text(&cfg["cacheScope"]))
        )
    } else if valid(&src) {
        src
    } else {
        return None;
    };
    Some(format!(
        r#"<img class="dso-img" src="{}" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="">"#,
        escape_text(&link)
    ))
}
fn linkify(out: &mut String, s: &str, allow: bool) {
    let mut pos = 0;
    if allow {
        for m in LINK.find_iter(s) {
            let href = m.as_str().trim_end_matches(['.', ',', ';', ':', '!', '?']);
            if !valid(href) {
                continue;
            }
            out.push_str(&escape_text(&s[pos..m.start()]));
            let url = escape_text(href);
            let _ = write!(
                out,
                r#"<a href="{url}" target="_blank" rel="noreferrer noopener">{url}</a>"#
            );
            pos = m.start() + href.len();
            if out.len() > 200_000 {
                return;
            }
        }
    }
    out.push_str(&escape_text(&s[pos..]));
}
pub fn plain(s: &str) -> String {
    let raw = TAG.replace_all(s, |c: &regex::Captures<'_>| {
        match c[0].to_ascii_lowercase().as_str() {
            "</p>" | "</div>" | "</li>" | "</tr>" | "</h1>" | "</h2>" | "</h3>" | "</h4>"
            | "</h5>" | "</h6>" | "<br>" | "<br/>" | "<br />" => "\n",
            _ => "",
        }
    });
    decode(raw.trim()).replace("\n\n\n", "\n\n")
}
pub fn sanitize(input: &str, id: &str, cfg: &Value) -> (String, bool) {
    let mut out = String::new();
    let mut stack = Vec::<String>::new();
    let mut skip = None::<String>;
    let mut images = false;
    let mut pos = 0;
    let source = &input[..input
        .char_indices()
        .nth(200_000)
        .map_or(input.len(), |(n, _)| n)];
    let links = |stack: &[String]| {
        !stack
            .iter()
            .any(|t| matches!(t.as_str(), "a" | "code" | "pre"))
    };
    for m in TAG.find_iter(source) {
        if out.len() >= 200_000 {
            break;
        }
        if skip.is_none() {
            linkify(&mut out, &decode(&source[pos..m.start()]), links(&stack))
        }
        pos = m.end();
        let raw = &m.as_str()[1..m.as_str().len() - 1];
        let closing = raw.starts_with('/');
        let tag = raw
            .trim_start_matches('/')
            .split([' ', '\t', '\r', '\n', '/'])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        if let Some(t) = &skip {
            if closing && *t == tag {
                skip = None
            }
            continue;
        }
        if closing {
            if let Some(i) = stack.iter().rposition(|t| *t == tag) {
                for t in stack.drain(i..).rev() {
                    let _ = write!(out, "</{t}>");
                }
            }
            continue;
        }
        if SKIP.contains(&tag.as_str()) && !raw.ends_with('/') {
            skip = Some(tag);
            continue;
        }
        if stack.len() >= 128 {
            continue;
        }
        match tag.as_str() {
            "img" => {
                if let Some(html) = image(raw, id, cfg) {
                    images = true;
                    out.push_str(&html)
                }
                continue;
            }
            "a" => {
                let href = attr(raw, "href");
                if !valid(&href) || stack.iter().any(|t| t == "a") {
                    continue;
                }
                let _ = write!(
                    out,
                    r#"<a href="{}" target="_blank" rel="noreferrer noopener">"#,
                    escape_text(&href)
                );
            }
            "br" => {
                out.push_str("<br>");
                continue;
            }
            t if SAFE.contains(&t) => {
                let _ = write!(out, "<{t}>");
            }
            _ => continue,
        }
        stack.push(tag);
    }
    if out.len() < 200_000 && skip.is_none() {
        linkify(&mut out, &decode(&source[pos..]), links(&stack))
    }
    for t in stack.iter().rev() {
        let _ = write!(out, "</{t}>");
    }
    (out, images)
}
