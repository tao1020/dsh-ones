use super::panel::Panel;
use super::*;

pub fn defaults(agg: bool) -> V {
    let mut v = json!({"mine":"","statuses":[],"keyword":"","includeClosed":false,"range":{"preset":"all","from":"","to":""}});
    if agg {
        v["mine"] = json!("assignee");
        v["creators"] = json!([])
    } else {
        for k in ["types", "owners", "modules"] {
            v[k] = json!([])
        }
    }
    v
}
pub fn restored() -> V {
    let saved: V = serde_json::from_str(&cache::read(cache::FILTERS)).unwrap_or_default();
    let mut f = defaults(false);
    for k in ["statuses", "owners", "types", "modules"] {
        f[k] = V::Array(
            arr(&saved[k])
                .iter()
                .filter(|v| v.is_string())
                .cloned()
                .collect(),
        )
    }
    if arr(&f["owners"]).is_empty() && matches!(s(&saved["mine"]), "assignee" | "creator") {
        f["mine"] = saved["mine"].clone()
    }
    f["keyword"] = json!(s(&saved["keyword"]));
    f["includeClosed"] = json!(saved["includeClosed"] == true);
    let r = &saved["range"];
    if matches!(
        s(&r["preset"]),
        "all" | "3d" | "7d" | "30d" | "month" | "custom"
    ) {
        f["range"] = json!({"preset":r["preset"],"from":s(&r["from"]),"to":s(&r["to"])})
    }
    f
}
fn date(text: &str) -> Option<i32> {
    if text.len() != 10 || text.as_bytes()[4] != b'-' || text.as_bytes()[7] != b'-' {
        return None;
    }
    let day = text.replace('-', "").parse().ok()?;
    (unsafe { local_day(midnight(day, 0)) } == day).then_some(day)
}
pub fn request(p: &Panel) -> Option<V> {
    let mut b = p.current().clone();
    let r = b.as_object_mut()?.remove("range")?;
    let today = unsafe { local_day(clock()) };
    let set = |b: &mut V, k: &str, d: i32, n: i32| {
        b[k] = json!(unsafe { midnight(d, n) } as i64 - i64::from(k == "createdTo"))
    };
    match s(&r["preset"]) {
        "custom" => {
            if !s(&r["from"]).is_empty() {
                set(&mut b, "createdFrom", date(s(&r["from"]))?, 0)
            }
            if !s(&r["to"]).is_empty() {
                set(&mut b, "createdTo", date(s(&r["to"]))?, 1)
            }
            if let (Some(from), Some(to)) = (b["createdFrom"].as_i64(), b["createdTo"].as_i64()) {
                if from > to {
                    return None;
                }
            }
        }
        "month" => {
            let first = today / 100 * 100 + 1;
            set(&mut b, "createdFrom", first, 0);
            set(&mut b, "createdTo", first + 100, 0)
        }
        preset @ ("3d" | "7d" | "30d") => {
            set(
                &mut b,
                "createdFrom",
                today,
                match preset {
                    "3d" => -2,
                    "7d" => -6,
                    _ => -29,
                },
            );
            set(&mut b, "createdTo", today, 1)
        }
        _ => (),
    }
    if p.agg {
        b["cacheScopes"] = p.scopes.clone()
    } else {
        b["connectionId"] = json!(p.active());
        b["cacheScope"] = p.scopes[p.active()].clone()
    }
    Some(b)
}
pub fn toggle(value: &V, id: &V) -> V {
    let mut ids = arr(value).to_vec();
    if ids.contains(id) {
        ids.retain(|x| x != id)
    } else {
        ids.push(id.clone())
    }
    V::Array(ids)
}
pub fn update(p: &mut Panel, a: &[V], e: &V) {
    let k = s(&a[1]);
    let v = &e["value"];
    if k == "reset" {
        p.order.clear();
        table::rebuild(p);
        if p.agg {
            p.explicit = false;
            p.combined = defaults(true)
        } else {
            p.single = defaults(false)
        }
    } else if k == "scope" {
        p.explicit = true;
        p.combined["mine"] = a[2].clone()
    } else {
        let f = if p.agg {
            &mut p.combined
        } else {
            &mut p.single
        };
        match k {
            "from" | "to" | "preset" => f["range"][k] = v.clone(),
            "types" => f[k] = toggle(&f[k], &a[2]),
            "includeClosed" => f[k] = e["checked"].clone(),
            _ => f[k] = v.clone(),
        }
        if k == "owners" && !arr(v).is_empty() {
            f["mine"] = json!("")
        }
        if k == "mine" && !s(v).is_empty() {
            f["owners"] = json!([])
        }
        if p.agg && !p.explicit && matches!(k, "statuses" | "creators") && !arr(v).is_empty() {
            f["mine"] = json!("all")
        }
    }
    if !p.agg {
        cache::write(cache::FILTERS, &p.single.to_string())
    }
}
pub fn select(label: &str, value: &V, action: V, options: &[(&str, &str)]) -> V {
    el(
        "select",
        json!({"className":"dso-select","aria-label":txt(label),"value":value,"onChange":action}),
        options
            .iter()
            .map(|(v, k)| el("option", json!({"value":v}), vec![txt(k)]))
            .collect(),
    )
}
fn chip(on: bool, action: V, label: V) -> V {
    el(
        "button",
        json!({"className":"dso-chip","type":"button","data-on":if on{"1"}else{"0"},"aria-pressed":on,"onClick":action}),
        vec![label],
    )
}
fn names(values: &V) -> Vec<V> {
    arr(values)
        .iter()
        .map(|v| if v.is_string() { v } else { &v["name"] })
        .filter(|n| !s(n).is_empty())
        .map(|n| json!({"id":n,"name":n}))
        .collect()
}
pub fn view(p: &Panel) -> Vec<V> {
    let f = p.current();
    let r = &f["range"];
    let mut out = vec![];
    let mut fields = vec![];
    let picker = |id: &str, key: &str, groups: V| {
        multi(
            id,
            &tr(key),
            groups,
            &f[id],
            p.switching,
            json!(["filter", id]),
        )
    };
    if p.agg {
        for (id, k) in [
            ("assignee", "mine"),
            ("creator", "aggCreated"),
            ("others", "aggOthers"),
            ("all", "aggAll"),
        ] {
            fields.push(chip(
                f["mine"] == id,
                json!(["filter", "scope", id]),
                txt(k),
            ))
        }
        fields.push(picker(
            "statuses",
            "anyStatus",
            json!([{"options":names(&p.data["statuses"])}]),
        ));
        fields.push(picker(
            "creators",
            "aggCreator",
            json!([{"options":p.data["creators"]}]),
        ));
        fields.push(span("dso-meta", txt("aggHint")))
    } else {
        let mut groups = vec![];
        let mut chips = vec![];
        for kind in arr(&p.meta["types"]) {
            let id = &kind["id"];
            let on = arr(&f["types"]).is_empty() || arr(&f["types"]).contains(id);
            chips.push(chip(
                on,
                json!(["filter", "types", id]),
                json!(s(&kind["name"])),
            ));
            if on {
                groups.push(
                    json!({"label":kind["name"],"options":names(&p.meta["statusesByType"][s(id)])}),
                )
            }
        }
        out.push(div("dso-filters", chips));
        fields.push(picker("statuses", "anyStatus", V::Array(groups)));
        for (id, k) in [("owners", "anyOwner"), ("modules", "anyModule")] {
            fields.push(picker(id, k, json!([{"options":p.data[id]}])))
        }
        fields.push(select(
            "scopeAll",
            &f["mine"],
            json!(["filter", "mine"]),
            &[
                ("", "scopeAll"),
                ("assignee", "mine"),
                ("creator", "created"),
            ],
        ));
    }
    out.push(div("dso-filters", fields));
    let mut search = vec![
        el(
            "input",
            json!({"type":"search","className":"dso-search","aria-label":txt("search"),"placeholder":txt("search"),"value":f["keyword"],"onChange":["filter","keyword"]}),
            vec![],
        ),
        select(
            "timeAll",
            &r["preset"],
            json!(["filter", "preset"]),
            &[
                ("all", "timeAll"),
                ("3d", "last3"),
                ("7d", "last7"),
                ("30d", "last30"),
                ("month", "thisMonth"),
                ("custom", "timeCustom"),
            ],
        ),
    ];
    if r["preset"] == "custom" {
        for (id, k) in [("from", "dateFrom"), ("to", "dateTo")] {
            search.push(el("input",json!({"type":"date","className":"dso-date","aria-label":txt(k),"value":r[id],"onChange":["filter",id]}),vec![]))
        }
    }
    search.push(el("label",json!({"className":"dso-check"}),vec![el("input",json!({"type":"checkbox","checked":f["includeClosed"],"onChange":["filter","includeClosed"]}),vec![]),txt("includeClosed")]));
    search.push(select(
        "sort",
        &json!(p.order),
        json!(["order"]),
        &[
            ("", "originalOrder"),
            ("newest", "newest"),
            ("oldest", "oldest"),
            ("due", "due"),
        ],
    ));
    search.push(btn("resetFilters", json!(["filter", "reset"])));
    out.push(el(
        "div",
        json!({"role":"search","className":"dso-filters","aria-label":txt("search")}),
        search,
    ));
    out
}
