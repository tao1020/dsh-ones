use napi::{
    bindgen_prelude::{Buffer, Promise},
    threadsafe_function::{ErrorStrategy, ThreadsafeFunction},
};
use napi_derive::napi;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use url::Url;

mod auth;
mod issues;
mod model;
mod query;
mod sites;
mod transport;

const ASSESS: [(&str, &str, &str, &str); 3] = [
    ("size", "2Ws1AFC3", "Size", "single_option"),
    ("plannedDelivery", "HCdVb4NJ", "计划交付日期", "date"),
    ("cloudPlan", "Gi7UTy9M", "CloudPlan", "multi_option"),
];
type Result<T> = std::result::Result<T, Error>;
#[derive(Debug)]
struct Error {
    status: u16,
    message: String,
    payload: Value,
}
fn fail(status: u16, msg: impl Into<String>) -> Error {
    Error {
        status,
        message: msg.into(),
        payload: Value::Null,
    }
}
fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default().trim()
}
fn first<'a>(v: &'a Value, keys: &[&str]) -> &'a Value {
    keys.iter()
        .map(|k| &v[*k])
        .find(|x| !x.is_null() && *x != "")
        .unwrap_or(&Value::Null)
}
fn arr(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn strings(v: &Value) -> Vec<String> {
    arr(v)
        .iter()
        .map(text)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect()
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
fn encode(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes())
        .collect::<String>()
        .replace('+', "%20")
        .replace("%7E", "~")
        .replace("%21", "!")
        .replace("%27", "'")
        .replace("%28", "(")
        .replace("%29", ")")
}
fn path(cfg: &Value, suffix: &str, params: &[(&str, &str)]) -> String {
    let q = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("teamID", text(&cfg["teamId"]))
        .extend_pairs(params)
        .finish();
    format!("/openapi/v2{suffix}?{q}")
}
fn escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('\'', "\\'")
}
fn require_id(v: &Value) -> Result<&str> {
    let id = sites::clean_id(v);
    if id.len() < 4 {
        Err(fail(400, "工作项 id 无效"))
    } else {
        Ok(id)
    }
}
fn unwrap_item(v: &Value) -> &Value {
    v.get("item")
        .or_else(|| v.get("issue"))
        .filter(|x| !x.is_null())
        .unwrap_or(v)
}
fn rows(v: &Value) -> impl Iterator<Item = &Value> {
    fn nested(v: &Value, depth: u8) -> &[Value] {
        if let Some(a) = v.as_array() {
            return a;
        }
        if depth > 3 {
            return &[];
        }
        for k in [
            "items",
            "item_list",
            "issues",
            "issue_list",
            "list",
            "records",
            "rows",
            "data",
            "result",
            "results",
        ] {
            if let Some(data) = v.get(k) {
                let found = nested(data, depth + 1);
                if data.is_array() || !found.is_empty() {
                    return found;
                }
            }
        }
        &[]
    }
    nested(v, 0)
        .iter()
        .map(|row| row.get("item").unwrap_or(row))
        .filter(|r| !r.is_null())
}

#[napi::module_init]
fn init() {
    if let Ok(rt) = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("ones-io")
        .enable_all()
        .build()
    {
        napi::bindgen_prelude::create_custom_tokio_runtime(rt)
    }
}

#[napi(object)]
pub struct Reply {
    pub status: u32,
    pub content_type: String,
    pub data: Buffer,
}
type Bridge = ThreadsafeFunction<Value, ErrorStrategy::Fatal>;
struct CacheEntry {
    kind: String,
    scope: String,
    at: Instant,
    value: Value,
}
struct State {
    defaults: Value,
    home: PathBuf,
    salt: [u8; 32],
    mock_http: bool,
    cache: Mutex<VecDeque<CacheEntry>>,
    clients: Mutex<HashMap<String, reqwest::Client>>,
    settings: tokio::sync::Mutex<()>,
    pending: Mutex<HashMap<String, String>>,
    refresh: tokio::sync::Mutex<()>,
    stopped: tokio::sync::watch::Sender<bool>,
}
#[napi]
pub struct Engine(Arc<State>);
struct Host {
    state: Arc<State>,
    bridge: Bridge,
}
impl std::ops::Deref for Host {
    type Target = State;
    fn deref(&self) -> &State {
        &self.state
    }
}

