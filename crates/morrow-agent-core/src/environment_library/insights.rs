//! Derive a fresh view of the current documents. Never persist a second copy of a claim.
use super::{
    digest,
    entities::{compatible, extract, Entity, Kind},
    experience_keys::{action as action_key, condition as condition_key},
    valid_hash,
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

mod aliases;
mod links;
mod perspective;

#[derive(Debug, Serialize)]
pub struct Lesson {
    pub condition: String,
    pub action: String,
    pub sources: Vec<Support>,
}

#[derive(Debug, Serialize)]
pub struct Support {
    pub task: String,
    pub path: String,
    pub sha256: String,
}

#[derive(Debug, Serialize)]
pub struct Conflict {
    pub subject: String,
    pub field: String,
    pub paths: Vec<String>,
}

pub(super) struct Document<'a> {
    pub title: &'a str,
    pub path: &'a str,
    pub sha256: &'a str,
    pub status: &'a str,
    pub body: &'a str,
}

impl Document<'_> {
    fn content(&self) -> (&str, &str) {
        if self.status == "observed" {
            if let Some(parts) = self.body.rsplit_once("\n## Host receipt evidence\n") {
                return parts;
            }
        }
        (self.body, "")
    }
}

#[derive(Default)]
struct Case {
    task: Option<String>,
    condition: String,
    action: String,
    success: Option<bool>,
    outcome_offset: usize,
}

#[derive(Default)]
struct Profile {
    subject: Option<Entity>,
    labels: BTreeMap<Kind, Entity>,
    aliases: BTreeSet<String>,
    mentions: Vec<Entity>,
    facts: BTreeMap<String, String>,
    offsets: BTreeMap<String, usize>,
    line_start: usize,
    effective: Option<i64>,
    expires: Option<i64>,
    corrected: bool,
    withdrawn: bool,
    invalid: bool,
    case: Case,
}

fn norm(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").to_ascii_lowercase()
}

fn date(text: &str, end: bool) -> Option<i64> {
    if let Ok(t) = DateTime::parse_from_rfc3339(text) {
        return Some(t.timestamp_millis());
    }
    let day = NaiveDate::parse_from_str(text, "%Y-%m-%d").ok()?;
    let start = day.and_hms_opt(0, 0, 0)?.and_utc().timestamp_millis();
    Some(if end { start + 86_400_000 } else { start })
}

fn field(key: &str) -> Option<&str> {
    Some(match key {
        "恢复方式" | "恢复方法" | "恢复方案" | "恢复策略" | "recovery" | "recovery method" => {
            "恢复方式"
        }
        "端口" | "端口号" | "服务端口" | "port" => "端口",
        "地址" | "服务地址" | "address" | "endpoint" => "地址",
        "版本" | "当前版本" | "version" => "版本",
        "负责人" | "维护者" | "联系人" | "owner" | "maintainer" | "contact" => "负责人",
        "所属项目" | "隶属项目" | "归属项目" | "所在项目" | "belongs to" | "part of" => "所属项目",
        "部署在" | "所在设备" | "部署主机" | "运行于" | "运行主机" | "部署设备" | "hosted on" | "runs on" => {
            "部署主机"
        }
        "邮箱" | "电子邮箱" | "联系邮箱" | "email" | "e-mail" => "邮箱",
        "手机" | "电话" | "联系电话" | "phone" => "电话",
        "偏好" | "preference" => "偏好",
        "生日" | "出生日期" | "birthday" => "生日",
        "居住地" | "住址" | "现居" => "居住地",
        "关系" | "称谓" => "关系",
        "笔名" | "职业" => key,
        "默认语言" | "语言" | "language" => "语言",
        "分支" | "默认分支" | "branch" => "分支",
        _ => key.strip_prefix("事实.").or_else(|| key.strip_prefix("fact."))?,
    })
}

fn compact_value(s: &str) -> bool {
    !s.is_empty() && s.len() <= 192 && !s.chars().any(char::is_control)
}

