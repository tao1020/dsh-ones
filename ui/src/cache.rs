//! Keep the old storage keys, but don't store a second copy of every row as a signature.
use super::*;
use serde_json::value::RawValue;
use std::collections::BTreeMap;
pub const MODE: &str = "dsh-ones.view-mode.v1";
pub const FILTERS: &str = "dsh-ones.filters.v1";
const LIST: &str = "dsh-ones.list-cache.v2";
const DETAIL: &str = "dsh-ones.detail-cache.v2";
#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "browser")]
extern "C" {
    fn storage_len(k: *const u8, n: usize) -> usize;
    fn storage_read(dst: *mut u8, n: usize);
    fn storage_write(k: *const u8, n: usize, v: *const u8, m: usize);
}
#[cfg(target_arch = "wasm32")]
pub fn read(key: &str) -> String {
    // Imports are synchronous; the JS adapter keeps a snapshot between these two calls.
    unsafe {
        let n = storage_len(key.as_ptr(), key.len());
        if n == 0 || n > 8 * 1024 * 1024 {
            return String::new();
        }
        let mut b = vec![0; n];
        storage_read(b.as_mut_ptr(), n);
        String::from_utf8(b).unwrap_or_default()
    }
}
#[cfg(target_arch = "wasm32")]
pub fn write(k: &str, v: &str) {
    unsafe { storage_write(k.as_ptr(), k.len(), v.as_ptr(), v.len()) }
}
#[cfg(not(target_arch = "wasm32"))]
pub fn read(_: &str) -> String {
    String::new()
}
#[cfg(not(target_arch = "wasm32"))]
pub fn write(_: &str, _: &str) {}

pub fn list_key(b: &V) -> String {
    if s(&b["cacheScope"]).is_empty() {
        return String::new();
    }
    let mut range = json!({});
    for key in ["createdFrom", "createdTo"] {
        if b[key].is_number() {
            range[key] = b[key].clone()
        }
    }
    // Field order is part of the legacy JSON.stringify key.
    format!(
        r#"{}:{{"cid":{},"cacheScope":{},"t":{},"s":{},"o":{},"m":{},"mine":{},"k":{},"c":{},"r":{}}}"#,
        s(&b["connectionId"]),
        b["connectionId"],
        b["cacheScope"],
        b["types"],
        b["statuses"],
        b["owners"],
        b["modules"],
        b["mine"],
        b["keyword"],
        b["includeClosed"],
        range
    )
}
fn detail_key(t: &V) -> String {
    if s(&t["cacheScope"]).is_empty() {
        return String::new();
    }
    json!([t["connectionId"], t["id"], t["cacheScope"]]).to_string()
}
fn ttl(store: &str) -> i64 {
    if store == DETAIL {
        600_000
    } else {
        604_800_000
    }
}
// Borrow other buckets directly from the storage snapshot. Parsing all rows in
// all six buckets on every keystroke makes the Wasm heap grow permanently.
fn buckets(raw: &str) -> BTreeMap<String, &RawValue> {
    serde_json::from_str(raw).unwrap_or_default()
}
#[derive(serde::Deserialize)]
struct Stamp {
    at: i64,
}
fn recent(at: i64, store: &str, now: i64) -> bool {
    at > 0 && (now - ttl(store)..=now).contains(&at)
}
fn load(store: &str, key: &str) -> V {
    if key.is_empty() {
        return V::Null;
    }
    let raw = read(store);
    let Some(&bucket) = buckets(&raw).get(key) else {
        return V::Null;
    };
    let entry: V = serde_json::from_str(bucket.get()).unwrap_or_default();
    if entry["at"]
        .as_i64()
        .is_some_and(|at| recent(at, store, unsafe { clock() } as i64))
    {
        entry
    } else {
        V::Null
    }
}
pub fn list(key: &str) -> V {
    let mut entry = load(LIST, key);
    if !entry["items"].is_array() {
        return V::Null;
    }
    if let Some(obj) = entry.as_object_mut() {
        obj.retain(|k, _| matches!(k.as_str(), "items" | "owners" | "modules" | "warnings"))
    }
    entry
}
pub fn detail(t: &V) -> V {
    load(DETAIL, &detail_key(t))
}
fn put(store: &str, key: &str, value: &V, limit: usize) {
    if key.is_empty() {
        return;
    }
    let now = unsafe { clock() } as i64;
    let raw = read(store);
    let mut prior: Vec<_> = buckets(&raw)
        .into_iter()
        .filter(|(k, _)| k != key)
        .filter_map(|(k, v)| {
            let Stamp { at } = serde_json::from_str(v.get()).ok()?;
            recent(at, store, now).then_some((at, k, v))
        })
        .collect();
    prior.sort_unstable_by_key(|(at, _, _)| std::cmp::Reverse(*at));
    let mut out: BTreeMap<_, _> = prior
        .into_iter()
        .take(limit - usize::from(value.is_object()))
        .map(|(_, k, v)| (k, v))
        .collect();
    let entry;
    if let Some(fields) = value.as_object() {
        let timestamp = json!(now);
        let mut record: BTreeMap<&str, &V> = fields.iter().map(|(k, v)| (k.as_str(), v)).collect();
        record.insert("at", &timestamp);
        let mut issue;
        if store == DETAIL && value["issue"].is_object() {
            issue = value["issue"].clone();
            issue["descriptionHtml"] = V::Null;
            record.insert("issue", &issue);
        }
        entry = serde_json::value::to_raw_value(&record).unwrap();
        out.insert(key.to_owned(), &entry);
    }
    write(store, &serde_json::to_string(&out).unwrap());
}
pub fn save_list(key: &str, v: &V) {
    put(LIST, key, v, 6)
}
pub fn save_detail(t: &V, v: &V) {
    put(DETAIL, &detail_key(t), v, 20)
}
pub fn invalidate(cid: &str) {
    if cid.is_empty() {
        write(LIST, "{}");
        write(DETAIL, "{}");
        return;
    }
    let raw = read(LIST);
    let mut all = buckets(&raw);
    let prefix = format!("{cid}:");
    all.retain(|k, _| !k.starts_with(&prefix));
    write(LIST, &serde_json::to_string(&all).unwrap());
}
