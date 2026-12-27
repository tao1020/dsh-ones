use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use sha2::{Digest, Sha256};
use sites::Site;
use std::sync::atomic::{AtomicU64, Ordering};

fn decode(reply: &Reply) -> Result<Value> {
    serde_json::from_slice(&reply.data).map_err(|_| fail(502, "授权服务返回了无法解析的内容"))
}
fn endpoint<'a>(site: &Site, meta: &'a Value, key: &str) -> Result<&'a str> {
    let raw = text(&meta[key]);
    let url = transport::validate(raw, key)?;
    if site.base_url.starts_with("https:") && url.scheme() != "https" {
        return Err(fail(502, "拒绝不安全的 OAuth 地址"));
    }
    Ok(raw)
}
async fn metadata(h: &Host, s: &Site) -> Result<Value> {
    for suffix in [
        "/.well-known/oauth-authorization-server",
        "/mcp/.well-known/oauth-authorization-server",
    ] {
        if let Ok(r) = h
            .request(
                &json!(s),
                &format!("{}{suffix}", s.base_url),
                "GET",
                json!({"accept":"application/json"}),
                None,
            )
            .await
        {
            if (200..300).contains(&r.status) {
                if let Ok(meta) = decode(&r) {
                    if endpoint(s, &meta, "authorization_endpoint").is_ok()
                        && endpoint(s, &meta, "token_endpoint").is_ok()
                    {
                        return Ok(meta);
                    }
                }
            }
        }
    }
    Err(fail(
        502,
        "该站点没有提供可用的 OAuth 元数据（/.well-known/oauth-authorization-server）",
    ))
}
async fn register(h: &Host, s: &Site, meta: &Value, uri: &str) -> Result<Value> {
    let url = endpoint(s, meta, "registration_endpoint")
        .map_err(|_| fail(502, "该站点不支持动态客户端注册"))?;
    let body = json!({"client_name":"dsh-ones","redirect_uris":[uri],"grant_types":["authorization_code","refresh_token"],"response_types":["code"],"token_endpoint_auth_method":"none"});
    let r = h
        .request(
            &json!(s),
            url,
            "POST",
            json!({"content-type":"application/json","accept":"application/json"}),
            Some(body.to_string()),
        )
        .await?;
    if !(200..300).contains(&r.status) {
        return Err(fail(502, format!("MCP 客户端注册失败：HTTP {}", r.status)));
    }
    let client = decode(&r)?;
    let id = text(&client["client_id"]);
    if id.is_empty() {
        return Err(fail(502, "MCP 客户端注册未返回 client_id"));
    }
    let verifier = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>());
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let state = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 16]>());
    let mut url = transport::validate(
        text(&meta["authorization_endpoint"]),
        "authorization_endpoint",
    )?;
    url.query_pairs_mut().extend_pairs([
        ("response_type", "code"),
        ("client_id", id),
        ("redirect_uri", uri),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("state", &state),
    ]);
    h.io("authorize",json!({"redirectUri":uri,"pending":{"siteId":s.id,"baseUrl":s.base_url,"state":state,"verifier":verifier,"client":client,"meta":meta,"redirectUri":uri,"at":now()}})).await?;
    h.pending.lock().unwrap().insert(s.id.clone(), state);
    Ok(json!({"authorizationUrl":url.as_str()}))
}
// All mutations of pending authorizations run under the settings lock. A callback
// may already have left the JS listener and be waiting for that lock.
pub async fn revoke(h: &Host, id: &str) -> Result<()> {
    h.pending.lock().unwrap().remove(id);
    h.io("revoke", json!({"siteId":id})).await.map(drop)
}
async fn exchange(h: &Host, s: &Site, grant: &Value, params: &[(&str, &str)]) -> Result<Value> {
    let url = endpoint(s, &grant["meta"], "token_endpoint")?;
    let client = &grant["client"];
    let body = {
        let mut form = url::form_urlencoded::Serializer::new(String::new());
        form.extend_pairs(params)
            .append_pair("client_id", text(&client["client_id"]));
        if let Some(secret) = client["client_secret"].as_str() {
            form.append_pair("client_secret", secret);
        }
        form.finish()
    };
    let r = h
        .request(
            &json!(s),
            url,
            "POST",
            json!({"content-type":"application/x-www-form-urlencoded","accept":"application/json"}),
            Some(body),
        )
        .await?;
    if !(200..300).contains(&r.status) {
        return Err(fail(401, format!("换取访问令牌失败：HTTP {}", r.status)));
    }
    let t = decode(&r)?;
    if text(&t["access_token"]).is_empty() {
        return Err(fail(502, "令牌端点未返回访问令牌"));
    }
    let expires = t["expires_in"]
        .as_i64()
        .or_else(|| text(&t["expires_in"]).parse().ok())
        .and_then(|n| n.checked_mul(1000))
        .and_then(|n| now().checked_add(n));
    let mut result = json!({"baseUrl":s.base_url,"client":client,"meta":grant["meta"],"accessToken":t["access_token"],"expiresAt":expires,"scope":grant["scope"],"refreshToken":grant["refreshToken"],"at":now()});
    if !t["refresh_token"].is_null() {
        result["refreshToken"] = t["refresh_token"].clone()
    }
    if !t["scope"].is_null() {
        result["scope"] = t["scope"].clone()
    }
    Ok(result)
}
pub async fn route(h: &Host, name: &str, b: &Value) -> Result<Value> {
    let settings = sites::read(h)?;
    let p = &b["pending"];
    let id = if name == "mcp/callback" {
        text(&p["siteId"])
    } else {
        text(&b["siteId"])
    };
    let s = settings.site(id)?;
    if s.auth != "mcp" {
        return Err(fail(400, "站点未选择 MCP 授权"));
    }
    match name {
        "mcp/start" => {
            revoke(h, id).await?;
            let meta = metadata(h, s).await?;
            let uri = h.io("listen", json!({})).await?;
            let result = register(h, s, &meta, text(&uri)).await;
            if result.is_err() {
                h.io("close", json!({"redirectUri":uri})).await?;
            }
            result
        }
        "mcp/callback" => {
            let url = transport::validate(text(&b["url"]), "回调地址")?;
            let params: HashMap<_, _> = url.query_pairs().collect();
            if url.path() != "/callback"
                || params.get("state").map(|s| s.as_ref()) != p["state"].as_str()
                || h.pending.lock().unwrap().get(id).map(String::as_str) != Some(text(&p["state"]))
                || p["baseUrl"] != s.base_url
                || now() - p["at"].as_i64().unwrap_or(0) > 600_000
            {
                return Err(fail(400, "授权请求已过期或无效，请重新授权"));
            }
            h.pending.lock().unwrap().remove(id);
            if let Some(error) = params.get("error") {
                return Err(fail(
                    400,
                    format!(
                        "站点拒绝了授权：{}",
                        params.get("error_description").unwrap_or(error)
                    ),
                ));
            }
            let code = params
                .get("code")
                .filter(|c| !c.is_empty())
                .ok_or_else(|| fail(400, "回调缺少授权码（code）。"))?;
            let mut record = exchange(
                h,
                s,
                p,
                &[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("redirect_uri", text(&p["redirectUri"])),
                    ("code_verifier", text(&p["verifier"])),
                ],
            )
            .await?;
            record["cacheId"] = json!(uuid::Uuid::new_v4().to_string());
            h.store(&s.record(), json!({"kind":"grant","payload":record}))
                .await?;
            Ok(json!(
                "授权成功，可以关闭这个页面并回到 DeepSeek Harness 面板。"
            ))
        }
        "mcp/logout" => {
            revoke(h, id).await?;
            h.store(&s.record(), Value::Null).await?;
            h.clear_caches();
            sites::status(h, &settings).await
        }
        _ => Err(fail(404, "未知操作")),
    }
}
fn fresh(r: &Value) -> bool {
    !text(&r["accessToken"]).is_empty()
        && r["expiresAt"].as_i64().is_none_or(|t| t > now() + 60_000)
}
pub async fn access_token(h: &Host, s: &Site, snapshot: &Value) -> Result<String> {
    if (text(&snapshot["accessToken"]).is_empty() && text(&snapshot["refreshToken"]).is_empty())
        || snapshot
            .get("baseUrl")
            .is_some_and(|url| *url != s.base_url)
    {
        return Err(fail(
            428,
            "该站点还没有完成 MCP 授权，请在 ONES 面板设置里点击「通过 MCP 授权」",
        ));
    }
    if fresh(snapshot) {
        return Ok(text(&snapshot["accessToken"]).into());
    }
    let _lock = h.refresh.lock().await;
    let key = s.record();
    let prev = h.credential(&key).await?;
    let r = &prev["payload"];
    let scope = sites::grant_scope(h, snapshot);
    if prev["kind"] != "grant" || sites::grant_scope(h, r) != scope {
        return Err(fail(409, "MCP 授权已更改，请重新打开面板"));
    }
    if fresh(r) {
        return Ok(text(&r["accessToken"]).into());
    }
    let token = text(&r["refreshToken"]);
    if token.is_empty() {
        return Err(fail(401, "MCP 授权已过期，请重新授权"));
    }
    let mut next = exchange(
        h,
        s,
        r,
        &[("grant_type", "refresh_token"), ("refresh_token", token)],
    )
    .await?;
    next["cacheId"] = json!(scope);
    h.io(
        "store",
        json!({"key":key,"expected":prev,"record":{"kind":"grant","payload":next}}),
    )
    .await?;
    Ok(text(&next["accessToken"]).into())
}
impl Host {
    pub async fn tool(&self, s: &Value, key: &str, name: &str, args: Value) -> Result<Value> {
        static SEQ: AtomicU64 = AtomicU64::new(1);
        let body = json!({"jsonrpc":"2.0","id":SEQ.fetch_add(1,Ordering::Relaxed),"method":"tools/call","params":{"name":name,"arguments":args}});
        let headers = json!({"authorization":format!("Bearer {key}"),"content-type":"application/json","accept":"application/json, text/event-stream"});
        let r = self
            .request(
                s,
                &format!("{}/mcp", text(&s["baseUrl"])),
                "POST",
                headers,
                Some(body.to_string()),
            )
            .await?;
        if r.status == 401 {
            return Err(fail(401, "MCP 授权已失效，请重新授权"));
        }
        let raw = std::str::from_utf8(&r.data).map_err(|_| fail(502, "无效 MCP 响应"))?;
        let mut msg: Value = serde_json::from_str(
            raw.lines()
                .rev()
                .find_map(|l| l.strip_prefix("data:"))
                .unwrap_or(raw),
        )
        .map_err(|_| fail(502, "MCP 返回了无法解析的内容"))?;
        if !(200..300).contains(&r.status) || !msg["error"].is_null() || msg["result"].is_null() {
            return Err(fail(
                502,
                msg["error"]["message"].as_str().unwrap_or("MCP 调用失败"),
            ));
        }
        let result = &mut msg["result"];
        let data = if !result["structuredContent"].is_null() {
            result["structuredContent"].take()
        } else {
            let raw = arr(&result["content"])
                .iter()
                .filter(|v| v["type"] == "text")
                .map(|v| text(&v["text"]))
                .collect::<Vec<_>>()
                .join("\n");
            serde_json::from_str(&raw).unwrap_or(Value::String(raw))
        };
        let data = transport::checked(data)?;
        if result["isError"] == true {
            let msg = data
                .as_str()
                .or_else(|| first(&data, &["message", "msg", "error"]).as_str())
                .unwrap_or("MCP 工具返回错误");
            return Err(Error {
                status: 502,
                message: msg.into(),
                payload: data,
            });
        }
        if matches!(
            name,
            "update_issue" | "execute_issue_workflow" | "post_issue_comment"
        ) && data["result"] != "SUCCESS"
            && data["ok"] != true
            && data["success"] != true
        {
            return Err(fail(502, "MCP 未确认操作结果，请先核对 ONES，不要重复提交"));
        }
        Ok(data)
    }
}
