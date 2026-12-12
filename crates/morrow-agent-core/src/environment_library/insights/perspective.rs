//! A personal view is derived from explicitly saved notes for this request.
//! The model's tool arguments cannot choose a date, a relative or a situation.
use super::{compatible, in_scope, Document, Entity, Kind, NaiveDate, Profile};
use std::collections::BTreeMap;

// Inclusive civil day (UTC). An explicit invalid or ambiguous date does not
// silently turn a historical question into a present-tense question.
pub(super) fn as_of(context: &str, now: i64) -> Result<Option<i64>, ()> {
    let lower = context.to_ascii_lowercase();
    let mut cutoff = None;
    for prefix in ["截至", "截止到", "as of "] {
        for (index, _) in lower.match_indices(prefix) {
            let rest = lower[index + prefix.len()..].trim_start();
            if !rest.starts_with(|c: char| c.is_ascii_digit()) {
                continue;
            }
            let end = rest
                .find(|c: char| !c.is_ascii_digit() && !matches!(c, '-' | '年' | '月' | '日'))
                .unwrap_or(rest.len());
            let token = &rest[..end];
            let day = NaiveDate::parse_from_str(token, "%Y-%m-%d")
                .or_else(|_| NaiveDate::parse_from_str(token, "%Y年%m月%d日"))
                .map_err(|_| ())?;
            let suffix = rest[end..].trim_start();
            if suffix.starts_with(['t', '/', ':', '：', '至', '到', '~', '—', '-'])
                || suffix.starts_with(|c: char| c.is_ascii_digit())
                || cutoff.is_some()
            {
                return Err(());
            }
            let start = day.and_hms_opt(0, 0, 0).ok_or(())?.and_utc().timestamp_millis();
            if start > now {
                return Err(());
            }
            cutoff = Some((start + 86_399_999).min(now));
        }
    }
    Ok(cutoff)
}

pub(super) fn restrict(profiles: &mut [Profile], cutoff: i64, now: i64) {
    for p in profiles {
        // Later changes of state have no bearing on the earlier day. Actual
        // corrections, withdrawals and expiry are still barriers to disclosure.
        if p.effective.is_none_or(|t| t > cutoff && t <= now) {
            if p.withdrawn || p.corrected || p.expires.is_some_and(|t| t <= now) {
                p.withdrawn = true;
            } else {
                p.effective = Some(i64::MAX);
            }
        }
    }
}

fn label(text: &str) -> bool {
    !text.is_empty() && text.len() <= 48 && text.chars().all(|c| c.is_alphanumeric() || c == '-')
}

fn preference(text: &str) -> Option<(String, &str)> {
    let (when, value) = ["更喜欢", "喜欢", "倾向于", "偏爱", "偏好"].into_iter().find_map(|op| text.split_once(op))?;
    let when = when.trim_start_matches('在');
    let key = match when {
        "" | "的" | "通常" | "平时" | "一般" => "偏好".to_owned(),
        _ => {
            let situation = when.strip_suffix("的时候").or_else(|| when.strip_suffix('时'))?;
            if !label(situation) {
                return None;
            }
            format!("偏好.{situation}")
        }
    };
    Some((key, value))
}

fn own_fact(statement: &str) -> Option<(String, &str)> {
    let text = statement.strip_prefix('我')?;
    let text = text.strip_prefix("现在").or_else(|| text.strip_prefix("目前")).unwrap_or(text);
    for op in ["住在了", "住在", "搬到了", "搬到", "搬去了", "居住在"] {
        if let Some(place) = text.strip_prefix(op) {
            return Some(("居住地".into(), place));
        }
    }
    if let Some(pair) = preference(text) {
        return Some(pair);
    }
    let property = text.strip_prefix('的')?;
    if let Some((role, name)) = property.split_once('叫') {
        if label(role) && label(name) {
            return Some((format!("关系.{role}"), name));
        }
    }
    let (key, value) = property.split_once('是')?;
    if !label(key) || key.contains(['的', '不', '还']) {
        return None;
    }
    Some((super::field(key).unwrap_or(key).to_owned(), value))
}

pub(super) fn assertion(line: &str, p: &mut Profile) {
    let text = line.trim_end_matches('。');
    if text.contains(['，', ',', '。', '?', '？', '；', ';', '！', '“', '”', '"', '：', ':'])
        || [
            "假如",
            "如果",
            "可能",
            "听说",
            "曾经",
            "打算",
            "计划",
            "也许",
            "据说",
            "例如",
            "并非",
            "已经不",
            "不再",
            "不是",
            "不知道",
            "是否",
            "什么",
            "哪里",
            "的话",
        ]
        .iter()
        .any(|w| text.contains(w))
        || text.ends_with(['吗', '吧', '呢'])
        || p.labels.values().any(|e| e.kind != Kind::Person || e.name != "我")
    {
        return;
    }
    let Some((mut key, value)) = own_fact(text) else { return };
    // Separate coexisting topics even within a single situation.
    if key.starts_with("偏好.") {
        if let Some((_, topic)) =
            value.rsplit_once('的').filter(|(_, t)| label(t) && t.chars().count() >= 2 && key.len() + 1 + t.len() <= 64)
        {
            key.push('@');
            key.push_str(topic);
        }
    }
    if !super::compact_value(value) {
        return;
    }
    p.labels.insert(Kind::Person, Entity { kind: Kind::Person, name: "我".into() });
    p.add_fact(&key, value);
}