fn assignment(line: &str) -> Option<(&str, &str)> {
    let (key, value) = line.split_once(['：', ':', '='])?;
    let key = key.trim_matches([' ', '*', '\t']);
    let value = value.trim_start_matches([' ', '*', '\t']).trim_end_matches(['。', '；', ';', ' ']);
    (!value.is_empty() && key.len() <= 64).then_some((key, value))
}

fn explicit_subject(kind: Kind, value: &str) -> Option<Entity> {
    let name = value.trim_matches(['@', ' ', '"', '“', '”', '`']);
    if name.is_empty() || name.len() > 64 || name.contains(['，', ',', '。', '：', ':']) {
        return None;
    }
    Some(Entity { kind, name: name.to_owned() })
}

fn reported_task(id: &str) -> Option<String> {
    let id = id.trim_start_matches('#');
    if id.is_empty() || id.len() > 96 || !id.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.')) {
        return None;
    }
    Some(digest(&format!("report:{}", norm(id))))
}

// An outcome must be stated by the source. A filename, read receipt or the
// assistant's completion status alone never constitutes a successful repair.
fn narrative(line: &str) -> Option<(&str, &str, bool)> {
    let sentence = line.trim_end_matches(['。', '.']);
    let (before, success) =
        [("后恢复正常", true), ("后已解决", true), ("后仍然失败", false), ("后仍失败", false), ("后未解决", false)]
            .into_iter()
            .find_map(|(end, result)| sentence.strip_suffix(end).map(|s| (s, result)))?;
    let (condition, action) =
        ["，使用", "，改用", "，采用", "，通过", ", 使用"].iter().find_map(|sep| before.split_once(sep))?;
    let condition = condition.split_once(['：', ':']).map_or(condition, |(_, s)| s);
    if !compact_value(condition.trim()) || !compact_value(action.trim()) {
        return None;
    }
    Some((condition.trim(), action.trim(), success))
}

fn host_task(data: &str) -> Option<String> {
    let value: serde_json::Value =
        serde_json::from_str(data.trim().strip_prefix("```json")?.trim().strip_suffix("```")?.trim()).ok()?;
    let hash = value["task_sha256"].as_str()?;
    if !valid_hash(hash) || value["source"] != "native_current_run" {
        return None;
    }
    let receipts = value["receipts"].as_array()?;
    receipts.iter().any(|r| r["is_error"] == false).then(|| hash.to_owned())
}

impl Profile {
    fn subjects(&self) -> impl Iterator<Item = &Entity> {
        self.labels.values().chain(self.subject.iter().filter(|_| self.labels.is_empty()))
    }

    fn add_fact(&mut self, key: &str, value: &str) {
        let v = value.trim().trim_end_matches(['。', '，', ',', ';', '；']);
        if !compact_value(v) || key.is_empty() || key.len() > 64 {
            return;
        }
        if self.facts.len() >= 32 {
            self.invalid = true;
            return;
        }
        self.offsets.entry(key.to_owned()).or_insert(self.line_start);
        if let Some(prev) = self.facts.insert(key.to_owned(), v.to_owned()) {
            if prev != v {
                self.invalid = true;
            }
        }
    }

