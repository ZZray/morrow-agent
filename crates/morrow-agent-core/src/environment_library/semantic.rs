//! Only rank documents already admitted by the scope and lifecycle checks.
//! Word vectors are data, not executable models. No provider or model download.
use super::{embeddings::Encoder, insights::View, ranking};
use anyhow::{ensure, Result};
use std::{collections::BTreeSet, path::Path};

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

// Require both a topic and a symptom for operational paraphrases. Sharing
// "network" or "failed" alone does not mean that two incidents are alike.
fn concepts(s: &str) -> BTreeSet<&'static str> {
    clauses(s).flat_map(clause_concepts).collect()
}

fn clauses(text: &str) -> impl Iterator<Item = &str> {
    text.split(['，', ',', '。', '；', ';', '！', '？', '\n', '但'])
        .flat_map(|s| s.split("而是"))
        .flat_map(|s| s.split(" but "))
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn clause_concepts(s: &str) -> BTreeSet<&'static str> {
    let has = |words: &[&str]| words.iter().any(|w| s.contains(w));
    let mut tags = BTreeSet::new();
    if has(&[
        "并非",
        "不是",
        "没有断网",
        "排除了",
        "已排除",
        "没有出现",
        "没有发生",
        "未发生",
        "未出现",
        "并没有",
        "not a ",
        "no issue with ",
    ]) {
        return tags;
    }
    let topics: &[(&str, &[&str], &[&str])] = &[
        (
            "offline",
            &[
                "网络",
                "联网",
                "上网",
                "连接",
                "网线",
                "通信",
                "连通",
                "network",
                "internet",
                "connection",
                "wifi",
                "wi-fi",
                "wlan",
                "无线网",
                "以太网",
                "ethernet",
            ],
            &[
                "网络中断",
                "网络断开",
                "连接断开",
                "网络不可用",
                "网络不可达",
                "连不上",
                "上不了网",
                "断网",
                "掉线",
                "离线状态",
                "无网络",
                "没网",
                "失联",
                "offline",
                "unreachable",
                "disconnected",
                "no internet",
                "network outage",
            ],
        ),
        (
            "storage",
            &["硬盘", "磁盘", "存储", "空间", "容量", "文件", "disk", "storage", "space"],
            &[
                "盘满",
                "没地方存",
                "放不下",
                "存不下",
                "写不进",
                "没有地方放",
                "爆满",
                "空间告急",
                "空间不足",
                "容量不足",
                "磁盘已满",
                "磁盘满",
                "out of space",
                "disk full",
                "no space left",
            ],
        ),
        ("memory", &["内存", "运存", "ram ", "memory"], &["内存打满", "内存爆了", "out of memory", "oom killer"]),
        ("read-only", &["只读", "read-only"], &["磁盘只读", "只读文件系统", "只读模式", "read-only file system"]),
        (
            "access",
            &["登录", "登陆", "登入", "认证", "login", "sign in", "log in", "authentication"],
            &["登不上", "进不去账号", "登录受阻", "认证被拒", "密码错误", "locked out", "access denied"],
        ),
        (
            "upgrade",
            &["更新", "升级", "update", "upgrade"],
            &["装不上新版", "升级中断", "更新回滚", "upgrade interrupted"],
        ),
        (
            "startup",
            &["启动", "开机", "引导", "boot", "start up", "startup"],
            &["开不了机", "起不来", "开机黑屏", "won't start", "won’t start"],
        ),
    ];
    let failure = has(&[
        "失败",
        "无法",
        "不能",
        "不通",
        "异常",
        "不足",
        "不够",
        "耗尽",
        "用光",
        "不可用",
        "不可达",
        "断开",
        "有问题",
        "超时",
        "失败了",
        "timeout",
        "failed",
        "fails",
        "failure",
        "unable",
        "cannot",
        "can't",
        "not working",
    ]);
    for &(kind, topic, symptom) in topics {
        if has(symptom) || failure && has(topic) {
            tags.insert(kind);
        }
    }
    if tags.contains("memory") && !has(&["磁盘", "硬盘", "disk", "存储卡"]) || tags.contains("read-only") {
        tags.remove("storage");
    }
    for (kind, terms) in [
        ("backup", &["备份", "留个副本", "额外副本", "备用副本", "容灾副本", "backup", "back up", "extra copy"][..]),
        ("rollback", &["回滚", "退回旧版", "恢复旧版", "降级", "rollback", "roll back", "revert the update"]),
        ("email", &["邮箱", "电子邮件", "邮件地址", "发信", "发邮件", "email", "e-mail"]),
        ("latency", &["延迟", "卡顿", "很慢", "太慢", "迟缓", "响应慢", "latency", "sluggish", "slow response"]),
    ] {
        if has(terms) {
            tags.insert(kind);
        }
    }
    tags
}

