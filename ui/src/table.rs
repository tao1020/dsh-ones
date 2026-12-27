use super::*;
use panel::Panel;

#[derive(Default)]
pub struct Index {
    order: Vec<usize>,
    assess: bool,
}
fn group(p: &Panel, n: usize) -> &V {
    if p.agg {
        &p.data["groups"][n]
    } else {
        &p.data
    }
}
fn index(g: &V, order: &str) -> Index {
    let rows = arr(&g["items"]);
    let assess = rows.iter().any(|r| {
        !s(&r["sizeName"]).is_empty()
            || !s(&r["plannedDelivery"]).is_empty()
            || !arr(&r["cloudPlanNames"]).is_empty()
    });
    let mut ids: Vec<usize> = (0..rows.len()).collect();
    match order {
        "due" => ids.sort_by_key(|&i| {
            let d = s(&rows[i]["plannedDelivery"]);
            (d.is_empty(), d)
        }),
        "oldest" | "newest" => ids.sort_by_key(|&i| {
            let t = rows[i]["createdAt"].as_i64().unwrap_or(0);
            (
                t == 0,
                if order == "newest" {
                    t.saturating_neg()
                } else {
                    t
                },
            )
        }),
        _ => (),
    }
    Index { order: ids, assess }
}
pub fn rebuild(p: &mut Panel) {
    p.revision = p.revision.wrapping_add(1);
    p.indices = if p.agg {
        arr(&p.data["groups"])
            .iter()
            .map(|g| index(g, &p.order))
            .collect()
    } else {
        vec![index(&p.data, &p.order)]
    };
}
pub fn count(p: &Panel) -> usize {
    p.indices.iter().map(|g| g.order.len()).sum()
}
fn head(assess: bool) -> V {
    let mut cells = vec![
        span("dso-key", txt("colKey")),
        span("dso-title", txt("colTitle")),
        span("dso-col-status dso-col-head", txt("colStatus")),
    ];
    if assess {
        for key in ["colSize", "colPlannedDelivery", "colCloudPlan"] {
            cells.push(span("dso-col dso-assess-cell", txt(key)))
        }
    }
    for (k, c) in [
        ("colRelease", "release"),
        ("colOwner", "owner"),
        ("colCreated", "date"),
    ] {
        cells.push(span(&format!("dso-col dso-col-{c}"), txt(k)))
    }
    div(
        if assess {
            "dso-thead dso-assess"
        } else {
            "dso-thead"
        },
        cells,
    )
}
fn row(r: &V, cid: &str, assess: bool) -> V {
    let mut title = vec![span("dso-title-text", json!(s(&r["title"])))];
    title.extend(
        arr(&r["moduleNames"])
            .iter()
            .map(|v| span("dso-tag", json!(s(v)))),
    );
    let mut cells = vec![
        span("dso-key", json!(s(&r["key"]))),
        el("span", json!({"className":"dso-title"}), title),
        span("dso-col-status", pill(s(&r["statusName"]))),
    ];
    if assess {
        let cloud = arr(&r["cloudPlanNames"])
            .iter()
            .map(s)
            .collect::<Vec<_>>()
            .join(" / ");
        for x in [s(&r["sizeName"]), s(&r["plannedDelivery"]), &cloud] {
            cells.push(el(
                "span",
                json!({"className":"dso-col dso-assess-cell","title":x}),
                vec![json!(if x.is_empty() { "—" } else { x })],
            ))
        }
    }
    let rel = arr(&r["releaseNames"]);
    let mut labels = rel
        .iter()
        .take(2)
        .map(|v| span("dso-rel", json!(s(v).trim_start_matches("release-"))))
        .collect::<Vec<_>>();
    if rel.len() > 2 {
        labels.push(span(
            "dso-rel dso-rel-more",
            json!(format!("+{}", rel.len() - 2)),
        ))
    }
    cells.push(el("span",json!({"className":"dso-col dso-col-release","title":rel.iter().map(s).collect::<Vec<_>>().join("、")}),labels));
    cells.push(span("dso-col dso-col-owner", json!(s(&r["ownerName"]))));
    cells.push(span(
        "dso-col dso-col-date",
        json!(format_time(&r["createdAt"])),
    ));
    let id = s(&r["id"]);
    el(
        "div",
        json!({"className":if assess{"dso-row dso-assess"}else{"dso-row"},"role":"button","tabIndex":0,"key":id,"title":txt("rightTip"),"onKeyDown":["row.key",cid,id],"onClick":["row",cid,id],"onContextMenu":["row.menu",cid,id]}),
        cells,
    )
}
// Read-only page lookup. Never serialize the entire issue collection for a keystroke.
pub fn page(p: &Panel, a: &[V]) -> V {
    let n = a[1].as_u64().unwrap_or_default() as usize;
    let start = a[2].as_u64().unwrap_or_default() as usize;
    let Some(idx) = p.indices.get(n) else {
        return json!([]);
    };
    if a[3] != p.revision {
        return json!([]);
    }
    let g = group(p, n);
    let cid = if p.agg { s(&g["id"]) } else { p.active() };
    V::Array(
        idx.order
            .iter()
            .skip(start)
            .take(PAGE)
            .map(|&i| row(&g["items"][i], cid, idx.assess))
            .collect(),
    )
}
const PAGE: usize = 48;
fn body(p: &Panel, n: usize) -> V {
    let idx = &p.indices[n];
    el(
        if p.agg { "div" } else { "fragment" },
        if p.agg {
            json!({"className":"dso-agg-body"})
        } else {
            json!({})
        },
        vec![
            head(idx.assess),
            el(
                "rows",
                json!({"revision":p.revision,"group":n,"length":idx.order.len(),"step":PAGE,"label":txt("moreRows")}),
                vec![],
            ),
        ],
    )
}
fn warning(g: &V) -> V {
    let w = arr(&g["warnings"]);
    if w.is_empty() {
        V::Null
    } else {
        div(
            "dso-error",
            vec![json!(w.iter().map(s).collect::<Vec<_>>().join(" · "))],
        )
    }
}
pub fn view(p: &Panel) -> V {
    let empty = || {
        div(
            "dso-empty",
            vec![txt(if p.loading { "loading" } else { "empty" })],
        )
    };
    if !p.agg {
        return el(
            "div",
            json!({"key":"list","className":if p.loading && !p.cached {"dso-list dso-spin"}else{"dso-list"},"aria-busy":p.loading}),
            vec![
                warning(&p.data),
                if !p.loading && count(p) == 0 && !s(&p.data["query"]).is_empty() {
                    div("dso-query", vec![json!(s(&p.data["query"]))])
                } else {
                    V::Null
                },
                if count(p) == 0 { empty() } else { body(p, 0) },
            ],
        );
    }
    let mut groups = vec![];
    for (i, g) in arr(&p.data["groups"]).iter().enumerate() {
        let len = p.indices[i].order.len();
        let header = div(
            "dso-agg-head",
            vec![
                span(
                    "dso-agg-name",
                    json!(g["label"].as_str().unwrap_or(s(&g["id"]))),
                ),
                span("dso-agg-host", json!(s(&g["baseUrl"]))),
                span("dso-grow", V::Null),
                span("dso-agg-count", json!(format!("{len} {}", tr("items")))),
            ],
        );
        let content = if !s(&g["error"]).is_empty() {
            div(
                "dso-agg-error",
                vec![txt("aggFailed"), json!(s(&g["error"]))],
            )
        } else if len == 0 {
            div("dso-agg-empty", vec![txt("aggEmpty")])
        } else {
            body(p, i)
        };
        groups.push(el(
            "div",
            json!({"key":g["id"],"className":"dso-agg-group"}),
            vec![header, warning(g), content],
        ))
    }
    if groups.is_empty() {
        groups.push(empty())
    }
    el(
        "div",
        json!({"key":"aggregate","className":if p.loading {"dso-agg dso-spin"}else{"dso-agg"},"aria-busy":p.loading}),
        groups,
    )
}
pub fn item<'a>(p: &'a Panel, cid: &str, id: &str) -> Option<&'a V> {
    let g = if p.agg {
        arr(&p.data["groups"]).iter().find(|g| g["id"] == cid)?
    } else if cid == p.active() {
        &p.data
    } else {
        return None;
    };
    arr(&g["items"]).iter().find(|r| r["id"] == id)
}
pub fn menu(m: &V) -> V {
    if m.is_null() {
        return V::Null;
    }
    let i = &m["item"];
    let mut children = vec![div(
        "dso-menu-title",
        vec![json!(format!("{} · {}", s(&i["key"]), s(&i["title"])))],
    )];
    for (key, k) in [
        ("menuView", "view"),
        ("menuCopyRef", "ref"),
        ("menuCopyUrl", "url"),
        ("menuCopyKey", "key"),
        ("menuCopyTitle", "title"),
        ("menuOpenOnes", "open"),
    ] {
        let disabled = match k {
            "url" | "open" => s(&i["url"]).is_empty(),
            "key" | "title" => s(&i[k]).is_empty(),
            _ => false,
        };
        children.push(el("button",json!({"className":"dso-menu-item","type":"button","role":"menuitem","disabled":disabled,"onClick":["menu",k]}),vec![txt(key)]))
    }
    el(
        "fragment",
        json!({}),
        vec![
            el(
                "div",
                json!({"className":"dso-menu-backdrop","onClick":["menu","close"]}),
                vec![],
            ),
            el(
                "div",
                json!({"role":"menu","className":"dso-menu","style":m["style"],"onContextMenu":["prevent"]}),
                children,
            ),
        ],
    )
}