    fn parse(doc: &Document<'_>) -> Self {
        let mut p = Self::default();
        let (text, proof) = doc.content();
        let title = extract(doc.title);
        let mut prose = String::with_capacity(text.len());
        let mut fenced = false;
        let mut tasks = BTreeSet::new();
        let mut local = title.len() <= 1;
        let mut started = false;
        let mut offset = 0;
        for raw in text.split_inclusive('\n') {
            p.line_start = offset;
            offset += raw.len();
            let line = raw.trim();
            if line.starts_with("```") {
                fenced = !fenced;
                local = false;
                continue;
            }
            if fenced || line.starts_with('>') || line.is_empty() {
                if started || !line.is_empty() {
                    local = false;
                }
                continue;
            }
            started |= !line.starts_with('#');
            let line = line.trim_start_matches(['-', '*', ' ', '#']);
            if line.ends_with(['?', '？']) || line.starts_with("例如") {
                local = false;
                continue;
            }
            if doc.status == "personal" && local && title.is_empty() && !raw.trim_start().starts_with('#') {
                perspective::assertion(line, &mut p);
            }
            let is_task = line.starts_with("任务 ") || line.starts_with("工单 ") || line.starts_with("Task ");
            if let Some((condition, action, success)) = narrative(line) {
                p.invalid |= p.case.success.is_some_and(|s| s != success)
                    || !p.case.condition.is_empty() && p.case.condition != condition
                    || !p.case.action.is_empty() && p.case.action != action;
                p.case.condition = condition.to_owned();
                p.case.action = action.to_owned();
                p.case.success = Some(success);
                p.case.outcome_offset = p.line_start;
            }
            // Personal task reports may name the work order in the Markdown heading.
            if let Some(rest) =
                line.strip_prefix("任务 ").or_else(|| line.strip_prefix("工单 ")).or_else(|| line.strip_prefix("Task "))
            {
                if let Some(id) = rest.split([' ', ':', '：', '，']).next().and_then(reported_task) {
                    tasks.insert(id);
                }
            }
            if !is_task
                && !["任务：", "任务:", "工单：", "工单:", "Run:", "Recorded:", "Task:", "Status:"]
                    .iter()
                    .any(|s| line.starts_with(*s))
            {
                prose.push_str(line);
                prose.push('\n');
            }
            if line.len() > 2048 {
                local = false;
                continue;
            }
            if let Some((key, value)) = assignment(line) {
                let key = norm(key);
                match key.as_str() {
                    "设备" | "主机" | "device" | "host" | "项目" | "仓库" | "project" | "repo" | "人员" | "姓名"
                    | "person" => {
                        let kind = match key.as_str() {
                            "设备" | "主机" | "device" | "host" => Kind::Device,
                            "项目" | "仓库" | "project" | "repo" => Kind::Project,
                            _ => Kind::Person,
                        };
                        let name = aliases::split_label(value, &mut p.aliases);
                        if let Some(entity) = explicit_subject(kind, name) {
                            p.invalid |= p.labels.get(&kind).is_some_and(|old| !compatible(old, &entity));
                            p.labels.insert(kind, entity);
                        } else {
                            p.invalid = true;
                        }
                    }
                    "别名" | "又名" | "曾用名" | "简称" | "昵称" | "alias" | "aliases" | "aka" | "also known as" => {
                        if matches!(norm(value).as_str(), "无" | "没有" | "无别名" | "none" | "暂无") {
                            p.add_fact("别名", "无");
                        } else {
                            aliases::collect(value, &mut p.aliases);
                        }
                    }
                    "生效" | "生效日期" | "生效时间" | "更新于" | "更新日期" | "日期" | "effective" | "date"
                    | "valid from" | "updated" => {
                        p.effective = date(value, false);
                        p.invalid |= p.effective.is_none();
                    }
                    "有效期至" | "有效至" | "失效时间" | "到期" | "expires" | "valid until" => {
                        p.expires = date(value, true);
                        p.invalid |= p.expires.is_none();
                    }
                    "状态" | "status" => match norm(value).as_str() {
                        "撤销" | "已撤销" | "已作废" | "失效" | "已失效" | "废弃" | "revoked" | "withdrawn"
                        | "expired" => p.withdrawn = true,
                        "更正" | "已更正" | "纠正" | "corrected" => p.corrected = true,
                        _ => {}
                    },
                    "经历编号" | "任务" | "工单" | "任务编号" | "task" | "task id" | "ticket" => {
                        if let Some(task) = reported_task(value) {
                            tasks.insert(task);
                        }
                    }
                    "条件" | "场景" | "问题" | "故障" | "症状" | "condition" | "symptom" | "problem" => {
                        p.invalid |= !p.case.condition.is_empty() && p.case.condition != value;
                        p.case.condition = value.to_owned()
                    }
                    "做法" | "措施" | "处理" | "处置" | "方案" | "解决办法" | "操作" | "action" | "resolution"
                    | "fix" => {
                        p.invalid |= !p.case.action.is_empty() && p.case.action != value;
                        p.case.action = value.to_owned()
                    }
                    "效果" | "结果" | "outcome" | "result" => {
                        let result = match norm(value).as_str() {
                            "有效" | "奏效" | "成功" | "恢复正常" | "已恢复" | "已解决" | "验证通过" | "通过"
                            | "成功恢复" | "success" | "resolved" | "passed" => Some(true),
                            "没用" | "没有奏效" | "失败" | "未解决" | "未恢复" | "无效" | "failed" | "failure"
                            | "unresolved" => Some(false),
                            _ => None,
                        };
                        p.invalid |= p.case.success.is_some() && p.case.success != result;
                        p.case.success = result;
                        p.case.outcome_offset = p.line_start;
                    }
                    _ => {
                        if let Some(field) = field(&key) {
                            p.add_fact(field, value);
                        }
                    }
                }
            }
            // Recognise simple assertions, but not questions, quoted examples or an inference from file mtimes.
            if !line.contains(['?', '？']) && !line.starts_with("例如") {
                for clause in line.split(['。', '；', ';', '\n']) {
                    if clause.is_empty() {
                        continue;
                    }
                    if assignment(clause).is_none() {
                        aliases::statement(clause, &mut p, &title, local);
                        links::assertion(clause, &mut p, &title, local);
                    }
                    for term in [
                        "恢复方式",
                        "恢复方法",
                        "恢复方案",
                        "默认语言",
                        "默认分支",
                        "端口",
                        "负责人",
                        "地址",
                        "版本",
                        "邮箱",
                    ] {
                        let Some((left, tail)) = clause.split_once(term) else { continue };
                        let subject = left.trim_end_matches('的');
                        let subject = ["更新失败后", "升级失败后", "安装失败后"]
                            .iter()
                            .find_map(|suffix| subject.strip_suffix(suffix))
                            .unwrap_or(subject);
                        if !links::own_clause(subject, &p, &title, local) {
                            continue;
                        }
                        let tail = tail.trim_start();
                        if let Some(value) = ["已改为", "改为", "调整为", "更新为", "更正为", "现在是", "为", "是"]
                            .iter()
                            .find_map(|op| tail.strip_prefix(op))
                        {
                            let value = value.split(['，', ',']).next().unwrap_or_default().trim();
                            if !["哪个", "什么", "多少", "谁"].iter().any(|s| value.starts_with(*s)) {
                                p.corrected |= clause.contains("更正")
                                    || tail.contains("改为")
                                    || tail.starts_with("调整为")
                                    || tail.starts_with("更新为");
                                p.add_fact(field(term).unwrap(), value);
                            }
                        }
                    }
                    if local {
                        if let Some(subject) = p.labels.values().next().or_else(|| title.first()) {
                            local = !extract(clause).iter().any(|actor| {
                                !compatible(actor, subject) && !p.labels.values().any(|label| compatible(actor, label))
                            });
                        }
                    }
                }
            }
            if !p.aliases.is_empty() {
                p.offsets.entry("别名".into()).or_insert(p.line_start);
            }
        }
        if !p.aliases.is_empty() {
            p.add_fact("别名", &p.aliases.iter().cloned().collect::<Vec<_>>().join(","));
        }
        p.mentions = extract(&prose);
        let title =
            if ["Task ", "任务 ", "工单 "].iter().any(|s| doc.title.starts_with(s)) { Vec::new() } else { title };
        let initial =
            title.first().or_else(|| p.mentions.iter().find(|e| e.kind != Kind::Named)).or_else(|| p.mentions.first());
        p.subject = p.labels.values().next().or(initial).cloned();
        if let Some(subject) = &mut p.subject {
            if subject.kind == Kind::Named {
                if let Some(typed) = p.mentions.iter().find(|e| e.kind != Kind::Named && compatible(e, subject)) {
                    subject.kind = typed.kind;
                }
            }
        }
        for e in title {
            if !p.mentions.iter().any(|m| compatible(m, &e)) {
                p.mentions.push(e)
            }
        }
        p.invalid |= tasks.len() > 1;
        p.case.task = match doc.status {
            "observed" => host_task(proof),
            "personal" => tasks.into_iter().next(),
            _ => None,
        };
        if p.case.action.is_empty() {
            p.case.action = p.facts.get("恢复方式").cloned().unwrap_or_default()
        }
        p
    }
}

