use super::*;
use futures::{stream, StreamExt};
use model::Summary;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

async fn mcp_metadata(h: &Host, cfg: &Value, key: &str, tool: &str) -> Result<Value> {
    let mut args = json!({"projectID":cfg["projectId"]});
    let mut result = vec![];
    let mut seen = BTreeSet::new();
    loop {
        let page = h.tool(cfg, key, tool, args.clone()).await?;
        let data = page.get("data").unwrap_or(&page);
        let entries = data
            .get("issueTypes")
            .or_else(|| data.get("fields"))
            .unwrap_or(data);
        result.extend(rows(entries).cloned());
        let info = data.get("pageInfo").unwrap_or(&page["pageInfo"]);
        if info["hasNextPage"] != true {
            return Ok(Value::Array(result));
        }
        let cursor = &info["endCursor"];
        let next = match cursor.as_u64().or_else(|| text(cursor).parse().ok()) {
            Some(n) => n.checked_add(1).map(|n| n.to_string()).unwrap_or_default(),
            None => text(cursor).to_owned(),
        };
        if next.is_empty() || seen.len() >= 100 || !seen.insert(next.clone()) {
            return Err(fail(502, format!("{tool} 返回了无效的分页游标或页数过多")));
        }
        args["cursor"] = json!(next);
    }
}

pub async fn meta(h: &Host, cfg: &Value, key: &str) -> Result<Value> {
    let scope = text(&cfg["cacheScope"]);
    if let Some(v) = h.cached("meta", scope) {
        return Ok(v);
    }
    let configured = strings(&cfg["issueTypeIds"]);
    let mcp = cfg["auth"] == "mcp";
    let read = |tool: &'static str, suffix: &'static str| async move {
        if mcp && tool != "get_issue_status" {
            mcp_metadata(h, cfg, key, tool).await
        } else if mcp {
            h.tool(cfg, key, tool, json!({"projectID":cfg["projectId"]}))
                .await
        } else {
            h.rest(cfg, key, "GET", &path(cfg, suffix, &[]), Value::Null)
                .await
        }
    };
    let (types, fields) = tokio::join!(
        read("get_issue_types", "/project/issueTypes"),
        read("get_issue_fields", "/project/issueFields")
    );
    let types = match types {
        Ok(t) => t,
        Err(e) if mcp => return Err(e),
        Err(_) => json!(configured
            .iter()
            .map(|id| json!({"id":id,"name":id}))
            .collect::<Vec<_>>()),
    };
    let mut selected = vec![];
    for t in rows(types.get("issueTypes").unwrap_or(&types)) {
        let id = text(first(t, &["id", "uuid"]));
        if id.is_empty() || (!configured.is_empty() && !configured.iter().any(|x| x == id)) {
            continue;
        }
        selected.push(if mcp {
            json!({"id":id,"name":t["name"].as_str().unwrap_or(id)})
        } else {
            t.clone()
        });
    }
    let mut statuses = json!({});
    let map_status = |v: Value| {
        Value::Array(
            rows(&v)
                .filter_map(|s| {
                    let id = text(first(s, &["uuid", "id"]));
                    (!id.is_empty()).then(|| json!({"id":id,"name":s["name"]}))
                })
                .collect(),
        )
    };
    if mcp {
        let common = map_status(read("get_issue_status", "").await.unwrap_or_default());
        for t in &selected {
            statuses[text(&t["id"])] = common.clone()
        }
    } else {
        let mut results = stream::iter(
            selected
                .iter()
                .map(|t| async move {
                    let id = text(&t["id"]);
                    let url = path(cfg, "/project/issueStatuses", &[("issueTypeID", id)]);
                    (
                        id,
                        map_status(
                            h.rest(cfg, key, "GET", &url, Value::Null)
                                .await
                                .unwrap_or_default(),
                        ),
                    )
                })
                .collect::<Vec<_>>(),
        )
        .buffer_unordered(6);
        while let Some((id, values)) = results.next().await {
            statuses[id] = values
        }
    }
    let mut custom = json!({});
    for f in rows(&fields?) {
        let Some((k, id, label, kind)) = ASSESS
            .iter()
            .find(|(_, id, _, _)| first(f, &["uuid", "id"]) == *id)
        else {
            continue;
        };
        let opts = arr(&f["options"])
            .iter()
            .filter_map(|o| {
                let id = text(first(o, &["uuid", "id"]));
                let name = text(first(o, &["value", "name"]));
                (!id.is_empty() && !name.is_empty()).then(|| json!({"id":id,"name":name}))
            })
            .collect::<Vec<_>>();
        custom[*k] = json!({"key":k,"id":id,"name":f["name"].as_str().unwrap_or(label),"kind":kind,"options":opts});
    }
    let data = json!({"types":selected,"statusesByType":statuses,"customFields":custom,"terminal":["Done","CANCELED"],"fetchedAt":now()});
    h.cache("meta", scope, &data);
    Ok(data)
}

