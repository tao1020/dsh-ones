//! One WebAssembly instance per mounted panel. No network or credential access here.
use serde_json::{json, Value as V};
use std::cell::{Cell, RefCell};
use std::sync::LazyLock;

mod cache;
mod detail;
mod filters;
mod multi;
use multi::multi;
mod panel;
mod settings;
mod table;

thread_local! {
    static ENGLISH: Cell<bool> = const { Cell::new(false) };
    static PANEL: RefCell<panel::Panel> = RefCell::default();
    static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

// JS fills a Rust-owned buffer and consumes the reply before the next synchronous call.
// No allocation handle, raw pointer or callback from JS ever enters Rust.
#[no_mangle]
pub extern "C" fn reserve(len: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|v| {
        v.resize(len, 0);
        v.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn dispatch() -> *const u8 {
    let (a, mut e): (Vec<V>, V) = INPUT.with_borrow_mut(|v| {
        let args = serde_json::from_slice(v).unwrap_or_default();
        if v.capacity() > 131072 {
            *v = Vec::new();
        }
        args
    });
    if let Some(en) = e["english"].as_bool() {
        ENGLISH.set(en)
    }
    let result = match a.first().map(s).unwrap_or_default() {
        "mention" => mention(s(&a[1]), &e),
        "rows" => PANEL.with_borrow(|p| table::page(p, &a)),
        _ => PANEL.with_borrow_mut(|p| p.dispatch(&a, &mut e)),
    };
    OUTPUT.with_borrow_mut(|out| {
        out.clear();
        serde_json::to_writer(&mut *out, &result).unwrap();
        out.as_ptr()
    })
}
#[no_mangle]
pub extern "C" fn size() -> usize {
    OUTPUT.with_borrow(|out| out.len())
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "browser")]
extern "C" {
    fn local_day(ms: f64) -> i32;
    fn midnight(day: i32, offset: i32) -> f64;
    fn clock() -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
unsafe fn clock() -> f64 {
    0.0
}
#[cfg(not(target_arch = "wasm32"))]
unsafe fn local_day(_: f64) -> i32 {
    19700101
}
#[cfg(not(target_arch = "wasm32"))]
unsafe fn midnight(_: i32, _: i32) -> f64 {
    0.0
}

fn s(v: &V) -> &str {
    v.as_str().unwrap_or_default()
}
fn arr(v: &V) -> &[V] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn tr(key: &str) -> String {
    static DICT: LazyLock<V> =
        LazyLock::new(|| serde_json::from_str(include_str!("../i18n.json")).unwrap());
    DICT[if ENGLISH.get() { "en" } else { "zh" }][key]
        .as_str()
        .unwrap_or(key)
        .to_string()
}
fn txt(key: &str) -> V {
    V::String(tr(key))
}
fn el(tag: &str, props: V, children: Vec<V>) -> V {
    V::Array(vec![V::String(tag.into()), props, V::Array(children)])
}
fn div(class: &str, c: Vec<V>) -> V {
    el("div", json!({"className":class}), c)
}
fn span(class: &str, t: V) -> V {
    el("span", json!({"className":class}), vec![t])
}
fn btn(key: &str, action: V) -> V {
    el(
        "button",
        json!({"className":"dso-btn","type":"button","onClick":action}),
        vec![txt(key)],
    )
}
fn pill(name: &str) -> V {
    if name.is_empty() {
        return V::Null;
    }
    let l = name.to_ascii_lowercase();
    let tone = match l.as_str() {
        "done" => "success",
        "canceled" | "cancelled" => "dim",
        _ if ["release", "dev", "progress"].iter().any(|x| l.contains(x)) => "info",
        _ => "warn",
    };
    el(
        "span",
        json!({"className":"dso-pill","data-tone":tone}),
        vec![json!(name)],
    )
}
fn format_time(v: &V) -> String {
    let ms = v.as_f64().or_else(|| s(v).parse().ok()).unwrap_or_default();
    if ms == 0.0 {
        return String::new();
    }
    let d = unsafe { local_day(ms) };
    if d == 0 {
        return String::new();
    }
    format!("{}-{:02}-{:02}", d / 10000, d / 100 % 100, d % 100)
}
fn linkify(mut text: &str) -> Vec<V> {
    let mut out = vec![];
    while let Some(i) = [text.find("https://"), text.find("http://")]
        .into_iter()
        .flatten()
        .min()
    {
        if i != 0 {
            out.push(json!(&text[..i]))
        }
        text = &text[i..];
        let n = text
            .find(|c: char| c.is_whitespace() || "<>()（）".contains(c))
            .unwrap_or(text.len());
        let url = &text[..n];
        out.push(el("a",json!({"className":"dso-link","href":url,"target":"_blank","rel":"noreferrer noopener"}),vec![json!(url)]));
        text = &text[n..];
    }
    if !text.is_empty() {
        out.push(json!(text))
    }
    out
}
fn build_ref(i: &V) -> String {
    let mut p = vec![
        format!("[ONES 工作项 {}] {}", s(&i["key"]), s(&i["title"])),
        format!(
            "状态 {}",
            i["statusName"]
                .as_str()
                .filter(|x| !x.is_empty())
                .unwrap_or("—")
        ),
    ];
    if !s(&i["ownerName"]).is_empty() {
        p.push(format!("负责人 {}", s(&i["ownerName"])))
    }
    if !arr(&i["moduleNames"]).is_empty() {
        p.push(format!(
            "模块 {}",
            arr(&i["moduleNames"])
                .iter()
                .map(s)
                .collect::<Vec<_>>()
                .join("/")
        ))
    }
    if !s(&i["url"]).is_empty() {
        p.push(format!("详情 {}", s(&i["url"])))
    }
    p.push("（引用自 dsh-ones 面板）".into());
    p.join(" — ")
}
fn mention(kind: &str, e: &V) -> V {
    let query = s(&e["query"]).trim();
    match kind {
        "query" => {
            let path = query.contains(['/', '\\'])
                || query.starts_with(['.', '~'])
                || query.rsplit_once('.').is_some_and(|(_, ext)| {
                    !ext.is_empty() && ext.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                });
            if path || query.encode_utf16().count() > 100 {
                V::Null
            } else {
                json!({"query":query})
            }
        }
        "rows" => {
            let mut rows = vec![];
            for (index, item) in arr(&e["items"]).iter().enumerate() {
                let label = |keys: &[&str], sep: &str, max: usize| {
                    keys.iter()
                        .map(|k| s(&item[*k]))
                        .filter(|v| !v.is_empty())
                        .collect::<Vec<_>>()
                        .join(sep)
                        .chars()
                        .take(max)
                        .collect::<String>()
                };
                rows.push(json!({"section":txt("mentionSection"),"icon":"session","name":label(&["key","title"]," ",120),"description":label(&["statusName","ownerName","projectName"]," · ",160),"index":index}));
            }
            if rows.is_empty() {
                let k = if e["failed"] == true {
                    "mentionFailed"
                } else if query.is_empty() {
                    "mentionEmpty"
                } else {
                    "mentionNoMatch"
                };
                rows.push(json!({"section":txt("mentionSection"),"name":txt(k),"description":txt(&format!("{k}Hint"))}));
            }
            V::Array(rows)
        }
        _ => {
            let i = &e["item"];
            let url = s(&i["url"]).to_ascii_lowercase();
            if !s(&i["ref"]).starts_with("dsh-ones:")
                || !(url.starts_with("https://") || url.starts_with("http://"))
            {
                json!({"error":txt("mentionFailed")})
            } else {
                json!({"url":i["url"],"text":build_ref(i)})
            }
        }
    }
}