#[napi]
impl Engine {
    #[napi(constructor)]
    pub fn new(home: String, defaults: Value, mock_http: bool) -> Self {
        Self(Arc::new(State {
            home: home.into(),
            defaults,
            mock_http,
            salt: rand::random(),
            cache: Mutex::default(),
            clients: Mutex::default(),
            settings: Default::default(),
            pending: Default::default(),
            refresh: Default::default(),
            stopped: tokio::sync::watch::channel(false).0,
        }))
    }
    #[napi]
    pub fn close(&self) {
        self.0.stopped.send_replace(true);
    }
    #[napi]
    pub async fn dispatch(&self, name: String, raw: Buffer, bridge: Bridge) -> napi::Result<Reply> {
        let h = Host {
            state: self.0.clone(),
            bridge,
        };
        let mut shutdown = h.stopped.subscribe();
        let result = tokio::select! {biased;
         _=shutdown.wait_for(|v|*v)=>Err(fail(503,"ONES 插件已卸载")),
         result=h.route(&name,&raw)=>result,
        };
        Ok(result.unwrap_or_else(|err| json_reply(err.status, &json!({"error":err.message}))))
    }
}
fn json_reply(status: u16, data: &Value) -> Reply {
    Reply {
        status: status.into(),
        content_type: "application/json; charset=utf-8".into(),
        data: data.to_string().into_bytes().into(),
    }
}
impl Host {
    async fn route(&self, name: &str, raw: &[u8]) -> Result<Reply> {
        if raw.len() > 1024 * 1024 {
            return Err(fail(413, "请求体过大"));
        }
        let body: Value = if raw.iter().all(u8::is_ascii_whitespace) {
            json!({})
        } else {
            serde_json::from_slice(raw).map_err(|_| fail(400, "请求体不是合法 JSON"))?
        };
        if !body.is_object() {
            return Err(fail(400, "请求体必须是 JSON 对象"));
        }
        let result = match name {
            "image" => return self.image(&body).await,
            "list" => return query::list(self, &body).await,
            "aggregate" => return query::aggregate(self, &body).await,
            "meta" | "reference/search" => query::route(self, name, &body).await?,
            "detail" | "fields" | "transition" | "comment" => {
                issues::route(self, name, &body).await?
            }
            "status" | "site/projects" => sites::route(self, name, &body).await?,
            _ => {
                let _guard = self.settings.lock().await;
                if name.starts_with("mcp/") {
                    auth::route(self, name, &body).await?
                } else {
                    sites::route(self, name, &body).await?
                }
            }
        };
        Ok(json_reply(200, &result))
    }
    async fn invoke(&self, op: &str, args: Value) -> Result<Reply> {
        let run = async {
            let p: Promise<Reply> = self.bridge.call_async(json!({"op":op,"args":args})).await?;
            p.await
        };
        let r = tokio::time::timeout(Duration::from_secs(25), run)
            .await
            .map_err(|_| fail(504, "宿主服务超时"))?
            .map_err(|_| fail(500, "宿主服务无法响应"))?;
        if r.status == 0 {
            return Err(fail(502, String::from_utf8_lossy(&r.data)));
        }
        Ok(r)
    }
    async fn io(&self, op: &str, args: Value) -> Result<Value> {
        let r = self.invoke(op, args).await?;
        if r.status != 200 {
            return Err(fail(r.status as u16, String::from_utf8_lossy(&r.data)));
        }
        serde_json::from_slice(&r.data).map_err(|_| fail(500, "宿主数据无效"))
    }
    async fn credential(&self, key: &str) -> Result<Value> {
        self.io("read", json!({"key":key})).await
    }
    async fn store(&self, key: &str, record: Value) -> Result<()> {
        self.io("store", json!({"key":key,"record":record}))
            .await
            .map(drop)
    }
    fn cached(&self, kind: &str, scope: &str) -> Option<Value> {
        let ttl = Duration::from_secs(if kind == "image" { 300 } else { 600 });
        self.cache
            .lock()
            .unwrap()
            .iter()
            .find(|e| e.kind == kind && e.scope == scope && e.at.elapsed() < ttl)
            .map(|e| e.value.clone())
    }
    fn cache(&self, kind: &str, scope: &str, value: &Value) {
        let mut c = self.cache.lock().unwrap();
        c.retain(|e| {
            !(e.kind == kind && e.scope == scope) && e.at.elapsed() < Duration::from_secs(600)
        });
        if c.len() >= 96 {
            c.pop_front();
        }
        c.push_back(CacheEntry {
            kind: kind.into(),
            scope: scope.into(),
            at: Instant::now(),
            value: value.clone(),
        });
    }
    fn clear_caches(&self) {
        self.cache.lock().unwrap().clear();
        self.clients.lock().unwrap().clear();
    }
}