#[derive(Default)]
struct Counts(BTreeMap<String, (String, usize)>);
impl Counts {
    fn add(&mut self, id: &str, name: &str) {
        let id = if id.is_empty() { name } else { id };
        if id.is_empty() {
            return;
        }
        self.0
            .entry(id.into())
            .or_insert_with(|| (if name.is_empty() { id } else { name }.into(), 0))
            .1 += 1
    }
    fn options(self) -> Value {
        let mut v = self.0.into_iter().collect::<Vec<_>>();
        v.sort_by(|(_, a), (_, b)| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        Value::Array(
            v.into_iter()
                .map(|(id, (name, count))| json!({"id":id,"name":name,"count":count}))
                .collect(),
        )
    }
}
async fn facets(h: &Host, cfg: &Value, key: &str) -> Result<Value> {
    let scope = text(&cfg["cacheScope"]);
    if let Some(v) = h.cached("facet", scope) {
        return Ok(v);
    }
    let sql=format!("SELECT field001 as title, display_id, field004.uuid as ownerUuid, field004.name as assignee, field003.uuid as creatorUuid, field003.name as creatorName, field005.name as status, field054.uuid as moduleUuid, field054.name as moduleName FROM issue WHERE uid(field006) = uid('{}') ORDER BY field010 DESC LIMIT 0, 1000",escape(text(&cfg["projectId"])));
    let data = h.query(cfg, key, &sql).await?;
    let mut owners = Counts::default();
    let mut modules = Counts::default();
    let mut creators = json!({});
    let mut statuses = BTreeSet::new();
    for v in rows(&data) {
        let c = &v["field003"];
        let id = text(&c["creatorUuid"]);
        if !id.is_empty() && !text(&c["creatorName"]).is_empty() {
            creators[id] = c["creatorName"].clone()
        }
        let s = text(&v["field005"]["status"]);
        if !s.is_empty() {
            statuses.insert(s);
        }
        owners.add(
            text(&v["field004"]["ownerUuid"]),
            text(&v["field004"]["assignee"]),
        );
        for (id, name) in model::modules(&v["field054"]) {
            modules.add(id, name)
        }
    }
    let value = json!({"owners":owners.options(),"modules":modules.options(),"statuses":statuses,"creators":creators});
    h.cache("facet", scope, &value);
    Ok(value)
}
const SELECT:&str="SELECT uuid, display_id, field001 as title, field005.name as status, field004.name as assignee, field004.uuid as ownerUuid, field007.name as typeName, field012.name as priority, field010 as created, field054.uuid as moduleUuid, field054.name as moduleName, ";
const CUSTOM:&str="2Ws1AFC3.name as sizeName, 2Ws1AFC3 as sizeId, TODATE(HCdVb4NJ, 'YYYY-MM-DD') as plannedDelivery, Gi7UTy9M.name as cloudPlanName, Gi7UTy9M as cloudPlanRaw, ";
fn sql(cfg: &Value, b: &Value, kind: &str, statuses: &[String], assess: bool) -> String {
    let mut parts = vec![format!(
        "uid(field006) = uid('{}')",
        escape(text(&cfg["projectId"]))
    )];
    if !kind.is_empty() {
        parts.push(format!("uid(field007) = uid('{}')", escape(kind)))
    }
    fn ids(out: &mut Vec<String>, k: &str, v: &[String]) {
        if !v.is_empty() {
            let set = v
                .iter()
                .map(|s| format!("uid('{}')", escape(s)))
                .collect::<Vec<_>>()
                .join(", ");
            out.push(format!("uid({k}) IN ({set})"))
        }
    }
    ids(&mut parts, "field005", statuses);
    ids(&mut parts, "field054", &strings(&b["modules"]));
    for (k, op) in [("createdFrom", ">="), ("createdTo", "<=")] {
        if let Some(n) = b[k].as_f64() {
            parts.push(format!("field010 {op} {}", n as i64))
        }
    }
    let mut owners = strings(&b["owners"]);
    if owners.is_empty() && !text(&b["owner"]).is_empty() {
        owners.push(text(&b["owner"]).into())
    }
    ids(&mut parts, "field004", &owners);
    match text(&b["mine"]) {
        "assignee" => parts.push("uid(field004) = currentUser()".into()),
        "creator" => parts.push("uid(field003) = currentUser()".into()),
        "others" => parts.push("uid(field003) != currentUser()".into()),
        _ => (),
    }
    ids(&mut parts, "field003", &strings(&b["creatorIds"]));
    let kw = text(&b["keyword"]);
    if !kw.is_empty() {
        parts.push(format!("field001 ~ '{}'", escape(kw)))
    }
    format!("{SELECT}{}field037.name as releaseName, field037.uuid as releaseUuid FROM issue WHERE {} ORDER BY field010 DESC LIMIT 1000, 1000",if assess{CUSTOM}else{""},parts.join(" AND "))
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    items: Vec<Summary>,
    owners: Value,
    modules: Value,
    warnings: Vec<String>,
    query: String,
    fetched_at: i64,
}
struct List<'a> {
    h: &'a Host,
    cfg: &'a Value,
    key: &'a str,
    b: &'a Value,
    prefix: String,
    wanted: Vec<String>,
}
impl<'a> List<'a> {
    fn new(h: &'a Host, cfg: &'a Value, key: &'a str, b: &'a Value) -> Self {
        Self {
            h,
            cfg,
            key,
            b,
            prefix: model::link_prefix(cfg),
            wanted: strings(&b["statuses"])
                .into_iter()
                .map(|s| s.to_lowercase())
                .collect(),
        }
    }
    async fn page(&self, kind: &str, ids: Vec<String>) -> Page {
        let mut page = Page::default();
        let mut statuses = ids.as_slice();
        let mut custom = true;
        loop {
            let q = sql(self.cfg, self.b, kind, statuses, custom);
            if !page.query.is_empty() {
                page.query.push_str("; ")
            }
            page.query.push_str(&q);
            match self.h.query(self.cfg, self.key, &q).await {
                Ok(data) => {
                    for v in rows(&data) {
                        let row = model::summary(v, text(&self.cfg["ref"]), &self.prefix);
                        if if self.wanted.is_empty() {
                            self.b["includeClosed"] == true
                                || !matches!(row.status_name.as_str(), "Done" | "CANCELED")
                        } else {
                            self.wanted.contains(&row.status_name.to_lowercase())
                        } {
                            page.items.push(row)
                        }
                    }
                    break;
                }
                Err(e) => {
                    let message = format!("{} {}", e.message, e.payload).to_ascii_lowercase();
                    if custom
                        && (message.contains("invalidfield")
                            || message.contains("notfound.workitem.field"))
                    {
                        custom = false;
                        continue;
                    }
                    if statuses.is_empty() {
                        page.warnings.push(format!("查询失败：{}", e.message));
                        break;
                    }
                    page.warnings
                        .push(format!("状态筛选回退到本地过滤：{}", e.message));
                    statuses = &[];
                }
            }
        }
        page
    }
    async fn run(&self) -> Page {
        let mut page = Page::default();
        let mut kinds = strings(&self.b["types"]);
        if kinds.is_empty() {
            kinds = strings(&self.cfg["issueTypeIds"])
        }
        let known = if kinds.is_empty() || !self.wanted.is_empty() {
            meta(self.h, self.cfg, self.key).await.unwrap_or_default()
        } else {
            Value::Null
        };
        if kinds.is_empty() {
            kinds = arr(&known["types"])
                .iter()
                .map(|t| text(&t["id"]).into())
                .collect();
            if kinds.is_empty() {
                if self.cfg["auth"] == "mcp" {
                    kinds.push(String::new())
                } else {
                    page.warnings
                        .push("没有可查询的工作项类型，请检查 issueTypeIds 或工程配置".into())
                }
            }
        }
        let mut any = false;
        let mut results = stream::iter(
            kinds
                .iter()
                .map(|kind| {
                    let ids = arr(&known["statusesByType"][kind])
                        .iter()
                        .filter(|s| self.wanted.contains(&text(&s["name"]).to_lowercase()))
                        .map(|s| text(&s["id"]).into())
                        .collect::<Vec<_>>();
                    any |= !ids.is_empty();
                    self.page(kind, ids)
                })
                .collect::<Vec<_>>(),
        )
        .buffered(6);
        while let Some(mut data) = results.next().await {
            page.items.append(&mut data.items);
            page.warnings.append(&mut data.warnings);
            if !page.query.is_empty() {
                page.query.push_str("; ")
            }
            page.query.push_str(&data.query)
        }
        drop(results);
        if !any && !self.wanted.is_empty() && !kinds.iter().any(String::is_empty) {
            page.warnings
                .push("状态名没有匹配到状态 ID，已改为本地过滤".into())
        }
        page.items.sort_by_key(|s| std::cmp::Reverse(s.created_at));
        page.fetched_at = now();
        page
    }
}
async fn reference(h: &Host, b: &Value, cfg: &Value, key: &str) -> Result<Value> {
    let query = text(&b["query"])
        .chars()
        .take(100)
        .collect::<String>()
        .to_lowercase();
    let by_key = query.split_once('-').is_some_and(|(l, r)| {
        l.starts_with(|c: char| c.is_ascii_alphabetic())
            && l.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
            && r.bytes().all(|c| c.is_ascii_digit())
    });
    let args = json!({"keyword":if by_key{""}else{&query},"includeClosed":true});
    let mut page = List::new(h, cfg, key, &args).run().await;
    sites::recheck(h, b, cfg).await?;
    if page.items.is_empty() && !page.warnings.is_empty() {
        return Err(fail(502, "ONES 工作项查询失败"));
    }
    page.items.retain(|i| {
        !i.id.is_empty()
            && (query.is_empty()
                || i.key.to_lowercase().contains(&query)
                || i.title.to_lowercase().contains(&query))
    });
    page.items
        .sort_by_key(|i| !i.key.eq_ignore_ascii_case(&query));
    let label = text(first(cfg, &["name", "projectKey", "projectId"]));
    let items = page.items.iter().take(20).map(|i| json!({
        "ref":format!("dsh-ones:{}:{}",i.connection_id,i.id), "id":i.id,"key":i.key,
        "title":i.title,"statusName":i.status_name,"ownerName":i.owner_name,
        "moduleNames":i.module_names,"url":i.url,"connectionId":i.connection_id,"projectName":label
    })).collect::<Vec<_>>();
    Ok(json!({"items":items,"project":{"ref":cfg["ref"],"name":label},"fetchedAt":now()}))
}
// Keep rows typed through the final serialization, even in multi-project mode.
#[derive(Serialize)]
struct Group {
    #[serde(flatten)]
    header: Value,
    items: Vec<Summary>,
    warnings: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Aggregate<'a> {
    groups: Vec<Group>,
    mine: &'a str,
    keyword: &'a str,
    creators: Vec<Value>,
    statuses: BTreeSet<String>,
    fetched_at: i64,
}

