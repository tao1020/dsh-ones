use super::*;

// Treat every supplied identifier as evidence, including duplicate aliases.
// Missing project evidence permits a read, never a mutation.
fn verify(v: &Value, id: &str, cfg: &Value) -> Result<bool> {
    let mismatch = || fail(409, "工作项或工程与请求不一致，请重新选择");
    let check = |fields: &[&Value], expected: &str| -> Result<bool> {
        let mut present = false;
        for x in fields {
            if !x.is_null() && *x != "" {
                if *x != expected {
                    return Err(mismatch());
                }
                present = true
            }
        }
        Ok(present)
    };
    if !check(&[&v["id"], &v["uuid"]], id)? {
        return Err(mismatch());
    }
    fn nested<'a>(fields: &mut Vec<&'a Value>, v: &'a Value) {
        if v.is_object() {
            fields.extend([&v["id"], &v["uuid"]])
        } else {
            fields.push(v)
        }
    }
    let mut projects = vec![
        &v["projectID"],
        &v["projectId"],
        &v["projectUUID"],
        &v["projectUuid"],
        &v["project_uuid"],
    ];
    nested(&mut projects, &v["project"]);
    nested(&mut projects, &v["field006"]);
    for row in arr(&v["fieldValues"]) {
        if first(row, &["fieldID", "fieldId", "id"]) == "field006" {
            nested(&mut projects, &row["value"])
        }
    }
    let mut teams = vec![
        &v["teamID"],
        &v["teamId"],
        &v["teamUUID"],
        &v["teamUuid"],
        &v["team_uuid"],
    ];
    nested(&mut teams, &v["team"]);
    check(&teams, text(&cfg["teamId"]))?;
    check(&projects, text(&cfg["projectId"]))
}
struct Issue<'a> {
    h: &'a Host,
    cfg: &'a Value,
    key: &'a str,
    id: &'a str,
}
impl Issue<'_> {
    async fn get(&self, tool: &str) -> Result<Value> {
        if self.cfg["auth"] == "mcp" {
            let mut res = self
                .h
                .tool(self.cfg, self.key, tool, json!({"issueID":self.id}))
                .await?;
            return Ok(if let Some(v) = res.get_mut("data") {
                v.take()
            } else {
                res
            });
        }
        let suffix = if tool == "get_list_of_issue_comments" {
            "/comments"
        } else {
            ""
        };
        let params: &[(&str, &str)] = if tool == "get_issue_executable_workflows" {
            &[("action", "executableWorkflow")]
        } else {
            &[]
        };
        self.h
            .rest(
                self.cfg,
                self.key,
                "GET",
                &path(
                    self.cfg,
                    &format!("/project/issues/{}{suffix}", self.id),
                    params,
                ),
                Value::Null,
            )
            .await
    }
    async fn extras(&self) -> Option<Value> {
        if self.cfg["auth"] == "mcp" {
            return None;
        }
        let sql=format!("SELECT uuid, display_id, field001 as title, field054.uuid as moduleUuid, field054.name as moduleName, field037.name as releaseName, field037.uuid as releaseUuid FROM issue WHERE uuid = '{}' LIMIT 0, 10",self.id);
        let data = self.h.query(self.cfg, self.key, &sql).await.ok()?;
        let result = rows(&data).find(|v| v["uuid"] == self.id).cloned();
        result
    }
    async fn detail(&self) -> Result<Value> {
        let (raw, comments, flows, extras, meta) = tokio::join!(
            self.get("get_issue_details"),
            self.get("get_list_of_issue_comments"),
            self.get("get_issue_executable_workflows"),
            self.extras(),
            query::meta(self.h, self.cfg, self.key)
        );
        let raw = raw?;
        let mut item = unwrap_item(&raw).clone();
        let verified = verify(&item, self.id, self.cfg)?;
        if let Some(mut extra) = extras {
            for k in ["field054", "field037"] {
                if let Some(v) = extra.get_mut(k) {
                    item[k] = v.take()
                }
            }
        }
        let mut unavailable = vec![];
        if comments.is_err() {
            unavailable.push("comments")
        }
        if flows.is_err() {
            unavailable.push("workflows")
        }
        let known = meta.unwrap_or_default();
        let issue = model::detail(&item, self.cfg, &known, verified);
        let comments = rows(&comments.unwrap_or_default())
            .filter_map(model::comment)
            .collect::<Vec<_>>();
        let mut statuses = HashMap::new();
        if let Some(types) = known["statusesByType"].as_object() {
            for row in types.values().flat_map(arr) {
                statuses.insert(text(&row["id"]), text(&row["name"]));
            }
        }
        let mut workflows = vec![];
        for w in rows(&flows.unwrap_or_default()) {
            let id = first(w, &["id", "uuid"]);
            if text(id).is_empty() {
                continue;
            }
            if self.cfg["auth"] == "mcp" {
                let label = |k: &str| {
                    let v = &w[k];
                    let value = if v.is_string() {
                        v
                    } else {
                        first(v, &["id", "uuid"])
                    };
                    let title = statuses
                        .get(text(value))
                        .copied()
                        .or(v["name"].as_str())
                        .or(w["name"].as_str())
                        .unwrap_or(text(value));
                    (sites::clean_id(value), title)
                };
                let (end_id, end_name) = label("end");
                workflows.push(
                    json!({"id":id,"name":w["name"],"startName":label("start").1,
                    "endName":end_name,"endId":end_id}),
                );
            } else {
                let end = first(&w["end_state"], &["uuid", "id"]);
                let start_name = text(&w["start_state"]["name"]);
                workflows.push(
                    json!({"id":id,"name":w["name"].as_str().unwrap_or(start_name),
                    "startName":start_name,"endName":text(&w["end_state"]["name"]),
                    "endId":sites::clean_id(if end.is_null(){&w["end"]}else{end})}),
                );
            }
        }
        Ok(
            json!({"issue":issue,"unavailable":unavailable,"comments":comments,"workflows":workflows}),
        )
    }
    async fn write(&self, name: &str, b: &Value) -> Result<Value> {
        let mcp = self.cfg["auth"] == "mcp";
        let mut suffix = format!("/project/issues/{}", self.id);
        let (tool, method, mut payload) = match name {
            "fields" => {
                let fields = b["fields"]
                    .as_object()
                    .ok_or_else(|| fail(400, "缺少要更新的字段"))?;
                if fields.is_empty() {
                    return Err(fail(400, "没有要更新的字段"));
                }
                if let Some(k) = fields
                    .keys()
                    .find(|k| !ASSESS.iter().any(|(key, _, _, _)| key == k))
                {
                    return Err(fail(400, format!("不支持的字段：{k}")));
                }
                let meta = query::meta(self.h, self.cfg, self.key).await?;
                let mut values = vec![];
                for (key, id, label, _) in ASSESS {
                    let Some(v) = fields.get(key) else { continue };
                    let field = &meta["customFields"][key];
                    if field.is_null() {
                        return Err(fail(400, format!("当前工程没有 {label} 字段")));
                    }
                    let allowed = |v: &Value| -> Result<String> {
                        let value = text(v);
                        if value.is_empty()
                            || !arr(&field["options"]).iter().any(|o| o["id"] == value)
                        {
                            return Err(fail(400, format!("{label} 选项无效")));
                        }
                        Ok(value.into())
                    };
                    let (kind, value) = match key {
                        "size" => (1, json!(allowed(v)?)),
                        "plannedDelivery" => {
                            let day = text(v);
                            let value = if v == "" {
                                Value::Null
                            } else {
                                let secs = model::date_seconds(day)
                                    .ok_or_else(|| fail(400, "计划交付日期格式应为 YYYY-MM-DD"))?;
                                if mcp {
                                    json!(day)
                                } else {
                                    json!(secs)
                                }
                            };
                            (2, value)
                        }
                        _ => {
                            let mut options = vec![];
                            for option in arr(v) {
                                let id = allowed(option)?;
                                if !options.contains(&id) {
                                    options.push(id)
                                }
                            }
                            if options.is_empty() {
                                return Err(fail(400, "CloudPlan 至少选择一个实例类型"));
                            }
                            (16, json!(options))
                        }
                    };
                    let mut entry = json!({"fieldID":id,"value":value});
                    if !mcp {
                        entry["type"] = json!(kind)
                    }
                    values.push(entry);
                }
                ("update_issue", "PUT", json!({"fieldValues":values}))
            }
            "comment" => {
                let msg = text(&b["text"]);
                if msg.is_empty() {
                    return Err(fail(400, "评论内容不能为空"));
                }
                if msg.encode_utf16().count() > 2000 {
                    return Err(fail(400, "评论最多 2000 字"));
                }
                let mut payload = json!({"text":msg});
                let reply = &b["repliedMessageID"];
                if !reply.is_null() && reply != "" {
                    let id = sites::clean_id(reply);
                    if id.is_empty() {
                        return Err(fail(400, "评论 id 无效"));
                    }
                    payload["repliedMessageID"] = json!(id)
                }
                suffix.push_str("/comments");
                ("post_issue_comment", "POST", payload)
            }
            "transition" => (
                "execute_issue_workflow",
                "POST",
                json!({"id":require_id(&b["workflowId"])?}),
            ),
            _ => return Err(fail(400, "未知操作")),
        };
        let raw = self.get("get_issue_details").await?;
        if !verify(unwrap_item(&raw), self.id, self.cfg)? {
            return Err(fail(409, "无法核实工作项归属，已阻止写入"));
        }
        sites::recheck(self.h, b, self.cfg).await?;
        let result = if mcp {
            payload["issueID"] = json!(self.id);
            self.h.tool(self.cfg, self.key, tool, payload).await
        } else {
            let params: &[(&str, &str)] = if name == "transition" {
                &[("action", "executeWorkflow")]
            } else {
                &[]
            };
            self.h
                .rest(
                    self.cfg,
                    self.key,
                    method,
                    &path(self.cfg, &suffix, params),
                    payload,
                )
                .await
        };
        match name {
            "transition" => match result {
                Ok(value) => Ok(json!({"ok":true,"result":value})),
                Err(e) => Ok(
                    json!({"ok":false,"error":e.message,"requiredFields":first(&e.payload,&["errorData","data"])["fields"]}),
                ),
            },
            "comment" => Ok(json!({"ok":true,"comment":result?})),
            _ => {
                result?;
                Ok(json!({"ok":true}))
            }
        }
    }
}
pub async fn route(h: &Host, name: &str, b: &Value) -> Result<Value> {
    let (cfg, key) = sites::project(h, b).await?;
    let req = Issue {
        h,
        cfg: &cfg,
        key: &key,
        id: require_id(&b["id"])?,
    };
    if name == "detail" {
        let detail = req.detail().await?;
        sites::recheck(h, b, &cfg).await?;
        Ok(detail)
    } else {
        req.write(name, b).await
    }
}