fn first_question(text: &str) -> &str {
    text.split(['？', '?', '\n']).next().unwrap_or_default()
}

/// Scope both reads and searches by the original question. A model may retry
/// with just "records" or a path, so the generated keywords are insufficient.
/// Leave notes with no identifiable failure available for semantic ranking.
#[derive(Default)]
pub(super) struct Problem {
    kinds: BTreeSet<&'static str>,
    networks: BTreeSet<&'static str>,
    connected: bool,
}

impl Problem {
    fn symptoms(text: &str) -> Self {
        let mut result = Self::default();
        let mut mentioned = BTreeSet::new();
        for clause in clauses(&text.to_ascii_lowercase()) {
            let has = |words: &[&str]| words.iter().any(|w| clause.contains(w));
            let kinds = clause_concepts(clause);
            let channel = if has(&["wi-fi", "wifi", "wlan", "无线", "热点"]) {
                Some("wifi")
            } else if has(&["有线", "以太网", "ethernet", "网线", "网口"]) {
                Some("wired")
            } else {
                None
            };
            if let Some(name) = channel {
                if !has(&["正常", "没问题", "不是", "并非"]) {
                    mentioned.insert(name);
                }
            }
            if kinds.contains("offline") {
                if has(&["wi-fi", "wifi", "wlan", "无线", "热点"]) {
                    result.networks.insert("wifi");
                }
                if has(&["有线", "以太网", "ethernet", "网线", "网口"]) {
                    result.networks.insert("wired");
                }
            }
            result.connected |= has(&[
                "网络正常",
                "网络没问题",
                "没有断网",
                "不是断网",
                "网络通畅",
                "联网正常",
                "网络畅通",
                "network is fine",
            ]);
            result.kinds.extend(kinds.into_iter().filter(|tag| {
                matches!(
                    *tag,
                    "offline" | "storage" | "memory" | "read-only" | "access" | "startup" | "upgrade" | "latency"
                )
            }));
        }
        if result.kinds.contains("offline") && result.networks.is_empty() && mentioned.len() == 1 {
            result.networks = mentioned;
        }
        if result.kinds.contains("read-only") && !result.kinds.contains("memory") {
            result.kinds.remove("storage");
        }
        result
    }

    pub(super) fn from_question(text: &str) -> Self {
        Self::symptoms(first_question(text))
    }

    pub(super) fn allows(&self, title: &str, body: &str) -> bool {
        if self.kinds.is_empty() {
            return true;
        }
        let mut unrelated = false;
        let mut matched = false;
        let mut detailed = false;
        let mut detail_match = false;
        let mut fenced = false;
        for line in std::iter::once(title).chain(body.lines()).take(129) {
            let line = line.trim();
            if line.starts_with("```") {
                fenced = !fenced;
                continue;
            }
            if fenced || line.is_empty() || line.starts_with('>') || line.starts_with("例如") {
                continue;
            }
            let topics = Self::symptoms(line);
            let compatible = self.kinds.intersection(&topics.kinds).any(|&tag| {
                tag != "offline"
                    || self.networks.is_empty()
                    || topics.networks.is_empty()
                    || !self.networks.is_disjoint(&topics.networks)
            });
            if !topics.kinds.is_empty()
                && line.split_once(['：', ':', '=']).is_some_and(|(key, _)| {
                    matches!(
                        key.trim_matches([' ', '-', '*']).to_ascii_lowercase().as_str(),
                        "症状" | "条件" | "问题" | "故障" | "symptom" | "condition" | "problem"
                    )
                })
            {
                return compatible;
            }
            if !self.networks.is_empty() && !topics.networks.is_empty() {
                detailed = true;
                detail_match |= compatible;
            }
            matched |= compatible;
            unrelated |= !topics.kinds.is_empty() || topics.connected && self.kinds.contains("offline");
        }
        if detailed {
            detail_match
        } else {
            matched || !unrelated
        }
    }
}