async fn group<'a>(
    h: &Host,
    b: &Value,
    mine: &str,
    selected: &[String],
    s: &'a sites::Site,
    p: &sites::Project,
) -> (Group, Value, String, &'a str) {
    let id = format!("{}:{}", s.id, p.id);
    let prefix = format!("{}:{}:", s.id, p.team_id);
    let mut header = json!({
        "id":id,"connectionId":p.id,"name":p.name,"label":s.label(p),"baseUrl":s.base_url,
        "webUrl":model::origin(&s.cfg(p)),"teamId":p.team_id,"projectId":p.project_id,
        "projectKey":p.project_key,"error":null
    });
    let expected = b.get("cacheScopes").map(|map| &map[&id]);
    let result = async {
        let (cfg, key) = s.connection(h, p, expected).await?;
        let creators = selected
            .iter()
            .filter_map(|v| v.strip_prefix(&prefix))
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>();
        let skip = !selected.is_empty() && creators.is_empty();
        let args = json!({
            "mine":mine,"creatorIds":creators,"types":b["types"],"statuses":b["statuses"],
            "includeClosed":b["includeClosed"],"keyword":b["keyword"],
            "createdFrom":b["createdFrom"],"createdTo":b["createdTo"]
        });
        let list = async {
            if skip {
                Page::default()
            } else {
                List::new(h, &cfg, &key, &args).run().await
            }
        };
        let (mut page, options) = tokio::join!(list, facets(h, &cfg, &key));
        sites::recheck(h, &json!({"connectionId":id}), &cfg).await?;
        header["cacheScope"] = cfg["cacheScope"].clone();
        header["fetchedAt"] = json!(page.fetched_at);
        let facet = options.unwrap_or_else(|e| {
            page.warnings
                .push(format!("筛选选项加载失败：{}", e.message));
            Value::Null
        });
        Ok::<_, Error>((page, facet))
    }
    .await;
    let (page, facet) = result.unwrap_or_else(|e| {
        header["error"] = json!(e.message);
        (Page::default(), Value::Null)
    });
    let site = if s.name.is_empty() {
        &s.base_url
    } else {
        &s.name
    };
    (
        Group {
            header,
            items: page.items,
            warnings: page.warnings,
        },
        facet,
        prefix,
        site,
    )
}

