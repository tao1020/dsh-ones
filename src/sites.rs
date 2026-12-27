use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{ErrorKind, Write},
};
use uuid::Uuid;

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub team_id: String,
    pub project_id: String,
    pub project_key: String,
    pub issue_type_ids: Vec<String>,
}
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Site {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub web_url: String,
    pub proxy: String,
    pub team_id: String,
    pub auth: String,
    pub projects: Vec<Project>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    version: u8,
    #[serde(default)]
    pub active_project_ref: String,
    pub sites: Vec<Site>,
}

pub fn clean_id(v: &Value) -> &str {
    let id = text(v);
    if valid(id) {
        id
    } else {
        ""
    }
}
fn valid(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}
fn choose<'a>(opts: &[&'a str]) -> &'a str {
    opts.iter()
        .copied()
        .find(|s| !s.is_empty())
        .unwrap_or_default()
}
fn setting(b: &Value, k: &str, prev: &str) -> String {
    b.get(k).map(text).unwrap_or(prev).to_owned()
}
fn project_path(team: &str) -> String {
    format!("/openapi/v2/project/projects?teamID={}", encode(team))
}

impl Site {
    pub fn cfg(&self, p: &Project) -> Value {
        json!({"id":p.id,"ref":format!("{}:{}",self.id,p.id),"siteId":self.id,"name":p.name,"baseUrl":self.base_url,"webUrl":self.web_url,"proxy":self.proxy,"auth":self.auth,"teamId":p.team_id,"projectId":p.project_id,"projectKey":p.project_key,"issueTypeIds":p.issue_type_ids})
    }
    pub fn label(&self, p: &Project) -> String {
        let name = choose(&[&p.name, &p.project_key]);
        if !name.is_empty() {
            return name.into();
        }
        let host = Url::parse(&self.base_url).ok();
        let host = host.as_ref().and_then(Url::host_str).unwrap_or_default();
        format!(
            "{} · {}",
            choose(&[&self.name, host, &self.id]),
            p.project_id
        )
    }
    pub fn record(&self) -> String {
        record_key(&self.id, self.auth == "mcp")
    }
    async fn auth(&self, h: &Host) -> Result<Value> {
        let record = h.credential(&self.record()).await?;
        Ok(match (self.auth.as_str(), text(&record["kind"])) {
            ("mcp", "grant") => record["payload"].clone(),
            ("apiKey", "api-key") => record["key"].clone(),
            _ => Value::Null,
        })
    }
    fn scoped(&self, h: &Host, p: &Project, auth: &Value) -> Value {
        let mut cfg = self.cfg(p);
        let identity = if self.auth == "mcp" {
            grant_scope(h, auth)
        } else {
            tag(h, &text(auth))
        };
        cfg["cacheScope"] = Value::String(tag(h, &(&cfg, identity)));
        cfg
    }
    pub async fn connection(
        &self,
        h: &Host,
        p: &Project,
        expected: Option<&Value>,
    ) -> Result<(Value, String)> {
        if self.base_url.is_empty() || p.team_id.is_empty() || p.project_id.is_empty() {
            return Err(fail(
                400,
                "连接配置不完整，请在设置里配置站点地址、团队 ID、工程 ID",
            ));
        }
        let auth = self.auth(h).await?;
        let cfg = self.scoped(h, p, &auth);
        check_scope(&cfg, expected)?;
        let key = if self.auth == "mcp" {
            auth::access_token(h, self, &auth).await?
        } else {
            if text(&auth).is_empty() {
                return Err(fail(428, "还没有配置 ONES API Key"));
            }
            text(&auth).into()
        };
        Ok((cfg, key))
    }
}
fn check_scope(cfg: &Value, expected: Option<&Value>) -> Result<()> {
    if expected.is_some_and(|e| *e != cfg["cacheScope"]) {
        return Err(fail(409, "连接已变更，请重新打开面板并核对工程"));
    }
    Ok(())
}
fn tag(h: &Host, data: &impl Serialize) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(&h.salt).expect("32-byte salt");
    mac.update(&serde_json::to_vec(data).expect("JSON value"));
    URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
}
pub fn grant_scope(h: &Host, auth: &Value) -> String {
    if !text(&auth["cacheId"]).is_empty() {
        return text(&auth["cacheId"]).into();
    }
    tag(h, &text(first(auth, &["refreshToken", "accessToken"])))
}
fn record_key(id: &str, mcp: bool) -> String {
    if !mcp && id == "default" {
        return "ones/api-key".into();
    }
    let suffix = if id
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        id.into()
    } else {
        format!("{:x}", Sha256::digest(id))[..32].to_owned()
    };
    format!("ones/{}-{suffix}", if mcp { "mcp" } else { "api-key" })
}
fn file(h: &Host) -> PathBuf {
    h.home.join("data/dsh-ones/sites.json")
}
pub fn read(h: &Host) -> Result<Settings> {
    let file = file(h);
    match fs::read(&file) {
        Ok(data) => {
            let mut state: Settings = serde_json::from_slice(&data).map_err(|_| {
                fail(
                    500,
                    format!("ONES 站点配置格式无法识别：{}", file.display()),
                )
            })?;
            if state.version != 1 {
                return Err(fail(500, "ONES 站点配置版本无法识别"));
            }
            for s in &mut state.sites {
                if !valid(&s.id) || s.projects.iter().any(|p| !valid(&p.id)) {
                    return Err(fail(500, "站点或工程 id 无效"));
                }
                if s.auth != "mcp" {
                    s.auth = "apiKey".into()
                }
                s.base_url = s.base_url.trim_end_matches('/').into();
                s.web_url = s.web_url.trim_end_matches('/').into();
            }
            if !state.sites.is_empty() {
                state.fix_active();
                return Ok(state);
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => (),
        Err(e) => return Err(fail(500, format!("读取 ONES 站点配置失败：{e}"))),
    }
    let d = &h.defaults;
    let p = Project {
        id: "p-default".into(),
        team_id: text(&d["teamId"]).into(),
        project_id: text(&d["projectId"]).into(),
        project_key: text(&d["projectKey"]).into(),
        issue_type_ids: strings(&d["issueTypeIds"]),
        name: text(&d["name"]).into(),
    };
    let s = Site {
        id: "default".into(),
        auth: "apiKey".into(),
        base_url: text(&d["baseUrl"]).trim_end_matches('/').into(),
        web_url: text(&d["webUrl"]).trim_end_matches('/').into(),
        proxy: text(&d["proxy"]).into(),
        team_id: p.team_id.clone(),
        name: p.name.clone(),
        projects: vec![p],
    };
    Ok(Settings {
        version: 1,
        sites: vec![s],
        active_project_ref: "default:p-default".into(),
    })
}
impl Settings {
    pub fn site(&self, id: &str) -> Result<&Site> {
        self.sites
            .iter()
            .find(|s| s.id == id)
            .ok_or_else(|| fail(404, format!("没有这个 ONES 站点：{id}")))
    }
    fn find(&self, id: &str) -> Option<(&Site, &Project)> {
        let (s, p) = id.split_once(':')?;
        let site = self.site(s).ok()?;
        Some((site, site.projects.iter().find(|x| x.id == p)?))
    }
    fn target(&self, b: &Value) -> Result<(&Site, &Project)> {
        let id = b
            .get("connectionId")
            .map(text)
            .unwrap_or(&self.active_project_ref);
        if b.get("connectionId").is_some()
            && !id
                .split_once(':')
                .is_some_and(|(a, b)| valid(a) && valid(b))
        {
            return Err(fail(400, "工程引用无效，请重新选择工程"));
        }
        self.find(id)
            .ok_or_else(|| fail(404, format!("没有这个 ONES 工程：{id}")))
    }
    fn fix_active(&mut self) {
        if self.find(&self.active_project_ref).is_none() {
            self.active_project_ref = self
                .sites
                .iter()
                .find_map(|s| s.projects.first().map(|p| format!("{}:{}", s.id, p.id)))
                .unwrap_or_default()
        }
    }
    fn save(&mut self, h: &Host) -> Result<()> {
        self.fix_active();
        let path = file(h);
        let dir = path.parent().unwrap();
        let tmp = dir.join(format!("sites.{}.tmp", Uuid::new_v4()));
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
            builder.mode(0o700);
            options.mode(0o600);
        }
        let err = |e| fail(500, format!("保存 ONES 站点配置失败：{e}"));
        builder.create(dir).map_err(err)?;
        let mut out = options.open(&tmp).map_err(err)?;
        let write = (|| -> std::io::Result<()> {
            serde_json::to_writer_pretty(&mut out, &self)?;
            out.write_all(b"\n")?;
            out.sync_all()?;
            drop(out);
            fs::rename(&tmp, path)
        })();
        if let Err(e) = write {
            let _ = fs::remove_file(tmp);
            return Err(err(e));
        }
        Ok(())
    }
}
pub async fn project(h: &Host, b: &Value) -> Result<(Value, String)> {
    let state = read(h)?;
    let (s, p) = state.target(b)?;
    s.connection(h, p, b.get("cacheScope")).await
}
pub async fn recheck(h: &Host, b: &Value, cfg: &Value) -> Result<()> {
    let state = read(h)?;
    let (s, p) = state.target(b)?;
    check_scope(&s.scoped(h, p, &s.auth(h).await?), cfg.get("cacheScope"))
}

pub async fn status(h: &Host, state: &Settings) -> Result<Value> {
    let mut sites = vec![];
    let mut connections = vec![];
    for s in &state.sites {
        let auth = s.auth(h).await?;
        let token = if s.auth == "mcp" {
            text(&auth["accessToken"])
        } else {
            text(&auth)
        };
        let configured = !token.is_empty() || !text(&auth["refreshToken"]).is_empty();
        let count = token.chars().count();
        let masked = match count {
            0 => Value::Null,
            1..=8 => json!("••••"),
            _ => json!(format!(
                "{}••••{}",
                token.chars().take(3).collect::<String>(),
                token.chars().skip(count - 4).collect::<String>()
            )),
        };
        let mut projects = vec![];
        for p in &s.projects {
            let cfg = s.scoped(h, p, &auth);
            let mut item = json!({"id":p.id,"ref":cfg["ref"],"cacheScope":cfg["cacheScope"],"siteId":s.id,"siteName":s.name,"name":p.name,"label":s.label(p),"baseUrl":s.base_url,"webUrl":s.web_url,"teamId":p.team_id,"projectId":p.project_id,"projectKey":p.project_key,"configured":configured,"masked":masked,"connectionConfigured":!s.base_url.is_empty()&&!p.team_id.is_empty()&&!p.project_id.is_empty(),"active":cfg["ref"]==state.active_project_ref});
            projects.push(item.clone());
            item["siteAuth"] = json!(s.auth);
            connections.push(item);
        }
        sites.push(json!({"id":s.id,"name":s.name,"baseUrl":s.base_url,"webUrl":s.web_url,"proxy":s.proxy,"teamId":s.team_id,"auth":s.auth,"configured":configured,"masked":masked,"projects":projects}));
    }
    let a = connections
        .iter()
        .find(|x| x["active"] == true)
        .or(connections.first())
        .unwrap_or(&Value::Null);
    Ok(
        json!({"configured":a["configured"]==true,"masked":a["masked"],"connectionConfigured":a["connectionConfigured"]==true,"activeId":text(&a["ref"]),"activeSiteId":text(&a["siteId"]),"baseUrl":text(&a["baseUrl"]),"webUrl":text(&a["webUrl"]),"teamId":text(&a["teamId"]),"projectId":text(&a["projectId"]),"projectKey":text(&a["projectKey"]),"connections":connections,"sites":sites}),
    )
}

async fn verify(h: &Host, s: &Site, team: &str, key: &str, desc: &str) -> Result<()> {
    if !team.is_empty() && !key.is_empty() {
        h.rest(&json!(s), key, "GET", &project_path(team), Value::Null)
            .await
            .map_err(|e| fail(e.status, format!("{desc}校验失败：{}", e.message)))?;
    }
    Ok(())
}
async fn save_site(h: &Host, state: &mut Settings, b: &Value) -> Result<()> {
    let id = b
        .get("siteId")
        .map(text)
        .filter(|id| !id.is_empty())
        .unwrap_or("default");
    if id == "new" {
        state.sites.push(Site {
            id: Uuid::new_v4().to_string(),
            auth: "apiKey".into(),
            ..Site::default()
        })
    }
    let site = if id == "new" {
        state.sites.last_mut().unwrap()
    } else {
        state
            .sites
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| fail(404, "没有这个 ONES 站点"))?
    };
    let prev = site.base_url.clone();
    let previous_auth = site.auth.clone();
    site.name = setting(b, "name", &site.name);
    site.team_id = setting(b, "teamId", &site.team_id);
    site.base_url = setting(b, "baseUrl", &site.base_url)
        .trim_end_matches('/')
        .into();
    site.web_url = setting(b, "webUrl", &site.web_url)
        .trim_end_matches('/')
        .into();
    site.proxy = setting(b, "proxy", &site.proxy);
    if site.base_url.is_empty() {
        return Err(fail(400, "请填写 baseUrl"));
    }
    for (k, v) in [
        ("baseUrl", &site.base_url),
        ("webUrl", &site.web_url),
        ("proxy", &site.proxy),
    ] {
        if !v.is_empty() {
            transport::validate(v, k)?;
        }
    }
    if matches!(text(&b["auth"]), "mcp" | "apiKey") {
        site.auth = text(&b["auth"]).into()
    }
    if b.get("projectId").is_some() {
        if site.projects.is_empty() {
            site.projects.push(Project {
                id: "p-default".into(),
                name: site.name.clone(),
                ..Project::default()
            })
        }
        let p = &mut site.projects[0];
        p.team_id = setting(b, "teamId", &p.team_id);
        p.project_id = text(&b["projectId"]).into();
        p.project_key = setting(b, "projectKey", &p.project_key);
        if p.team_id.is_empty() {
            return Err(fail(400, "请填写 teamId"));
        }
        if p.project_id.is_empty() {
            return Err(fail(400, "请填写 projectId"));
        }
    }
    // Credential records are keyed by site ID, not origin. Never probe a new
    // endpoint with an old secret or silently delete the user's credentials.
    if id != "new" && (prev != site.base_url || previous_auth != site.auth) {
        for mcp in [false, true] {
            let record = h.credential(&record_key(id, mcp)).await?;
            if !record.is_null() && (prev != site.base_url || mcp == (previous_auth == "mcp")) {
                return Err(fail(
                    409,
                    "请先清除该站点的 API Key 或退出 MCP 授权，再修改地址或认证方式",
                ));
            }
        }
        auth::revoke(h, id).await?;
    }
    Ok(())
}
async fn projects(h: &Host, s: &Site, b: &Value) -> Result<Value> {
    if s.base_url.is_empty() {
        return Err(fail(400, "请先在站点配置里填写 ONES 地址"));
    }
    let auth = s.auth(h).await?;
    let mut items = vec![];
    let mut add = |data: &Value, team: &str| {
        for row in rows(data) {
            let id = text(first(row, &["id", "uuid"]));
            if id.is_empty() {
                continue;
            }
            let known = s.projects.iter().find(|p| p.project_id == id);
            let url = if team.is_empty() {
                text(&row["url"])
            } else {
                ""
            };
            let team = choose(&[
                team,
                known.map_or("", |p| &p.team_id),
                url.split_once("/team/")
                    .and_then(|(_, t)| t.split('/').next())
                    .filter(|t| valid(t))
                    .unwrap_or_default(),
            ]);
            items.push(json!({"id":id,"name":choose(&[text(&row["name"]),id]),"teamId":team,"projectId":id,"projectKey":known.map_or("",|p|p.project_key.as_str()),"url":url}));
        }
    };
    if s.auth == "mcp" {
        let key = auth::access_token(h, s, &auth).await?;
        add(
            &h.tool(&json!(s), &key, "search_for_projects", json!({}))
                .await?,
            "",
        )
    } else {
        let key = text(&auth);
        if key.is_empty() {
            return Err(fail(428, "请先在站点配置里填写并保存 API Key"));
        }
        let mut teams = vec![];
        let requested = text(&b["teamId"]);
        if !requested.is_empty() {
            teams.push(requested)
        } else {
            for t in std::iter::once(s.team_id.as_str())
                .chain(s.projects.iter().map(|p| p.team_id.as_str()))
            {
                if !t.is_empty() && !teams.contains(&t) {
                    teams.push(t)
                }
            }
        }
        if teams.is_empty() {
            return Err(fail(
                400,
                "请先填写团队 ID（API Key 模式按团队拉取工程列表）",
            ));
        }
        for team in teams {
            add(
                &h.rest(&json!(s), key, "GET", &project_path(team), Value::Null)
                    .await?,
                team,
            )
        }
    }
    Ok(json!({"siteId":s.id,"projects":items}))
}
fn track(s: &mut Site, b: &Value) -> Result<()> {
    let mut selected = Vec::<Project>::new();
    let Some(entries) = b["projects"].as_array() else {
        return Err(fail(400, "缺少工程列表"));
    };
    for entry in entries {
        let id = text(first(entry, &["projectId", "id"]));
        if id.is_empty() || selected.iter().any(|p| p.project_id == id) {
            continue;
        }
        let mut p = s
            .projects
            .iter()
            .find(|p| p.project_id == id)
            .cloned()
            .unwrap_or_else(|| Project {
                id: format!("p-{}", Uuid::new_v4()),
                project_id: id.into(),
                ..Project::default()
            });
        p.team_id = choose(&[text(&entry["teamId"]), &p.team_id, &s.team_id]).into();
        p.name = choose(&[text(&entry["name"]), &p.name]).into();
        p.project_key = choose(&[text(&entry["projectKey"]), &p.project_key]).into();
        if p.team_id.is_empty() {
            return Err(fail(400, format!("工程缺少团队 ID：{id}")));
        }
        selected.push(p);
    }
    s.projects = selected;
    Ok(())
}
pub async fn route(h: &Host, name: &str, b: &Value) -> Result<Value> {
    let mut state = read(h)?;
    let id = clean_id(&b["siteId"]);
    match name {
        "status" => return status(h, &state).await,
        "site/projects" => return projects(h, state.site(id)?, b).await,
        "config" => save_site(h, &mut state, b).await?,
        "active" | "remove-project" => {
            let reference = text(&b["connectionId"]);
            let (s, p) = state
                .find(reference)
                .ok_or_else(|| fail(404, "没有这个 ONES 工程"))?;
            if name == "active" {
                state.active_project_ref = reference.into()
            } else {
                if state.sites.iter().map(|s| s.projects.len()).sum::<usize>() <= 1 {
                    return Err(fail(400, "至少保留一个 ONES 工程"));
                }
                let (sid, pid) = (s.id.clone(), p.id.clone());
                for s in &mut state.sites {
                    if s.id == sid {
                        s.projects.retain(|p| p.id != pid)
                    }
                }
            }
        }
        "remove-site" => {
            state.site(id)?;
            if id == "default" || state.sites.len() <= 1 {
                return Err(fail(400, "默认站点或最后一个站点不能删除"));
            }
            state.sites.retain(|s| s.id != id);
        }
        "key" => {
            let s = if b.get("siteId").is_some() {
                state.site(id)?
            } else {
                state.target(b)?.0
            };
            if s.auth == "mcp" {
                return Err(fail(400, "该站点使用 MCP 授权，不需要 API Key"));
            }
            let key = text(&b["key"]);
            let team = choose(&[
                text(&b["teamId"]),
                &s.team_id,
                s.projects.first().map_or("", |p| p.team_id.as_str()),
            ]);
            verify(h, s, team, key, "API Key ").await?;
            h.store(
                &s.record(),
                if key.is_empty() {
                    Value::Null
                } else {
                    json!({"kind":"api-key","key":key})
                },
            )
            .await?;
        }
        "track" | "project" => {
            let s = state
                .sites
                .iter_mut()
                .find(|s| s.id == id)
                .ok_or_else(|| fail(404, "没有这个 ONES 站点"))?;
            if name == "track" {
                track(s, b)?
            } else {
                let row = text(&b["rowId"]);
                let mut p = match row {
                    "" | "new" => Project {
                        id: Uuid::new_v4().to_string(),
                        ..Project::default()
                    },
                    _ => s
                        .projects
                        .iter()
                        .find(|p| p.id == row)
                        .cloned()
                        .ok_or_else(|| fail(404, "没有这个 ONES 工程"))?,
                };
                p.name = setting(b, "name", &p.name);
                p.team_id = text(&b["teamId"]).into();
                p.project_id = text(&b["projectId"]).into();
                p.project_key = text(&b["projectKey"]).into();
                if p.team_id.is_empty() || p.project_id.is_empty() {
                    return Err(fail(400, "请填写团队 ID 和工程 ID"));
                }
                if s.auth == "apiKey" {
                    verify(h, s, &p.team_id, text(&s.auth(h).await?), "工程配置").await?
                }
                if let Some(old) = s.projects.iter_mut().find(|x| x.id == p.id) {
                    *old = p
                } else {
                    s.projects.push(p)
                }
            }
        }
        _ => return Err(fail(404, "未知操作")),
    }
    if name != "key" {
        state.save(h)?
    }
    if name != "active" {
        h.clear_caches()
    }
    if name == "remove-site" {
        auth::revoke(h, id).await?;
        for mcp in [false, true] {
            h.store(&record_key(id, mcp), Value::Null).await?
        }
    }
    status(h, &state).await
}