// The relationship and the requested attribute may be on different pages.
// Return both or neither. Ambiguous roles are never resolved by a tool query.
type Path = Vec<(usize, usize)>;

fn relative(role: &str, profiles: &[Profile], eligible: impl Fn(usize) -> bool) -> Option<(String, usize, usize)> {
    let mut names = BTreeMap::new();
    let own_key = format!("关系.{role}");
    for (i, p) in profiles.iter().enumerate().filter(|(i, _)| eligible(*i)) {
        let Some(person) = p.labels.get(&Kind::Person) else { continue };
        if person.name == "我" {
            if let Some(name) = p.facts.get(&own_key).filter(|name| label(name)) {
                names.entry(name.to_ascii_lowercase()).or_insert((i, p.offsets[&own_key]));
            }
        } else if p.facts.get("关系").and_then(|v| v.strip_prefix("我的")) == Some(role) {
            names.entry(person.name.to_ascii_lowercase()).or_insert((i, p.offsets["关系"]));
        }
    }
    if names.len() != 1 {
        return None;
    }
    names.pop_first().map(|(name, (i, offset))| (name, i, offset))
}

fn property<'a>(question: &'a str, profiles: &[Profile]) -> Option<(&'a str, String)> {
    let mut best = None;
    let mut length = 0;
    let mut consider = |phrase: &str, key: &str| {
        if phrase.len() > length {
            if let Some((prefix, _)) = question.split_once(phrase) {
                best = Some((prefix, key.to_owned()));
                length = phrase.len();
            }
        }
    };
    for phrase in ["住在", "居住地", "居住在哪", "现居", "住址", "住哪", "搬到"] {
        consider(phrase, "居住地");
    }
    for key in ["生日", "邮箱", "电话", "偏好", "语言", "常用笔名", "笔名", "职业"] {
        consider(key, key);
    }
    for key in profiles.iter().filter(|p| p.labels.contains_key(&Kind::Person)).flat_map(|p| p.facts.keys()) {
        if key != "关系" && key != "别名" && label(key) {
            consider(key, key);
        }
    }
    if let Some(result) = best {
        return Some(result);
    }
    // For a meal-planning question, a dietary restriction is useful evidence.
    // Require the event and a constraint, never infer a preference from a name.
    if ["备菜", "晚餐", "聚餐", "点菜", "晚饭", "餐厅", "吃饭"].iter().any(|s| question.contains(s)) {
        for cue in ["避开", "不能吃", "忌口", "不吃", "避免"] {
            if let Some((prefix, _)) = question.split_once(cue) {
                return Some((prefix, "饮食禁忌".into()));
            }
        }
    }
    None
}

// Use the user's own labels, never a global list of family members or
// activities. Exclude negated alternatives and questions on someone else's behalf.
fn situation(question: &str, profiles: &[Profile], visible: &[bool], explicit: Option<&str>) -> Option<String> {
    if !question.contains('我') {
        return None;
    }
    let mut choices = std::collections::BTreeSet::new();
    let mut same_scene = std::collections::BTreeSet::new();
    let mut applicable = explicit.is_some();
    let mut requested_topic = false;
    for (i, p) in
        profiles.iter().enumerate().filter(|(_, p)| p.labels.get(&Kind::Person).is_some_and(|e| e.name == "我"))
    {
        for (key, value) in &p.facts {
            let (base, topic) = key.split_once('@').unwrap_or((key, value));
            if !base.starts_with("偏好.") && base != "偏好" {
                continue;
            }
            let related = topic
                .chars()
                .zip(topic.chars().skip(1))
                .any(|(a, b)| a.is_alphanumeric() && b.is_alphanumeric() && question.contains(&format!("{a}{b}")))
                || topic == "座位" && question.contains('坐');
            requested_topic |= related;
            if let Some(wanted) = explicit {
                if base != wanted {
                    continue;
                }
                if visible[i] {
                    same_scene.insert(key);
                }
            } else if !base.starts_with("偏好.") {
                continue;
            }
            if !related {
                continue;
            }
            // Even if the requested preference has been deleted, the existence
            // of the same subject in another setting must not reopen that setting.
            applicable = true;
            if !visible[i] {
                continue;
            }
            let Some(scene) = base.strip_prefix("偏好.").filter(|s| label(s)) else {
                if explicit.is_some() {
                    choices.insert(key);
                }
                continue;
            };
            for (at, _) in question.match_indices(scene) {
                if !["不", "不是", "并非", "不用", "没有", "无需", "不去", "没", "别"]
                    .iter()
                    .any(|x| question[..at].ends_with(x))
                {
                    choices.insert(key);
                }
            }
        }
    }
    if !applicable {
        return None;
    }
    if choices.is_empty() && explicit.is_some() && !requested_topic {
        choices = same_scene;
    }
    if choices.len() != 1
        || ["帮我给", "帮我替", "帮我为", "我给", "我替", "我为", "给他", "给她", "替他", "替她"]
            .iter()
            .any(|s| question.contains(s))
    {
        return Some(String::new());
    }
    choices.first().map(|s| s.to_string())
}