// Determine lifecycle before applying query terms: a correction may deliberately
// omit every word from the previous value.
pub(super) struct View {
    pub visible: Vec<bool>,
    pub query: String,
    pub chain: Vec<(usize, usize)>,
    pub anchors: Vec<String>,
    pub lessons: Vec<Option<Lesson>>,
    pub counterexamples: Vec<Option<(usize, usize)>>,
    pub supporting_tasks: Vec<Option<usize>>,
    pub conflicts: Vec<Conflict>,
    pub unavailable: usize,
}

fn identity(e: &Entity) -> (Kind, String) {
    (e.kind, e.name.to_ascii_lowercase())
}

// Reuse names established in the current bank for unlabelled Chinese names and
// lower-case spellings. Never infer an entity from a coincidental ASCII prefix.
fn subjects_in(text: &str, profiles: &[Profile]) -> Vec<Entity> {
    let mut found = extract(text);
    if found.is_empty() {
        found.extend(super::entities::possessive(text));
    }
    if text.is_empty() {
        return found;
    }
    let mut words = BTreeSet::new();
    super::ranking::terms(text, |term, _| {
        if term.is_ascii() && term.len() <= 64 {
            words.insert(term.to_ascii_lowercase());
        }
    });
    for subject in profiles.iter().filter(|p| !p.invalid && !p.withdrawn).flat_map(Profile::subjects) {
        if found.len() >= 32 {
            break;
        }
        let name = &subject.name;
        if found.iter().any(|e| e.name.eq_ignore_ascii_case(name)) {
            continue;
        }
        let appears = if name.is_ascii() {
            words.contains(&name.to_ascii_lowercase())
        } else {
            subject.kind != Kind::Named && name.chars().count() >= 2 && text.contains(name)
        };
        if appears {
            found.push(Entity { kind: Kind::Named, name: name.clone() });
        }
    }
    found
}