fn simplify(t: &str, anchors: &[String]) -> String {
    let mut t = t.to_ascii_lowercase();
    for name in anchors.iter().take(32) {
        if !name.is_empty() {
            t = t.replace(&name.to_ascii_lowercase(), " ");
        }
    }
    for word in [
        "请问",
        "怎么办",
        "怎么",
        "如何",
        "上次",
        "哪儿",
        "哪个",
        "什么",
        "请只回复",
        "记得",
        "这台设备",
        "设备：",
        "项目：",
        "人员：",
    ] {
        t = t.replace(word, " ");
    }
    t.split(|c: char| !c.is_alphanumeric())
        .filter(|word| {
            !matches!(
                *word,
                "" | "the"
                    | "a"
                    | "is"
                    | "how"
                    | "where"
                    | "can"
                    | "i"
                    | "my"
                    | "do"
                    | "to"
                    | "设备"
                    | "项目"
                    | "人员"
                    | "的"
                    | "了"
                    | "办"
            )
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn rank(view: &View, context: &str, notes: &[(&str, &str)]) -> Result<Vec<(usize, String)>> {
    let lexical = ranking::rank(&view.query, notes);
    if notes.is_empty() {
        return Ok(lexical);
    }
    // A number, version, error code or opaque identifier cannot be approximated.
    let mut literal = false;
    ranking::terms(&view.query, |t, _| {
        literal |= t.is_ascii()
            && t.bytes().any(|b| b.is_ascii_digit() || b == b'_')
            && !view.anchors.iter().any(|name| name.eq_ignore_ascii_case(t))
    });
    if literal || view.query.chars().count() == 1 {
        return Ok(lexical);
    }
    let query = simplify(&view.query, &view.anchors);
    // Answer-format instructions are not search terms. A model often searches
    // just the machine name, in which case the user's question supplies intent.
    let question = first_question(context);
    let context = simplify(&question.chars().take(512).collect::<String>(), &view.anchors);
    let intent = if context.is_empty() { &query } else { &context };
    let mut topics = concepts(&question.to_ascii_lowercase());
    if topics.is_empty() {
        topics = concepts(&query);
    }
    let input = if query.chars().count() >= 4 { &query } else { intent };
    let mut model = None;
    let mut vector = None;
    if let Some(root) = std::env::var_os("MORROW_RECALL_MODEL_DIR").filter(|_| input.chars().count() >= 4) {
        let root = Path::new(&root);
        ensure!(root.is_absolute(), "MORROW_RECALL_MODEL_DIR must be absolute");
        let mut encoder = Encoder::open(root)?;
        vector = encoder.encode(input)?;
        model = Some(encoder);
    }
    if topics.is_empty() && vector.is_none() {
        return Ok(lexical);
    }
    // Keep original byte offsets. Exclude headings that merely repeat an
    // identity, quoted examples, code fences, and host receipt metadata.
    let mut best = Vec::new();

    for (i, &(title, body)) in notes.iter().enumerate() {
        let mut top = (0f32, 0usize);
        let mut offset = 0;
        let mut fenced = false;
        let mut segments = 0;
        for line in body.split_inclusive('\n') {
            let at = offset;
            offset += line.len();
            let line = line.trim();
            if line.starts_with("## Host receipt evidence") {
                break;
            }
            if line.starts_with("```") {
                fenced = !fenced;
                continue;
            }
            if fenced || line.starts_with('>') || line.is_empty() || line.starts_with("例如") {
                continue;
            }
            if (line.trim_start_matches('#').trim() == title && line.contains(['：', ':']))
                || ["校验码", "核验码", "事实.校验码", "别名", "生效日期"].iter().any(|k| line.starts_with(k))
            {
                continue;
            }
            // Cheap intent checks may go past the vector budget. Cap work on
            // machine-generated reports with thousands of one-word lines.
            if segments >= 128 {
                break;
            }
            let part = simplify(&line.chars().take(256).collect::<String>(), &view.anchors);
            if part.chars().count() < 2 {
                continue;
            }
            segments += 1;
            let matches = !topics.is_empty() && topics.is_subset(&concepts(&line.to_ascii_lowercase()));
            let mut score = if matches { 1.1 } else { 0.0 };
            if let (Some(encoder), Some(q)) = (model.as_mut().filter(|_| segments <= 8), &vector) {
                if let Some(v) = encoder.encode(&part)? {
                    let sim = cosine(q, &v);
                    score = if matches { 1.1 + sim.max(0.) * 0.2 } else { sim };
                }
            }
            if score > top.0 {
                top = (score, at);
            }
            if segments >= 8 && topics.is_empty() {
                break;
            }
        }

        let threshold = if view.anchors.is_empty() { 0.45 } else { 0.33 };
        if top.0 >= threshold {
            best.push((i, top.0, top.1));
        }
    }
    if best.is_empty() {
        // The entity alone cannot corroborate a missing symptom. Remove it
        // before a last literal search, including for identifiers like Raven7.
        return Ok(if !topics.is_empty() && !view.anchors.is_empty() { ranking::rank(&query, notes) } else { lexical });
    }
    best.sort_by(|a, b| b.1.total_cmp(&a.1));
    let strongest = best[0].1;
    let mut result = Vec::new();
    for (i, score, at) in best {
        if score < 1. && (score + 0.055 < strongest || result.len() >= 2) {
            continue;
        }
        result.push((i, ranking::excerpt(notes[i].1, at)));
    }
    // Keep unambiguous literal matches even if the semantic prefix was short.
    for (i, snippet) in lexical {
        if !result.iter().any(|(j, _)| *j == i)
            && query.chars().count() >= 2
            && snippet.to_ascii_lowercase().contains(&query)
        {
            result.push((i, snippet));
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires the pinned local multilingual tokenizer and weights"]
    fn multilingual_model_scores() {
        let dir = std::env::var_os("MORROW_RECALL_MODEL_DIR").expect("provide local weights");
        let mut model = Encoder::open(std::path::Path::new(&dir)).unwrap();
        let mut wins = 0;
        for (q, a, b) in [
            ("上不了网 怎么办", "无法连接时优先排查网线是否松动", "磁盘容量预警时清理过期日志"),
            ("无法上网", "检查网络连接，确认网线已插好", "系统缓存清理"),
            ("没有地方放新文件", "磁盘容量不足时归档历史日志", "断网时重新连接路由器"),
            ("怎么让房间凉快些", "启动空调并关好门窗", "清洁打印机墨盒"),
            ("下雨出门要带什么", "雨天记得携带折叠伞", "咖啡豆用密封罐储存"),
            ("飞机起飞前怎么去航站楼", "机场大巴每天从酒店门口发车", "办理入住要出示护照"),
            ("where can I park my car", "地下车库入口在东门", "访客接待在二楼"),
            ("How to preserve an extra copy", "文件定期备份到外接硬盘", "更换显示器"),
            (
                "how do I recover lost data",
                "Restore deleted documents from the backup drive",
                "Configure the router and the network",
            ),
            ("how do I get to the airport", "Take a shuttle bus to the terminal", "Coffee shop opens at eight"),
            ("夜间值班人员", "on call at night", "食堂午餐"),
            ("购买火车票", "高铁车票请在出行前预订", "浏览器定时清空缓存"),
        ] {
            let x = model.encode(q).unwrap().unwrap();
            let s = cosine(&x, &model.encode(a).unwrap().unwrap());
            let d = cosine(&x, &model.encode(b).unwrap().unwrap());
            println!("{q}: {s:.3} vs {d:.3}");
            if s > d {
                wins += 1;
            }
        }
        assert!(wins >= 10);
    }
}
