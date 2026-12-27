use super::*;
use chrono::{DateTime, NaiveDate};
use serde::Serialize;
#[path = "rich.rs"]
mod rich;

pub fn many(v: &Value) -> &[Value] {
    match v {
        Value::Null => &[],
        Value::Array(a) => a,
        _ => std::slice::from_ref(v),
    }
}
fn name(v: &Value) -> &str {
    v.as_str()
        .unwrap_or_else(|| text(first(v, &["name", "title", "value"])))
}
fn field<'a>(v: &'a Value, k: &str, alias: &str, default: &str) -> &'a str {
    let s = text(first(&v[k], &[alias, "name"]));
    if s.is_empty() {
        name(&v[default])
    } else {
        s
    }
}
pub fn modules(v: &Value) -> impl Iterator<Item = (&str, &str)> {
    many(v).iter().filter_map(|m| {
        let id = text(first(m, &["moduleUuid", "uuid", "id"]));
        let name = text(first(m, &["moduleName", "name"]));
        (!id.is_empty() && !name.is_empty()).then_some((id, name))
    })
}
pub fn origin(cfg: &Value) -> String {
    let explicit = text(&cfg["webUrl"]).trim_end_matches('/');
    if !explicit.is_empty() {
        return explicit.into();
    }
    let Ok(mut url) = Url::parse(text(&cfg["baseUrl"])) else {
        return "https://ones.cn".into();
    };
    if let Some(host) = url
        .host_str()
        .and_then(|s| s.strip_prefix("sz."))
        .map(str::to_owned)
    {
        let _ = url.set_host(Some(&host));
    }
    url.origin().ascii_serialization()
}
pub fn link_prefix(cfg: &Value) -> String {
    format!(
        "{}/project/#/team/{}/task/",
        origin(cfg),
        encode(text(&cfg["teamId"]))
    )
}
fn number(v: &Value) -> i64 {
    v.as_i64()
        .or_else(|| text(v).parse().ok())
        .unwrap_or_default()
}

