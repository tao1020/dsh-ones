use super::*;
use reqwest::{Client, Method, Proxy};

pub fn validate(raw: &str, field: &str) -> Result<Url> {
    Url::parse(raw)
        .ok()
        .filter(|u| {
            matches!(u.scheme(), "https" | "http")
                && u.has_host()
                && u.username().is_empty()
                && u.password().is_none()
        })
        .ok_or_else(|| fail(400, format!("{field} 必须是 http(s) 地址")))
}

fn remote_error(data: Value, status: u16) -> Error {
    let s = first(&data, &["errcode", "message", "msg", "error", "reason"]);
    let message = if let Some(msg) = s.as_str().filter(|x| !x.is_empty() && *x != "0") {
        msg.to_owned()
    } else {
        format!("ONES HTTP {status}")
    };
    Error {
        message,
        status,
        payload: data,
    }
}
pub fn checked(data: Value) -> Result<Value> {
    let code = &data["code"];
    if data["result"] == "FAILURE"
        || data["success"] == false
        || data["ok"] == false
        || data
            .get("errcode")
            .is_some_and(|v| !v.is_null() && v != "" && v != "0" && v != 0 && v != false)
        || code
            .as_i64()
            .or_else(|| text(code).parse().ok())
            .unwrap_or_default()
            >= 400
    {
        Err(remote_error(data, 502))
    } else {
        Ok(data)
    }
}
impl Host {
    fn client(&self, proxy: &str) -> Result<Client> {
        if let Some(c) = self.clients.lock().unwrap().get(proxy) {
            return Ok(c.clone());
        }
        let mut builder = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(20))
            .pool_idle_timeout(Duration::from_secs(45))
            .pool_max_idle_per_host(4);
        if !proxy.is_empty() {
            builder = builder.proxy(
                Proxy::all(validate(proxy, "proxy")?).map_err(|_| fail(400, "代理地址格式无效"))?,
            )
        }
        let c = builder
            .build()
            .map_err(|_| fail(502, "初始化 HTTP 客户端失败"))?;
        let mut pool = self.clients.lock().unwrap();
        if pool.len() < 8 {
            pool.insert(proxy.to_owned(), c.clone());
        }
        Ok(c)
    }
    async fn http(
        &self,
        url: &str,
        method: &str,
        headers: Value,
        body: Option<String>,
        proxy: &str,
        limit: usize,
    ) -> Result<Reply> {
        let target = validate(url, "目标地址")?;
        if self.mock_http && proxy.is_empty() {
            let response = self
                .invoke(
                    "http",
                    json!({"url":url,"method":method,"headers":headers,"body":body}),
                )
                .await?;
            if response.data.len() > limit {
                return Err(fail(413, "响应过大"));
            }
            return Ok(response);
        }
        let verb = Method::from_bytes(method.as_bytes()).map_err(|_| fail(400, "请求方法无效"))?;
        let mut request = self.client(proxy)?.request(verb, target);
        if let Some(map) = headers.as_object() {
            for (k, v) in map {
                request = request.header(k, text(v));
            }
        }
        if let Some(bytes) = body {
            request = request.body(bytes)
        }
        let err = |e: reqwest::Error| {
            let label = if proxy.is_empty() { "ONES" } else { "代理" };
            fail(502, format!("{label}请求失败：{}", e.without_url()))
        };
        let mut response = request.send().await.map_err(err)?;
        let len = response.content_length().unwrap_or(0);
        if len > limit as u64 {
            return Err(fail(413, "响应过大"));
        }
        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_owned();
        let mut bytes = Vec::with_capacity(len as usize);
        while let Some(chunk) = response.chunk().await.map_err(err)? {
            if bytes.len() + chunk.len() > limit {
                return Err(fail(413, "响应过大"));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(Reply {
            status: response.status().as_u16().into(),
            content_type,
            data: bytes.into(),
        })
    }
    pub async fn request(
        &self,
        site: &Value,
        url: &str,
        method: &str,
        headers: Value,
        body: Option<String>,
    ) -> Result<Reply> {
        self.http(
            url,
            method,
            headers,
            body,
            text(&site["proxy"]),
            16 * 1024 * 1024,
        )
        .await
    }
    pub async fn rest(
        &self,
        cfg: &Value,
        key: &str,
        method: &str,
        suffix: &str,
        body: Value,
    ) -> Result<Value> {
        let url = format!("{}{suffix}", text(&cfg["baseUrl"]));
        let headers = json!({"authorization":format!("Bearer {key}"),"content-type":"application/json","accept":"application/json"});
        let response = self
            .request(
                cfg,
                &url,
                method,
                headers,
                (!body.is_null()).then(|| body.to_string()),
            )
            .await?;
        let status = response.status as u16;
        let mut data: Value = if response.data.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&response.data)
                .map_err(|_| fail(502, format!("ONES 返回非 JSON（{status}）")))?
        };
        if !(200..300).contains(&status) {
            return Err(remote_error(data, status));
        }
        if data["code"].is_number() && data["code"] != 200 {
            return Err(remote_error(data, 502));
        }
        data = checked(data)?;
        if let Some(inner) = data.get_mut("data") {
            checked(inner.take())
        } else {
            Ok(data)
        }
    }
    pub async fn query(&self, cfg: &Value, key: &str, query: &str) -> Result<Value> {
        if cfg["auth"] == "mcp" {
            return self
                .tool(cfg, key, "query_issues_by_onesql", json!({"query":query}))
                .await;
        }
        let suffix = format!(
            "/openapi/v3alpha/onesql/query?teamUUID={}",
            encode(text(&cfg["teamId"]))
        );
        self.rest(cfg, key, "POST", &suffix, json!({"query":query}))
            .await
    }
    pub async fn image(&self, b: &Value) -> Result<Reply> {
        let issue = require_id(&b["issue"])?;
        let attachment = require_id(&b["id"])?;
        let (cfg, key) = sites::project(self, b).await?;
        let scope = format!("{}:{issue}", text(&cfg["cacheScope"]));
        let links = if let Some(cached) = self.cached("image", &scope) {
            cached
        } else {
            let data = if cfg["auth"] == "mcp" {
                let d = self
                    .tool(&cfg, &key, "get_issue_details", json!({"issueID":issue}))
                    .await?;
                d.get("data").unwrap_or(&d)["attachments"].clone()
            } else {
                self.rest(
                    &cfg,
                    &key,
                    "GET",
                    &path(&cfg, &format!("/project/issues/{issue}/attachments"), &[]),
                    Value::Null,
                )
                .await?
            };
            let mut links = json!({});
            for row in rows(&data) {
                let id = text(first(row, &["id", "uuid"]));
                let url = text(first(row, &["tempURL", "tempUrl", "url"]));
                if !id.is_empty() && !url.is_empty() {
                    links[id] = json!(url)
                }
            }
            self.cache("image", &scope, &links);
            links
        };
        let url = links[attachment]
            .as_str()
            .ok_or_else(|| fail(404, "附件不存在或没有可下载地址"))?;
        let target = validate(url, "附件下载地址").map_err(|_| fail(502, "附件下载地址无效"))?;
        if target.origin() != validate(text(&cfg["baseUrl"]), "baseUrl")?.origin() {
            return Err(fail(502, "附件下载地址不在 ONES 域名内"));
        }
        let mut image = self
            .http(
                url,
                "GET",
                json!({"accept":"image/*"}),
                None,
                text(&cfg["proxy"]),
                15 * 1024 * 1024,
            )
            .await?;
        if !(200..300).contains(&image.status) {
            return Err(fail(
                if image.status == 404 { 404 } else { 502 },
                format!("附件下载失败：HTTP {}", image.status),
            ));
        }
        image.content_type = image
            .content_type
            .split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        if !image.content_type.starts_with("image/") || image.content_type == "image/svg+xml" {
            return Err(fail(502, "附件不是受支持的图片"));
        }
        sites::recheck(self, b, &cfg).await?;
        Ok(image)
    }
}