fn in_scope(p: &Profile, scope: &[Entity]) -> bool {
    if scope.is_empty() {
        return true;
    }
    // Multiple names of the same type denote alternatives (e.g. a comparison).
    // Separate kinds must all be present. A scoped label beats a passing mention.
    for kind in [Kind::Device, Kind::Project, Kind::Person, Kind::Named] {
        let requested = scope.iter().filter(|e| e.kind == kind);
        if requested.clone().next().is_none() {
            continue;
        }
        let mut required = requested;
        if !required.any(|wanted| {
            if !p.labels.is_empty() && (kind == Kind::Named || p.labels.contains_key(&kind)) {
                return p.labels.values().any(|label| compatible(wanted, label));
            }
            if let Some(primary) = &p.subject {
                if compatible(wanted, primary) {
                    return true;
                }
                if primary.kind == wanted.kind || primary.name.eq_ignore_ascii_case(&wanted.name) {
                    return false;
                }
            }
            p.mentions.iter().any(|mentioned| compatible(wanted, mentioned))
        }) {
            return false;
        }
    }
    true
}

fn current_versions(
    group: &[usize],
    profiles: &[Profile],
    docs: &[Document<'_>],
    now: i64,
    visible: &mut [bool],
) -> Vec<usize> {
    // Never let a draft retire a current observation. When there is no
    // explicit date or correction, different values are unresolved.
    let undated_correction =
        group.iter().any(|&i| profiles[i].corrected && profiles[i].effective.is_none() && docs[i].status != "draft");
    let order = |&i: &usize| {
        let p = &profiles[i];
        (
            docs[i].status != "draft",
            undated_correction && p.corrected && p.effective.is_none(),
            p.effective,
            p.corrected,
        )
    };
    let newest = group.iter().map(order).max().unwrap();
    let mut current = Vec::new();
    for &i in group {
        if order(&i) != newest || profiles[i].withdrawn || profiles[i].expires.is_some_and(|t| t <= now) {
            visible[i] = false
        } else {
            current.push(i);
        }
    }

    current
}

impl View {
    pub fn derive(docs: &[Document<'_>], context: &str, query: &str, complete: bool) -> Self {
        let now = Utc::now().timestamp_millis();
        let mut profiles = docs.iter().map(Profile::parse).collect::<Vec<_>>();
        let history = perspective::as_of(context, now);
        if let Ok(Some(cutoff)) = history {
            perspective::restrict(&mut profiles, cutoff, now);
        }
        let mut kinds = BTreeMap::new();
        for p in &profiles {
            // An expired correction still identifies the older claim it retired.
            if p.invalid || p.effective.is_some_and(|t| t > now) {
                continue;
            }
            for e in p.subjects() {
                if e.kind != Kind::Named {
                    kinds.entry(e.name.to_ascii_lowercase()).or_insert_with(BTreeSet::new).insert(e.kind);
                }
            }
        }
        for p in &mut profiles {
            if let Some(e) = &mut p.subject {
                if e.kind == Kind::Named {
                    if let Some(types) = kinds.get(&e.name.to_ascii_lowercase()) {
                        if types.len() == 1 {
                            e.kind = *types.first().unwrap()
                        } else {
                            p.withdrawn = true;
                        }
                    }
                }
            }
        }
        let mut view = Self {
            visible: vec![false; docs.len()],
            query: query.to_owned(),
            anchors: Vec::new(),
            chain: Vec::new(),
            lessons: (0..docs.len()).map(|_| None).collect(),
            supporting_tasks: vec![None; docs.len()],
            counterexamples: vec![None; docs.len()],
            conflicts: Vec::new(),
            unavailable: 0,
        };
        if history.is_err() || history != Ok(None) && (!complete || profiles.iter().any(|p| p.invalid)) {
            view.unavailable = 1;
            return view;
        }
        let names = aliases::Book::current(&profiles, docs, now, complete);
        let mut scope = subjects_in(context, &profiles);
        let mut terms = subjects_in(query, &profiles);
        if !names.resolve(context, &mut scope, &[], &mut view, docs)
            || !names.resolve(query, &mut terms, &scope, &mut view, docs)
        {
            return view;
        }
        names.canonicalize(&mut profiles);
        view.anchors.extend(scope.iter().chain(&terms).map(|e| e.name.clone()));
        let mut codes = BTreeSet::new();
        super::ranking::terms(context, |word, _| {
            if word.is_ascii() && word.len() <= 64 {
                let lower = word.to_ascii_lowercase();
                if lower.starts_with("err_")
                    || lower.strip_prefix('e').is_some_and(|rest| {
                        let digits = rest.strip_prefix('-').unwrap_or(rest);
                        !digits.is_empty() && digits.bytes().all(|c| c.is_ascii_digit())
                    })
                {
                    codes.insert(lower);
                }
            }
        });
        // A bare search token can also be an ordinary literal. Use an entity
        // constraint for mixed questions, explicit labels and exact known subjects.
        terms.retain(|q| {
            q.kind != Kind::Named
                || !query.eq_ignore_ascii_case(&q.name)
                || profiles.iter().any(|p| p.subjects().any(|e| compatible(e, q)))
        });
        // Don't let a model guess the type of an ambiguous user-supplied name.
        let mut ambiguous = BTreeSet::new();
        let requested = if scope.is_empty() { &terms } else { &scope };
        for name in requested.iter().filter(|e| e.kind == Kind::Named) {
            if !kinds.get(&name.name.to_ascii_lowercase()).is_some_and(|set| set.len() > 1) {
                continue;
            }
            let mut seen = BTreeSet::new();
            let paths = profiles
                .iter()
                .enumerate()
                .filter_map(|(i, p)| {
                    let e = p.subjects().find(|e| compatible(e, name))?;
                    (e.kind != Kind::Named
                        && compatible(e, name)
                        && !p.invalid
                        && !p.withdrawn
                        && !p.effective.is_some_and(|t| t > now)
                        && !p.expires.is_some_and(|t| t <= now)
                        && seen.insert(e.kind))
                    .then(|| docs[i].path.to_owned())
                })
                .take(3)
                .collect();
            if seen.len() < 2 {
                continue;
            }
            view.conflicts.push(Conflict { subject: name.name.clone(), field: "实体类型".into(), paths });
            ambiguous.insert(name.name.to_ascii_lowercase());
        }
        let mut facts = BTreeMap::new();
        let mut cases = BTreeMap::new();
        let mut revisions = BTreeMap::new();
        for (i, p) in profiles.iter().enumerate() {
            if p.invalid {
                view.unavailable += 1;
                continue;
            }
            if p.subjects().any(|e| ambiguous.contains(&e.name.to_ascii_lowercase())) {
                continue;
            }
            if p.effective.is_some_and(|t| t > now) {
                continue;
            }
            view.visible[i] = !p.withdrawn && !p.expires.is_some_and(|t| t <= now);
            if p.subject.is_some() {
                // One project may use different ports on different hosts.
                let subject = p.subjects().map(identity).collect::<Vec<_>>();
                for k in p.facts.keys() {
                    facts.entry((subject.clone(), k.clone())).or_insert_with(Vec::new).push(i);
                }
                if docs[i].status != "draft" && compact_value(&p.case.condition) {
                    let key = (subject, condition_key(&p.case.condition));
                    if let Some(task) = &p.case.task {
                        revisions.entry((key.clone(), docs[i].status, task)).or_insert_with(Vec::new).push(i);
                    }
                    cases.entry(key).or_insert_with(Vec::new).push(i);
                }
            }
        }
        // Resolve task revisions before query filtering. A failure outside the
        // page still vetoes a suggestion, but a retired failure no longer votes.
        for group in revisions.values() {
            current_versions(group, &profiles, docs, now, &mut view.visible);
        }
        let active = view.visible.clone();
        let mut disputed = Vec::new();
        for ((_, key), group) in facts {
            if group.len() < 2 {
                continue;
            }
            let current = current_versions(&group, &profiles, docs, now, &mut view.visible);
            let Some(&first) = current.first() else { continue };
            if current.iter().any(|&i| profiles[i].facts[&key] != profiles[first].facts[&key]) {
                for &i in &current {
                    view.visible[i] = false;
                }
                disputed.push((key, current));
            }
        }
        let problem = super::semantic::Problem::from_question(context);
        let reliable = complete && view.unavailable == 0 && codes.is_empty();
        // A linked endpoint is still subject to the original problem. Apply
        // this before traversal so one rejected hop invalidates the full path.
        for (i, doc) in docs.iter().enumerate() {
            if view.visible[i] && (in_scope(&profiles[i], &scope) || reliable) {
                view.visible[i] = problem.allows(doc.title, doc.content().0);
            }
        }
        if let Some(path) = perspective::select(context, &scope, &terms, &profiles, docs, &view.visible, &disputed) {
            if reliable && !path.is_empty() {
                view.chain = path;
            } else {
                view.visible.fill(false);
            }
        } else if reliable {
            let (intent, roots) = if context.is_empty() { (query, &terms) } else { (context, &scope) };
            match links::path(intent, roots, &terms, &profiles, docs, &view.visible, &names) {
                Some(chain) => view.chain = chain,
                None => view.visible.fill(false),
            }
        }
        for (i, p) in profiles.iter().enumerate() {
            if view.chain.is_empty() {
                view.visible[i] = view.visible[i] && in_scope(p, &scope) && in_scope(p, &terms);
            } else {
                view.visible[i] &= view.chain.iter().any(|&(index, _)| index == i);
            }
            if view.visible[i] && !codes.is_empty() {
                let mut missing = codes.clone();
                for text in [docs[i].title, docs[i].content().0] {
                    super::ranking::terms(text, |word, _| {
                        if word.is_ascii() && word.len() <= 64 {
                            missing.remove(&word.to_ascii_lowercase());
                        }
                    });
                }
                view.visible[i] = missing.is_empty();
            }
        }
        for (key, group) in disputed {
            let p = &profiles[group[0]];
            if !in_scope(p, &scope) || !in_scope(p, &terms) {
                continue;
            }
            let subject = &p.subject.as_ref().unwrap().name;
            let text = norm(query);
            if !text.contains(&norm(subject))
                && !text.contains(&norm(&key))
                && !norm(&key).contains(&text)
                && !group.iter().any(|&i| norm(&profiles[i].facts[&key]) == text)
            {
                continue;
            }
            view.conflicts.push(Conflict {
                subject: subject.clone(),
                field: key,
                paths: group.iter().take(3).map(|&i| docs[i].path.to_owned()).collect(),
            });
        }
        // A partial corpus could be missing a failure or a contradictory report.
        // Withhold generalisations until all supporting records can be checked.
        if !complete || view.unavailable > 0 {
            return view;
        }
        for (_, group) in cases {
            // Promote the adverse evidence alongside any matched peer, even
            // when lexical ranking or the requested page size would hide it.
            if let Some(&n) = group.iter().find(|&&i| view.visible[i] && profiles[i].case.success == Some(false)) {
                for &i in &group {
                    if view.visible[i] && profiles[i].case.success == Some(false) {
                        view.counterexamples[i] = Some((i, profiles[i].case.outcome_offset));
                    }
                    if view.visible[i] && profiles[i].case.success == Some(true) {
                        view.counterexamples[i] = Some((n, profiles[n].case.outcome_offset));
                    }
                }
            }
            // A failure vetoes across origins. Independent positive evidence never mixes origins.
            let mut by_origin = BTreeMap::new();
            let mut action = None;
            let mut contradiction = false;
            for &i in &group {
                let p = &profiles[i];
                if !active[i] {
                    continue;
                }
                let c = &p.case;
                if c.success == Some(false) {
                    contradiction = true;
                    break;
                }
                if c.success != Some(true) || !compact_value(&c.action) {
                    continue;
                }
                let key = action_key(&c.action);
                if action.as_ref().is_some_and(|old| old != &key) {
                    contradiction = true;
                    break;
                }
                action = Some(key);
                if view.visible[i] {
                    if let Some(task) = &c.task {
                        by_origin.entry(docs[i].status).or_insert_with(BTreeMap::new).entry(task.clone()).or_insert(i);
                    }
                }
            }
            if contradiction {
                continue;
            }
            for (origin, support) in by_origin {
                // A single verified report is useful negative evidence for a question
                // about repeatability. Count distinct tasks, including on duplicate hits.
                for &i in &group {
                    let c = &profiles[i].case;
                    if docs[i].status == origin
                        && view.visible[i]
                        && c.success == Some(true)
                        && c.task.as_ref().is_some_and(|task| support.contains_key(task))
                        && Some(action_key(&c.action)) == action
                    {
                        view.supporting_tasks[i] = Some(support.len());
                    }
                }
                if support.len() < 2 {
                    continue;
                }
                // Attach to every possible representative. The caller returns the
                // highest ranked one and folds other supporting notes into its citations.
                for &i in support.values() {
                    let case = &profiles[i].case;
                    let sources = std::iter::once((case.task.as_ref().unwrap(), &i))
                        .chain(support.iter().filter(|(_, other)| **other != i))
                        .take(3)
                        .map(|(task, &n)| Support {
                            task: task.clone(),
                            path: docs[n].path.to_owned(),
                            sha256: docs[n].sha256.to_owned(),
                        })
                        .collect();
                    view.lessons[i] =
                        Some(Lesson { condition: case.condition.clone(), action: case.action.clone(), sources });
                }
            }
        }
        view
    }
}