// Keep a typed row until serialization: no second JSON object tree per result.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub key: String,
    pub title: String,
    pub status_name: String,
    pub type_name: String,
    pub owner_name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub owner_id: String,
    pub priority_name: String,
    pub module_names: Vec<String>,
    pub release_names: Vec<String>,
    pub release_ids: Vec<String>,
    pub size_name: String,
    pub size_id: String,
    pub planned_delivery: String,
    pub cloud_plan_names: Vec<String>,
    pub cloud_plan_ids: Vec<String>,
    pub created_at: i64,
    pub connection_id: String,
    pub url: String,
}
pub fn summary(v: &Value, conn: &str, prefix: &str) -> Summary {
    let id = text(first(v, &["uuid", "id"]));
    let title = name(first(v, &["title", "field001"]));
    let created = first(v, &["field010", "created", "createTime"]);
    let mut time = number(created);
    if time == 0 {
        time = DateTime::parse_from_rfc3339(text(created))
            .map(|d| d.timestamp_millis())
            .unwrap_or(0)
    }
    if time > 100_000_000_000_000 {
        time /= 1000
    }
    let size = &v["2Ws1AFC3"];
    let mut plans: Vec<String> = many(&v["Gi7UTy9M"])
        .iter()
        .map(|e| e["cloudPlanName"].as_str().unwrap_or_else(|| name(e)))
        .filter(|x| !x.is_empty())
        .map(str::to_owned)
        .collect();
    if plans.is_empty() {
        plans = strings(&v["cloudPlanNames"])
    }
    let (release_ids, release_names) = many(first(v, &["field037", "publishVersion"]))
        .iter()
        .filter_map(|e| {
            let id = text(first(e, &["releaseUuid", "uuid", "id"]));
            let label = text(first(e, &["releaseName", "name"]));
            (!id.is_empty() && !label.is_empty()).then(|| (id.to_owned(), label.to_owned()))
        })
        .unzip();
    let owner = first(v, &["field004", "assignee", "owner"]);
    Summary {
        id: id.into(),
        key: text(first(
            v,
            &["display_id", "displayId", "humanReadableKey", "key"],
        ))
        .into(),
        title: if title.is_empty() {
            "(无标题)"
        } else {
            title
        }
        .into(),
        status_name: field(v, "field005", "status", "status").into(),
        type_name: field(
            v,
            "field007",
            "typeName",
            if v.get("issueType").is_some() {
                "issueType"
            } else {
                "type"
            },
        )
        .into(),
        owner_name: owner["assignee"]
            .as_str()
            .unwrap_or_else(|| name(owner))
            .into(),
        owner_id: text(first(owner, &["ownerUuid", "id", "uuid"])).into(),
        priority_name: field(v, "field012", "priority", "priority").into(),
        module_names: modules(first(v, &["field054", "projectModules"]))
            .map(|(_, n)| n.into())
            .collect(),
        release_names,
        release_ids,
        size_name: size["sizeName"]
            .as_str()
            .or(size.as_str())
            .unwrap_or_else(|| text(&v["sizeName"]))
            .into(),
        size_id: v["sizeId"].as_str().unwrap_or_else(|| text(size)).into(),
        planned_delivery: text(&v["plannedDelivery"]).chars().take(10).collect(),
        cloud_plan_names: plans,
        cloud_plan_ids: strings(&v["cloudPlanRaw"]),
        created_at: time,
        connection_id: conn.into(),
        url: if id.is_empty() {
            String::new()
        } else if sites::clean_id(&v["uuid"]) == id {
            format!("{prefix}{id}")
        } else {
            format!("{prefix}{}", encode(id))
        },
    }
}
pub fn date_seconds(s: &str) -> Option<i64> {
    if s.len() != 10 || s.as_bytes()[4] != b'-' || s.as_bytes()[7] != b'-' {
        return None;
    }
    let date = NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()?;
    Some(date.and_hms_opt(0, 0, 0)?.and_utc().timestamp() - 28800)
}
fn date(v: &Value) -> String {
    let s = text(v);
    if let Some(day) = s.get(..10).filter(|d| date_seconds(d).is_some()) {
        if s.len() == 10
            || DateTime::parse_from_rfc3339(s).is_ok()
            || s.parse::<chrono::NaiveDateTime>().is_ok()
            || chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").is_ok()
        {
            return day.into();
        }
        return String::new();
    }
    if !v.is_number() && (s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit())) {
        return String::new();
    }
    let t = number(v);
    let ms = if (100_000_001..=100_000_000_000).contains(&t) {
        t * 1000
    } else {
        t
    };
    DateTime::from_timestamp_millis(ms.saturating_add(28_800_000))
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}
fn assess(item: &Value, meta: &Value, out: &mut Value) {
    let values = arr(&item["fieldValues"]);
    let find = |key: &str| {
        values
            .iter()
            .rev()
            .find(|f| first(f, &["fieldID", "fieldId", "id"]) == key)
    };
    out["assessPresent"] = json!(ASSESS.iter().any(|(_, k, _, _)| find(k).is_some()));
    if out["assessPresent"] != true {
        return;
    }
    let option = |key: &str, id: &str| {
        arr(&meta["customFields"][key]["options"])
            .iter()
            .find(|o| o["id"] == id)
            .map(|o| o["name"].clone())
            .unwrap_or_else(|| json!(id))
    };
    let raw = |id: &str| find(id).and_then(|v| v.get("value"));
    let size = raw("2Ws1AFC3").map(text).unwrap_or_default();
    let day = raw("HCdVb4NJ");
    let planned = day.map(date).unwrap_or_default();
    let cloud = raw("Gi7UTy9M").unwrap_or(&Value::Null);
    let ids: Vec<_> = many(cloud)
        .iter()
        .map(|v| {
            v.as_str()
                .unwrap_or_else(|| text(first(v, &["uuid", "id"])))
        })
        .filter(|s| !s.is_empty())
        .collect();
    out["assessKnown"] = json!({"size":!size.is_empty(),"plannedDelivery":day.is_some_and(|d|d.is_null()||d==""||!planned.is_empty()),"cloudPlan":if cloud.is_array(){ids.len()==arr(cloud).len()}else{!ids.is_empty()}});
    out["sizeId"] = json!(size);
    out["sizeName"] = option("size", size);
    out["plannedDelivery"] = json!(planned);
    out["cloudPlanIds"] = json!(ids);
    out["cloudPlanNames"] = Value::Array(ids.iter().map(|id| option("cloudPlan", id)).collect());
}
pub fn detail(item: &Value, cfg: &Value, meta: &Value, verified: bool) -> Value {
    let mut out = json!(summary(item, text(&cfg["ref"]), &link_prefix(cfg)));
    assess(item, meta, &mut out);
    let html = text(first(item, &["description", "field016"]));
    let (rich, images) = rich::sanitize(html, text(&out["id"]), cfg);
    let plain = text(first(item, &["descriptionText", "description_text"]));
    let status = [
        first(&item["status"], &["uuid", "id"]),
        first(item, &["statusId", "statusID"]),
        first(&item["field005"], &["uuid", "id"]),
    ]
    .into_iter()
    .find(|v| !v.is_null())
    .unwrap_or(&Value::Null);
    out["statusId"] = json!(sites::clean_id(status));
    out["identityVerified"] = json!(verified);
    out["cacheScope"] = cfg["cacheScope"].clone();
    out["description"] = json!(if plain.is_empty() {
        rich::plain(html)
    } else {
        plain.into()
    });
    out["descriptionHtml"] = Value::String(rich);
    out["hasImage"] = json!(images);
    out
}
pub fn comment(v: &Value) -> Option<Value> {
    let raw = number(first(v, &["createTime", "created", "create_time"]));
    let time = match raw {
        0..=100_000_000_000 => raw * 1000,
        100_000_000_000_001.. => raw / 1000,
        _ => raw.max(0),
    };
    let body = rich::plain(text(first(v, &["text", "description", "field016"])));
    if body.is_empty() || body == "该评论已删除" {
        return None;
    }
    Some(
        json!({"id":first(v,&["uuid","id"]),"author":name(first(v,&["owner","field004","creator"])),"text":body,"createdAt":time,"repliedMessageID":text(first(v,&["repliedMessageID","replied_message_id"]))}),
    )
}