fn mentioned_role<'a>(question: &str, profiles: &'a [Profile]) -> Option<&'a str> {
    profiles
        .iter()
        .flat_map(|p| p.facts.iter())
        .filter_map(|(k, v)| if k == "关系" { v.strip_prefix("我的") } else { k.strip_prefix("关系.") })
        .filter(|role| {
            label(role)
                && question.match_indices('我').any(|(offset, _)| {
                    let rest = &question[offset + '我'.len_utf8()..];
                    rest.strip_prefix('的').unwrap_or(rest).starts_with(role)
                })
        })
        .max_by_key(|s| s.len())
}

fn role_in_dispute(role: &str, disputed: &[(String, Vec<usize>)], profiles: &[Profile]) -> bool {
    disputed.iter().any(|(k, group)| {
        k.strip_prefix("关系.") == Some(role)
            || k == "关系" && group.iter().any(|&i| profiles[i].facts[k].strip_prefix("我的") == Some(role))
    })
}

pub(super) fn select(
    context: &str,
    scope: &[Entity],
    terms: &[Entity],
    profiles: &[Profile],
    docs: &[Document<'_>],
    visible: &[bool],
    disputed: &[(String, Vec<usize>)],
) -> Option<Path> {
    let question = context.split(['?', '？', '。', '\n']).next()?.trim();
    let personal = |i: usize| visible[i] && docs[i].status == "personal" && profiles[i].labels.len() == 1;
    let mut witness = None;
    let role = mentioned_role(question, profiles);
    let property = property(question, profiles);
    let explicit = question.split_once('我').and_then(|(_, rest)| preference(rest)).map(|(key, _)| key);
    let pref = if explicit.is_some() || property.is_none() {
        situation(question, profiles, visible, explicit.as_deref())
    } else {
        None
    };
    let (name, key) = if let Some(role) = role {
        let Some((name, i, offset)) = relative(role, profiles, personal) else { return Some(vec![]) };
        let target = Entity { kind: Kind::Person, name: name.clone() };
        if role_in_dispute(role, disputed, profiles) || scope.iter().chain(terms).any(|e| !compatible(e, &target)) {
            return Some(vec![]);
        }
        witness = Some((i, offset));
        let Some((_, key)) = property else {
            // Only the relationship itself has been established.
            return Some(vec![(i, offset)]);
        };
        (name, key)
    } else if let Some(key) = pref {
        ("我".to_owned(), key)
    } else {
        let (prefix, key) = property?;
        let prefix = prefix.trim_end_matches('的');
        let tail = prefix.rsplit(['，', ',', ' ']).next().unwrap_or(prefix);
        let who = tail.trim_end_matches("现在").trim_end_matches("目前").trim_end_matches("当时");
        if who.ends_with('我') && !who.ends_with("帮我") {
            ("我".into(), key)
        } else if who.rsplit_once('我').is_some_and(|(before, _)| !before.ends_with('帮'))
            || scope.is_empty() && prefix.contains('我') && !prefix.contains("帮我")
        {
            // A removed relationship must not reopen unrelated people's files.
            return Some(vec![]);
        } else if let [entity] = scope {
            // Keep operational chains (such as host -> owner -> email) with links.
            if !profiles.iter().any(|p| p.labels.get(&Kind::Person).is_some_and(|e| compatible(e, entity)))
                || !who.ends_with(&entity.name)
            {
                return None;
            }
            (entity.name.to_ascii_lowercase(), key)
        } else {
            return None;
        }
    };
    let wanted = Entity { kind: Kind::Person, name };
    if scope.iter().chain(terms).any(|e| !compatible(e, &wanted)) {
        return Some(vec![]);
    }
    let mut path = Vec::new();
    for (i, p) in profiles.iter().enumerate() {
        if !personal(i)
            || !p.labels.get(&Kind::Person).is_some_and(|e| compatible(e, &wanted))
            || !in_scope(p, scope)
            || !in_scope(p, terms)
        {
            continue;
        }
        if let Some(&offset) = p.offsets.get(&key) {
            if let Some(proof) = witness.filter(|(n, _)| *n != i) {
                path.push(proof);
            }
            path.push((i, offset));
            break;
        }
    }
    Some(path)
}