pub async fn aggregate(h: &Host, b: &Value) -> Result<Reply> {
    let state = sites::read(h)?;
    let mine = match text(&b["mine"]) {
        m @ ("all" | "creator" | "others") => m,
        _ => "assignee",
    };
    let selected = strings(&b["creators"]);
    let projects = state
        .sites
        .iter()
        .flat_map(|s| s.projects.iter().map(move |p| (s, p)));
    let jobs = projects
        .map(|(s, p)| group(h, b, mine, &selected, s, p))
        .collect::<Vec<_>>();
    let mut pending = stream::iter(jobs).buffered(4);
    let mut groups = vec![];
    let mut statuses = BTreeSet::from_iter(strings(&b["statuses"]));
    let mut options = BTreeMap::new();
    while let Some((group, facet, prefix, site)) = pending.next().await {
        statuses.extend(strings(&facet["statuses"]));
        for i in &group.items {
            if !i.status_name.is_empty() && !statuses.contains(&i.status_name) {
                statuses.insert(i.status_name.clone());
            }
        }
        if let Some(cs) = facet["creators"].as_object() {
            for (id, name) in cs {
                options.insert(format!("{prefix}{id}"), (text(name).to_owned(), site));
            }
        }
        groups.push(group)
    }
    let mut count = HashMap::new();
    for (name, _) in options.values() {
        *count.entry(name).or_insert(0) += 1;
    }
    let mut creators = options
        .iter()
        .map(|(id, (n, site))| {
            let name = if count[n] > 1 {
                format!("{n} · {site}")
            } else {
                n.to_owned()
            };
            json!({"id":id, "name":name})
        })
        .collect::<Vec<_>>();
    creators.sort_by(|a, b| text(&a["name"]).cmp(text(&b["name"])));
    reply(&Aggregate {
        groups,
        mine,
        keyword: text(&b["keyword"]),
        creators,
        statuses,
        fetched_at: now(),
    })
}
pub async fn route(h: &Host, name: &str, b: &Value) -> Result<Value> {
    let (cfg, key) = sites::project(h, b).await?;
    if name == "reference/search" {
        reference(h, b, &cfg, &key).await
    } else {
        let data = meta(h, &cfg, &key).await?;
        sites::recheck(h, b, &cfg).await?;
        Ok(data)
    }
}
pub async fn list(h: &Host, b: &Value) -> Result<Reply> {
    let (cfg, key) = sites::project(h, b).await?;
    let list = List::new(h, &cfg, &key, b);
    let (mut page, facet) = tokio::join!(list.run(), facets(h, &cfg, &key));
    match facet {
        Ok(mut f) => {
            page.owners = f["owners"].take();
            page.modules = f["modules"].take()
        }
        Err(e) => {
            page.warnings
                .push(format!("筛选选项加载失败：{}", e.message));
            let mut owners = Counts::default();
            for i in &page.items {
                owners.add(&i.owner_id, &i.owner_name)
            }
            page.owners = owners.options();
            page.modules = json!([])
        }
    }
    sites::recheck(h, b, &cfg).await?;
    reply(&page)
}
fn reply(value: &impl Serialize) -> Result<Reply> {
    let data = serde_json::to_vec(value).map_err(|_| fail(500, "列表序列化失败"))?;
    Ok(Reply {
        status: 200,
        content_type: "application/json; charset=utf-8".into(),
        data: data.into(),
    })
}
